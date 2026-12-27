// Updates of the extension itself, for those who installed it from a .vsix file:
// no store tells them about a new release. Nothing is installed unless the user
// presses the button.
import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import { compareVersions, installedFromFile, parseVersion } from "./commandLine";
import { Asset, downloadVerified, get, Release } from "./download";

const RELEASES_API = "https://api.github.com/repos/Malk-Aldawsari/meem-vscode/releases/latest";
const DAY = 24 * 60 * 60 * 1000;
const LAST_CHECK = "meem.lastUpdateCheck";
/** Every release has the extension under this name, too. */
const VSIX = "meem.vsix";

export class SelfUpdater implements vscode.Disposable {
  private timer: NodeJS.Timeout | undefined;
  /** An offer is on the screen. */
  private busy = false;
  /** An update was installed, and waits for a reload. */
  private updated = false;

  constructor(private readonly context: vscode.ExtensionContext, private readonly log: vscode.OutputChannel) {}

  start(): void {
    void this.check();
    // An editor may stay open for weeks.
    this.timer = setInterval(() => void this.check(), DAY / 24);
  }

  dispose(): void {
    clearInterval(this.timer);
  }

  /** Whether this copy was installed from a file. When that is not certain, it was not: a store has its own updates. */
  fromFile(): boolean {
    if (this.context.extensionMode !== vscode.ExtensionMode.Production) {
      return false;
    }
    const lists = [
      path.join(this.context.globalStorageUri.fsPath, "..", "..", "extensions.json"), // a profile's own list
      path.join(this.context.extensionPath, "..", "extensions.json"),
    ];
    for (const list of lists) {
      let text: string;
      try {
        text = fs.readFileSync(list, "utf8");
      } catch {
        continue;
      }
      const answer = installedFromFile(text, this.context.extension.id, path.basename(this.context.extensionPath));
      if (answer !== undefined) {
        return answer;
      }
    }
    return false;
  }

  /** Looks for a newer release, once a day at most, and offers it. */
  async check(now = Date.now()): Promise<void> {
    const last = this.context.globalState.get<number>(LAST_CHECK, 0);
    const wanted = vscode.workspace.getConfiguration("meem").get<boolean>("checkForUpdates", true);
    // A `last` in the future is a clock that was wrong.
    if (this.busy || this.updated || !wanted || (last <= now && now - last < DAY) || !this.fromFile()) {
      return;
    }
    this.busy = true;
    try {
      await this.context.globalState.update(LAST_CHECK, now); // a failure counts, too
      // Only the extension tests override the address, to point at a local server.
      const url = process.env.MEEM_VSCODE_SELF_RELEASES_API || RELEASES_API;
      const source = new vscode.CancellationTokenSource();
      const timeout = setTimeout(() => source.cancel(), 30000);
      let release: Release;
      try {
        release = (await (await get(url, source.token)).json()) as Release;
      } finally {
        clearTimeout(timeout);
        source.dispose();
      }
      const latest = parseVersion(release.tag_name);
      const current = parseVersion(String(this.context.extension.packageJSON.version));
      const vsix = release.assets.find((a) => a.name === VSIX);
      const checksum = release.assets.find((a) => a.name === `${VSIX}.sha256`);
      if (!latest || !current || !vsix || !checksum || compareVersions(latest, current) <= 0) {
        return;
      }
      const choice = await vscode.window.showInformationMessage(
        `Version ${latest.raw} of the Meem extension is available (you have ${current.raw}).`,
        "Update"
      );
      if (choice === "Update" && (await this.install(latest.raw, vsix, checksum))) {
        this.updated = true;
        await this.offerReload(latest.raw);
      }
    } catch (err) {
      // The user did not ask for this check, so its failure is not their concern.
      this.log.appendLine(`looking for an extension update failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.busy = false;
    }
  }

  private async install(version: string, vsix: Asset, checksum: Asset): Promise<boolean> {
    const root = this.context.globalStorageUri.fsPath;
    let work: string | undefined;
    try {
      fs.mkdirSync(root, { recursive: true });
      work = fs.mkdtempSync(path.join(root, ".update-"));
      const file = path.join(work, VSIX);
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Updating the Meem extension to ${version}…`, cancellable: true },
        async (_progress, token) => {
          const digest = await downloadVerified(vsix, checksum, file, token);
          this.log.appendLine(`downloaded extension ${version}, sha256 ${digest} verified`);
          await vscode.commands.executeCommand("workbench.extensions.installExtension", vscode.Uri.file(file));
        }
      );
      this.log.appendLine(`installed extension ${version}`);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log.appendLine(`extension update failed: ${message}`);
      if (!(err instanceof vscode.CancellationError) && (err as Error)?.name !== "AbortError") {
        vscode.window.showErrorMessage(`Updating the Meem extension failed: ${message}`);
      }
      return false;
    } finally {
      if (work) {
        fs.rmSync(work, { recursive: true, force: true });
      }
    }
  }

  private async offerReload(version: string): Promise<void> {
    const choice = await vscode.window.showInformationMessage(
      `Version ${version} of the Meem extension is installed. Reload the window to use it.`,
      "Reload Window"
    );
    if (choice === "Reload Window") {
      await vscode.commands.executeCommand("workbench.action.reloadWindow");
    }
  }
}
