// Keeps the compiler that the extension installed at the latest release, without asking.
// A compiler of the user's own (meem.path, or on PATH) is never touched: only a notice.
import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import { Compiler, CompilerManager } from "./compiler";
import { BusyError } from "./compilerFiles";
import { compareVersions, isSupportedPlatform } from "./commandLine";

const HOUR = 60 * 60 * 1000;
const RELEASE_PAGE = "https://github.com/Malk-Aldawsari/meem-compiler/releases/tag/v";

interface Record {
  /** When the latest release was last asked for. */
  checked?: number;
  /** The compiler and the release that the user was told about. */
  noticed?: string;
}

export class CompilerUpdater implements vscode.Disposable {
  private timer: NodeJS.Timeout | undefined;
  private busy = false;

  constructor(private readonly compilers: CompilerManager, private readonly log: vscode.OutputChannel) {}

  start(): void {
    void this.check();
    // An editor may stay open for weeks.
    this.timer = setInterval(() => void this.check(), HOUR);
  }

  dispose(): void {
    clearInterval(this.timer);
  }

  // A file, and not the extension's state: all windows see it at once.
  private get file(): string {
    return path.join(this.compilers.root, "update-check.json");
  }

  private record(): Record {
    try {
      return JSON.parse(fs.readFileSync(this.file, "utf8")) as Record;
    } catch {
      return {};
    }
  }

  private write(record: Record): void {
    fs.mkdirSync(this.compilers.root, { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(record));
  }

  /** Looks for a newer release, once a day at most, and installs it. */
  async check(now = Date.now()): Promise<void> {
    if (this.busy) {
      return;
    }
    this.busy = true;
    try {
      await this.compilers.sweep(now);
      const wanted = vscode.workspace.getConfiguration("meem").get<boolean>("autoUpdateCompiler", true);
      const last = this.record().checked ?? 0;
      // A `last` in the future is a clock that was wrong.
      if (!wanted || !isSupportedPlatform() || (last <= now && now - last < 24 * HOUR)) {
        return;
      }
      const current = await this.compilers.resolve(true);
      if (!current?.version) {
        return;
      }
      this.write({ ...this.record(), checked: now }); // a failure counts, too
      const source = new vscode.CancellationTokenSource();
      const timeout = setTimeout(() => source.cancel(), 30000);
      const latest = await this.compilers.latest(source.token).finally(() => {
        clearTimeout(timeout);
        source.dispose();
      });
      if (compareVersions(latest.version, current.version) <= 0) {
        return;
      }
      if (current.source !== "installed") {
        this.notice(current, latest.version.raw);
      } else if (await this.compilers.update(latest)) {
        this.show(`Meem updated to ${latest.version.raw}`, latest.version.raw);
      }
    } catch (err) {
      // The user did not ask for this, and the compiler they have still works.
      const message = err instanceof Error ? err.message : String(err);
      this.log.appendLine(err instanceof BusyError ? message : `updating the compiler failed, and the installed one stays: ${message}`);
    } finally {
      this.busy = false;
    }
  }

  /** Once for each release: what to do about it is the user's to decide. */
  private notice(current: Compiler, latest: string): void {
    const about = `${current.path} ${current.version?.raw} ${latest}`;
    if (this.record().noticed === about) {
      return;
    }
    this.write({ ...this.record(), noticed: about });
    const from = current.source === "setting" ? 'the "meem.path" setting' : "your PATH";
    this.show(
      `Meem ${latest} is available. You use ${current.version?.raw} from ${from} (${current.path}), which the extension does not update.`,
      latest
    );
  }

  private show(message: string, version: string): void {
    this.log.appendLine(message);
    void vscode.window.showInformationMessage(message, "What's new").then((choice) => {
      if (choice) {
        void vscode.env.openExternal(vscode.Uri.parse(RELEASE_PAGE + version));
      }
    });
  }
}
