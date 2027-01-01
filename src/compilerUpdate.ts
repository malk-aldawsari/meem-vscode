// Keeps the compiler that the extension installed at the latest release: without asking when the
// release breaks no programs, and after one question when it does.
// A compiler of the user's own (meem.path, or on PATH) is never touched: only a notice.
import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import { Plan } from "./breaking";
import { Compiler, CompilerManager, CompilerRelease } from "./compiler";
import { BusyError } from "./compilerFiles";
import { compareVersions, isSupportedPlatform, parseVersion } from "./commandLine";

const HOUR = 60 * 60 * 1000;
const RELEASE_PAGE = "https://github.com/Malk-Aldawsari/meem-compiler/releases/tag/v";

interface Record {
  /** When the latest release was last asked for. */
  checked?: number;
  /** The compiler and the release that the user was told about. */
  noticed?: string;
  /** The release that breaks programs, and that the user was asked about. */
  asked?: string;
  /** The latest release, which waits for the user. */
  waiting?: string;
}

export class CompilerUpdater implements vscode.Disposable {
  private timer: NodeJS.Timeout | undefined;
  private busy = false;
  private readonly waitingEmitter = new vscode.EventEmitter<void>();
  /** Fires when `waiting()` may have changed. */
  readonly onDidChangeWaiting = this.waitingEmitter.event;

  constructor(private readonly compilers: CompilerManager, private readonly log: vscode.OutputChannel) {}

  start(): void {
    void this.check();
    // An editor may stay open for weeks.
    this.timer = setInterval(() => void this.check(), HOUR);
  }

  dispose(): void {
    clearInterval(this.timer);
    this.waitingEmitter.dispose();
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

  /** A release that changes the language and is newer than the installed compiler: only the user installs it. */
  waiting(): string | undefined {
    const waiting = parseVersion(this.record().waiting ?? "");
    const installed = parseVersion(this.compilers.installed()?.version ?? "");
    return waiting && installed && compareVersions(waiting, installed) > 0 ? waiting.raw : undefined;
  }

  /** Looks for a newer release, once a day at most; installs it, or asks first when it breaks programs. */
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
      let plan: Plan<CompilerRelease>;
      try {
        const latest = await this.compilers.latest(source.token);
        if (compareVersions(latest.version, current.version) <= 0) {
          return;
        }
        if (current.source !== "installed") {
          this.notice(current, latest.version.raw);
          return;
        }
        plan = await this.compilers.plan(current.version, latest, source.token);
      } finally {
        clearTimeout(timeout);
        source.dispose();
      }
      const asks = this.mustAsk(plan);
      try {
        if (plan.safe && (await this.compilers.update(plan.safe))) {
          this.show(`Meem updated to ${plan.safe.version.raw}`, plan.safe.version.raw);
        }
      } finally {
        if (asks) {
          void this.ask(plan); // it may stay on the screen for days
        }
      }
    } catch (err) {
      // The user did not ask for this, and the compiler they have still works.
      const message = err instanceof Error ? err.message : String(err);
      this.log.appendLine(err instanceof BusyError ? message : `updating the compiler failed, and the installed one stays: ${message}`);
    } finally {
      this.busy = false;
    }
  }

  /** The command, and a click on the status bar. */
  async command(): Promise<Compiler | undefined> {
    const current = await this.compilers.resolve(true);
    if (current?.source !== "installed" || !current.version) {
      return this.compilers.installCommand();
    }
    const found = await this.compilers.lookUp(current.version);
    if (!found) {
      return undefined;
    }
    return this.mustAsk(found.plan) ? this.ask(found.plan) : this.compilers.install(found.latest);
  }

  /** Whether the plan holds a release that breaks programs and that the user was not asked about; it is noted as asked. */
  private mustAsk(plan: Plan<CompilerRelease>): boolean {
    if (!plan.breaking) {
      return false;
    }
    const record = this.record();
    this.write({ ...record, asked: plan.because, waiting: plan.breaking.version.raw });
    this.waitingEmitter.fire();
    return record.asked !== plan.because;
  }

  private async ask({ breaking, guide, safety }: Plan<CompilerRelease>): Promise<Compiler | undefined> {
    const next = breaking!.version;
    const now = this.compilers.installed()?.version;
    // Those in a release that breaks nothing are installed already.
    const from = parseVersion(now ?? "");
    const fixes = safety && (!from || compareVersions(safety, from) > 0);
    this.log.appendLine(`Meem ${next.raw} changes the language, so it waits for an answer; ${now} stays until then`);
    const choice = await vscode.window.showInformationMessage(
      `Meem ${next.raw} changes the language${fixes ? " and includes safety fixes" : ""}, and programs written for ${now} may need changes: ` +
        `${guide ? `[migration guide](${guide})` : `[what changed](${RELEASE_PAGE}${next.raw})`}. ` +
        `After the update, run "Meem: Migrate this file" on them (it is meem migrate): it rewrites what it can, and points at the lines to look at. ` +
        `Until you update, ${now} goes on working. You can update later from the status bar.`,
      "Update",
      "Not now"
    );
    const installed = parseVersion(this.compilers.installed()?.version ?? "");
    // The answer may come late, after another window or a click on the status bar.
    if (choice !== "Update" || (installed && compareVersions(installed, next) >= 0)) {
      return undefined;
    }
    return this.compilers.install(breaking);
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
