import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import { execFile } from "child_process";
import { plan, Plan, Published } from "./breaking";
import { compareVersions, isSupportedPlatform, parseVersion, pickAssets, Version } from "./commandLine";
import { BusyError, exclusively, freshFolder, sweep } from "./compilerFiles";
import { Asset, downloadVerified, get, Release } from "./download";

export const RELEASES_API = "https://api.github.com/repos/Malk-Aldawsari/meem-compiler/releases/latest";

export const UNSUPPORTED_MESSAGE =
  "Meem currently runs on Linux x86_64 only, so the compiler cannot be installed on this machine. " +
  "If you have a Meem compiler that works here, set its path in the \"meem.path\" setting.";

export interface Compiler {
  path: string;
  source: "setting" | "installed" | "PATH";
  version?: Version;
}

export interface CompilerRelease extends Published {
  archive: Asset;
  checksum: Asset;
}

const LOOKING_UP = "Looking up the latest compiler release…";

type Progress = vscode.Progress<{ message?: string; increment?: number }>;

interface InstalledState {
  version: string;
  dir: string;
  executable: string;
}

function releasesApi(): string {
  // Only the extension tests override this, to point at a local server.
  return process.env.MEEM_VSCODE_RELEASES_API || RELEASES_API;
}

function exec(file: string, args: string[], timeoutMs = 30000): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(Object.assign(err, { stdout, stderr }));
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}

export async function compilerVersion(executable: string): Promise<Version | undefined> {
  try {
    const { stdout } = await exec(executable, ["--version", "--json"]);
    try {
      return parseVersion(String(JSON.parse(stdout).version));
    } catch {
      return parseVersion(stdout);
    }
  } catch {
    try {
      return parseVersion((await exec(executable, ["--version"])).stdout);
    } catch {
      return undefined;
    }
  }
}

