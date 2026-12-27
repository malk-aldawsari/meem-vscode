import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import { execFile } from "child_process";
import { isSupportedPlatform, parseVersion, pickAssets, Version } from "./commandLine";
import { downloadVerified, get, Release } from "./download";

export const RELEASES_API = "https://api.github.com/repos/Malk-Aldawsari/meem-compiler/releases/latest";

export const UNSUPPORTED_MESSAGE =
  "Meem currently runs on Linux x86_64 only, so the compiler cannot be installed on this machine. " +
  "If you have a Meem compiler that works here, set its path in the \"meem.path\" setting.";

export interface Compiler {
  path: string;
  source: "setting" | "installed" | "PATH";
  version?: Version;
}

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
  private readonly versions = new Map<string, Promise<Version | undefined>>();
  private readonly installedEmitter = new vscode.EventEmitter<void>();
  /** Fires after a compiler was installed or updated. */
  readonly onDidInstall = this.installedEmitter.event;

  constructor(private readonly context: vscode.ExtensionContext, private readonly log: vscode.OutputChannel) {}

  private get root(): string {
    return path.join(this.context.globalStorageUri.fsPath, "compiler");
  }

  private stateFile(): string {
    return path.join(this.root, "installed.json");
  }

  installed(): InstalledState | undefined {
    try {
      const state = JSON.parse(fs.readFileSync(this.stateFile(), "utf8")) as InstalledState;
      return isExecutable(state.executable) ? state : undefined;
    } catch {
      return undefined;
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

  install(): Promise<Compiler | undefined> {
    if (!this.installing) {
      this.installing = this.doInstall().finally(() => {
        this.installing = undefined;
      });
    }
    return this.installing;
  }

  private async doInstall(): Promise<Compiler | undefined> {
    if (!isSupportedPlatform()) {
      vscode.window.showErrorMessage(UNSUPPORTED_MESSAGE);
      return undefined;
    }
    try {
      return await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: "Meem", cancellable: true },
        (progress, token) => this.download(progress, token)
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log.appendLine(`install failed: ${message}`);
      if (!(err instanceof vscode.CancellationError)) {
        vscode.window.showErrorMessage(`Installing the Meem compiler failed: ${message}`);
      }
      return undefined;
    }
  }

  private async download(
    progress: vscode.Progress<{ message?: string; increment?: number }>,
    token: vscode.CancellationToken
  ): Promise<Compiler | undefined> {
    progress.report({ message: "Looking up the latest compiler release…" });
    const release = (await (await get(releasesApi(), token)).json()) as Release;
    const { archive, checksum } = pickAssets(release.assets || []);
    if (!archive || !checksum) {
      throw new Error(`release ${release.tag_name} has no linux-x86_64 archive with a .sha256 file`);
    }
    const version = parseVersion(release.tag_name) || parseVersion(archive.name);
    if (!version) {
      throw new Error(`cannot read a version from release ${release.tag_name}`);
    }
    const current = this.installed();
    if (current && current.version === version.raw) {
      vscode.window.showInformationMessage(`Meem ${version.raw} is already installed and is the latest release.`);
      return { path: current.executable, source: "installed", version };
    }

    fs.mkdirSync(this.root, { recursive: true });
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
      const unpackDir = path.join(work, "unpacked");
      fs.mkdirSync(unpackDir);
      // GNU tar refuses members with ".." or absolute paths by default.
      await exec("tar", ["-xJf", archivePath, "-C", unpackDir, "--no-same-owner", "--no-same-permissions"], 300000);
      const top = fs.readdirSync(unpackDir);
      const base = top.length === 1 && fs.statSync(path.join(unpackDir, top[0])).isDirectory() ? path.join(unpackDir, top[0]) : unpackDir;
      const relExe = path.relative(unpackDir, path.join(base, "meem"));
      if (!isExecutable(path.join(unpackDir, relExe))) {
        throw new Error(`${archive.name} holds no executable "meem"`);
      }

      const finalDir = path.join(this.root, version.raw);
      fs.rmSync(finalDir, { recursive: true, force: true });
      fs.renameSync(unpackDir, finalDir);
      const executable = path.join(finalDir, relExe);
      const reported_version = await compilerVersion(executable);
      if (!reported_version) {
        throw new Error(`the downloaded compiler does not run (${executable} --version failed)`);
      }
      const state: InstalledState = { version: version.raw, dir: finalDir, executable };
      fs.writeFileSync(this.stateFile(), JSON.stringify(state, null, 2));

      // Remove older installed versions.
      for (const entry of fs.readdirSync(this.root)) {
        const full = path.join(this.root, entry);
        if (entry !== version.raw && /^\d+\.\d+\.\d+/.test(entry) && fs.statSync(full).isDirectory()) {
          fs.rmSync(full, { recursive: true, force: true });
        }
      }
      this.log.appendLine(`installed Meem ${version.raw} at ${executable}`);
      vscode.window.showInformationMessage(`Meem ${version.raw} is installed.`);
      this.installedEmitter.fire();
      return { path: executable, source: "installed", version: reported_version };
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }
}