function isExecutable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function findOnPath(name: string): string | undefined {
  const exts = process.platform === "win32" ? (process.env.PATHEXT || ".EXE").split(";") : [""];
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir) {
      continue;
    }
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext);
      if (isExecutable(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

export class CompilerManager {
  private installing: Promise<Compiler | undefined> | undefined;
  private updatingNow: Promise<unknown> | undefined;
  /** The version that is being installed. */
  updating: string | undefined;
  /** The executable `installed()` gave last; null for none. */
  private seen: string | null | undefined;
  private readonly versions = new Map<string, Promise<Version | undefined>>();
  private readonly installedEmitter = new vscode.EventEmitter<void>();
  /** Fires after a compiler was installed or updated, by this window or another. */
  readonly onDidInstall = this.installedEmitter.event;
  private readonly progressEmitter = new vscode.EventEmitter<void>();
  /** Fires when `updating` changes. */
  readonly onDidChangeProgress = this.progressEmitter.event;

  constructor(private readonly context: vscode.ExtensionContext, private readonly log: vscode.OutputChannel) {}

  get root(): string {
    return path.join(this.context.globalStorageUri.fsPath, "compiler");
  }

  private stateFile(): string {
    return path.join(this.root, "installed.json");
  }

  installed(): InstalledState | undefined {
    let state: InstalledState | undefined;
    try {
      state = JSON.parse(fs.readFileSync(this.stateFile(), "utf8")) as InstalledState;
      state = isExecutable(state.executable) ? state : undefined;
    } catch {
      state = undefined;
    }
    const executable = state?.executable ?? null;
    if (this.seen !== undefined && this.seen !== executable && executable) {
      setImmediate(() => this.installedEmitter.fire()); // another window updated it
    }
    this.seen = executable;
    return state;
  }

  /** Whether a file belongs to a compiler the extension installed. */
  owns(file: string): boolean {
    return file.startsWith(this.root + path.sep);
  }

  /** Removes the versions before the installed one, unless something still runs them. */
  async sweep(now = Date.now()): Promise<void> {
    if (!this.installed()) {
      return;
    }
    try {
      await exclusively(this.root, async () => {
        const state = this.installed(); // again: another window may have changed it until now
        const removed = state ? await sweep(this.root, { dir: state.dir, since: fs.statSync(this.stateFile()).mtimeMs }, now) : [];
        if (removed.length) {
          this.log.appendLine(`removed ${removed.join(", ")}, which nothing uses any more`);
        }
      });
    } catch (err) {
      this.log.appendLine(`could not remove an older compiler: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** The version of an executable, asked once for each build of it. */
  private version(executable: string): Promise<Version | undefined> {
    const stat = fs.statSync(executable);
    const key = `${executable}|${stat.mtimeMs}|${stat.size}`;
    let version = this.versions.get(key);
    if (!version) {
      version = compilerVersion(executable);
      this.versions.set(key, version);
    }
    return version;
  }

  /**
   * The compiler to use: the meem.path setting, then the installed one, then PATH.
   * `quiet` is for work the user did not ask for (checks, completion): no messages.
   */
  async resolve(quiet = false): Promise<Compiler | undefined> {
    const configured = vscode.workspace.getConfiguration("meem").get<string>("path", "").trim();
    if (configured) {
      const expanded = configured.replace(/^~(?=$|[\\/])/, process.env.HOME || "~");
      if (!isExecutable(expanded)) {
        if (quiet) {
          return undefined;
        }
        vscode.window.showErrorMessage(`The "meem.path" setting points to "${configured}", which is not an executable file.`);
        return undefined;
      }
      return { path: expanded, source: "setting", version: await this.version(expanded) };
    }
    const state = this.installed();
    if (state) {
      return { path: state.executable, source: "installed", version: parseVersion(state.version) };
    }
    const onPath = findOnPath("meem");
    if (onPath) {
      return { path: onPath, source: "PATH", version: await this.version(onPath) };
    }
    return undefined;
  }

  /** A compiler, installing one (after asking when not on first run) if none is found. */
  async require(): Promise<Compiler | undefined> {
    const found = await this.resolve();
    if (found) {
      return found;
    }
    if (vscode.workspace.getConfiguration("meem").get<string>("path", "").trim()) {
      return undefined; // the setting is wrong; resolve() already said so
    }
    if (!isSupportedPlatform()) {
      vscode.window.showErrorMessage(UNSUPPORTED_MESSAGE);
      return undefined;
    }
    const choice = await vscode.window.showInformationMessage(
      "No Meem compiler was found. Download the latest official release?",
      "Install",
      "Set Path…"
    );
    if (choice === "Install") {
      return this.install();
    }
    if (choice === "Set Path…") {
      vscode.commands.executeCommand("workbench.action.openSettings", "meem.path");
    }
    return undefined;
  }

  /** First activation: install silently-with-progress when nothing is found. */
  async firstRun(): Promise<void> {
    const key = "meem.firstRunDone";
    if (this.context.globalState.get<boolean>(key)) {
      return;
    }
    await this.context.globalState.update(key, true);
    if (!vscode.workspace.getConfiguration("meem").get<boolean>("autoInstall", true)) {
      return;
    }
    if (await this.resolve()) {
      return;
    }
    if (!isSupportedPlatform()) {
      vscode.window.showWarningMessage(UNSUPPORTED_MESSAGE);
      return;
    }
    await this.install();
  }

  /** The Install/Update command. A compiler of the user's own stays theirs: say so before installing another. */
  async installCommand(): Promise<Compiler | undefined> {
    const current = await this.resolve(true);
    const version = current?.version?.raw ?? "(unknown version)";
    if (current?.source === "setting") {
      const choice = await vscode.window.showInformationMessage(
        `Meem ${version} comes from the "meem.path" setting, and the extension does not update it. Clear the setting to use a compiler that the extension installs and updates.`,
        "Open Settings"
      );
      if (choice) {
        void vscode.commands.executeCommand("workbench.action.openSettings", "meem.path");
      }
      return undefined;
    }
    if (current?.source === "PATH") {
      const choice = await vscode.window.showInformationMessage(
        `Meem ${version} comes from your PATH, and the extension does not change it. Install the latest official release for the extension to use instead?`,
        "Install"
      );
      if (!choice) {
        return undefined;
      }
    }
    return this.install();
  }

  /** Installs `release`, or the latest one, and shows how it goes. */
  install(release?: CompilerRelease): Promise<Compiler | undefined> {
    if (!this.installing) {
      this.installing = this.doInstall(release).finally(() => {
        this.installing = undefined;
      });
    }
    return this.installing;
  }

  private async doInstall(given?: CompilerRelease): Promise<Compiler | undefined> {
    if (!isSupportedPlatform()) {
      vscode.window.showErrorMessage(UNSUPPORTED_MESSAGE);
      return undefined;
    }
    try {
      return await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: "Meem", cancellable: true },
        async (progress, token) => {
          await this.updatingNow?.catch(() => undefined); // its failure is quiet; this one's is not
          progress.report({ message: LOOKING_UP });
          const release = given ?? (await this.latest(token));
          const { version } = release;
          const installed = await this.place(release, progress, token);
          vscode.window.showInformationMessage(
            installed ? `Meem ${version.raw} is installed.` : `Meem ${version.raw} is already installed${given ? "" : " and is the latest release"}.`
          );
          return { path: this.installed()!.executable, source: "installed", version } as const;
        }
      );
    } catch (err) {
      this.sayFailed(err);
      return undefined;
    }
  }

  private sayFailed(err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    this.log.appendLine(`install failed: ${message}`);
    if (err instanceof BusyError) {
      vscode.window.showInformationMessage("Another window is installing the Meem compiler. It will be used here too.");
    } else if (!(err instanceof vscode.CancellationError) && (err as Error)?.name !== "AbortError") {
      vscode.window.showErrorMessage(`Installing the Meem compiler failed: ${message}`);
    }
  }

  /** The latest release and the way to it from `current`, for a user who waits; undefined, and it is said, when that fails. */
  async lookUp(current: Version): Promise<{ latest: CompilerRelease; plan: Plan<CompilerRelease> } | undefined> {
    try {
      return await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: "Meem", cancellable: true },
        async (progress, token) => {
          progress.report({ message: LOOKING_UP });
          const latest = await this.latest(token);
          return { latest, plan: await this.plan(current, latest, token) };
        }
      );
    } catch (err) {
      this.sayFailed(err);
      return undefined;
    }
  }

  /** Reads the releases between `current` and `latest`: any of them may break programs, not only the last. */
  async plan(current: Version, latest: CompilerRelease, token: vscode.CancellationToken): Promise<Plan<CompilerRelease>> {
    if (compareVersions(latest.version, current) <= 0) {
      return {};
    }
    const url = releasesApi().replace(/\/latest$/, "?per_page=100");
    const others: CompilerRelease[] = [];
    for (const release of (await (await get(url, token)).json()) as Release[]) {
      if (release.draft || release.prerelease) {
        continue;
      }
      try {
        others.push(this.read(release));
      } catch (err) {
        this.log.appendLine(`left out: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return plan(current, latest, others);
  }

  /** What the latest release holds for this machine. */
  async latest(token: vscode.CancellationToken): Promise<CompilerRelease> {
    return this.read((await (await get(releasesApi(), token)).json()) as Release);
  }

  private read(release: Release): CompilerRelease {
    const { archive, checksum } = pickAssets(release.assets || []);
    if (!archive || !checksum) {
      throw new Error(`release ${release.tag_name} has no linux-x86_64 archive with a .sha256 file`);
    }
    const version = parseVersion(release.tag_name) || parseVersion(archive.name);
    if (!version) {
      throw new Error(`cannot read a version from release ${release.tag_name}`);
    }
    return { version, notes: release.body ?? "", archive, checksum };
  }

  /** Installs a release with no message at all; throws when it cannot. False: it is there already. */
  async update(release: CompilerRelease): Promise<boolean> {
    if (this.installing) {
      return false; // the user is at it
    }
    const source = new vscode.CancellationTokenSource();
    const update = this.place(release, { report: () => undefined }, source.token);
    this.updatingNow = update;
    try {
      return await update;
    } finally {
      this.updatingNow = undefined;
      source.dispose();
    }
  }

  /**
   * Downloads, verifies and tries a release beside the installed one, and only then makes it
   * the one to use. False when it is installed already.
   */
  private place(release: CompilerRelease, progress: Progress, token: vscode.CancellationToken): Promise<boolean> {
    const { version, archive, checksum } = release;
    return exclusively(this.root, async () => {
      if (this.installed()?.version === version.raw) {
        return false;
      }
      this.updating = version.raw;
      this.progressEmitter.fire();
      const work = fs.mkdtempSync(path.join(this.root, ".download-"));
      try {
        const archivePath = path.join(work, archive.name);
        progress.report({ message: `Downloading Meem ${version.raw}…` });
        let reported = 0;
        const actual = await downloadVerified(archive, checksum, archivePath, token, (bytes, total) => {
          const pct = total ? Math.floor((bytes / total) * 90) : 0;
          if (pct > reported) {
            progress.report({ increment: pct - reported, message: `Downloading Meem ${version.raw}… ${Math.round(bytes / 1048576)} MB` });
            reported = pct;
          }
        });
        this.log.appendLine(`downloaded ${archive.name}, sha256 ${actual} verified`);

        progress.report({ message: "Unpacking…" });
        const unpacked = path.join(work, "unpacked");
        fs.mkdirSync(unpacked);
        // GNU tar refuses members with ".." or absolute paths by default.
        await exec("tar", ["-xJf", archivePath, "-C", unpacked, "--no-same-owner", "--no-same-permissions"], 300000);
        const top = fs.readdirSync(unpacked);
        const inner = top.length === 1 && fs.statSync(path.join(unpacked, top[0])).isDirectory() ? top[0] : "";
        const name = path.join(inner, "meem");
        const fresh = path.join(unpacked, name);
        if (!isExecutable(fresh)) {
          throw new Error(`${archive.name} holds no executable "meem"`);
        }
        progress.report({ message: "Trying it…" });
        if (!(await compilerVersion(fresh))) {
          throw new Error(`the downloaded compiler does not run (${name} --version failed)`);
        }
        await exec(fresh, ["--self-test"], 120000).catch((err: Error & { stderr?: string; stdout?: string }) => {
          throw new Error(`the downloaded compiler fails its self-check: ${(err.stderr || err.stdout || err.message).trim()}`);
        });
        if (token.isCancellationRequested) {
          throw new vscode.CancellationError();
        }

        const dir = freshFolder(this.root, version.raw);
        fs.renameSync(unpacked, dir);
        const state: InstalledState = { version: version.raw, dir, executable: path.join(dir, name) };
        // In one step: another window may read it at any time.
        const next = path.join(work, "installed.json");
        fs.writeFileSync(next, JSON.stringify(state, null, 2));
        fs.renameSync(next, this.stateFile());
        this.seen = state.executable;
        this.log.appendLine(`installed Meem ${version.raw} at ${state.executable}`);
      } finally {
        this.updating = undefined;
        await fs.promises.rm(work, { recursive: true, force: true });
        this.progressEmitter.fire();
      }
      this.installedEmitter.fire();
      return true;
    });
  }
}
