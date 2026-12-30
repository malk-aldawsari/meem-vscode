import * as vscode from "vscode";
import { CompilerManager } from "./compiler";
import { CompilerUpdater } from "./compilerUpdate";

/** The compiler's version, while a Meem file is in front; a click runs the update command. */
export class CompilerStatus implements vscode.Disposable {
  readonly item = vscode.window.createStatusBarItem("meem.compiler", vscode.StatusBarAlignment.Right, 100);
  private readonly disposables: vscode.Disposable[];
  private turn = 0;
  visible = false;

  constructor(private readonly compilers: CompilerManager, private readonly updater: CompilerUpdater) {
    this.item.name = "Meem Compiler";
    this.item.command = "meem.installCompiler";
    const refresh = () => void this.refresh();
    this.disposables = [
      this.item,
      vscode.window.onDidChangeActiveTextEditor(refresh),
      // A document may change its language, and another window may update the compiler.
      vscode.workspace.onDidOpenTextDocument(refresh),
      vscode.window.onDidChangeWindowState(refresh),
      vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration("meem.path") && refresh()),
      compilers.onDidInstall(refresh),
      compilers.onDidChangeProgress(refresh),
      updater.onDidChangeWaiting(refresh),
    ];
    refresh();
  }

  async refresh(): Promise<void> {
    const turn = ++this.turn;
    this.visible = vscode.window.activeTextEditor?.document.languageId === "meem";
    if (!this.visible) {
      this.item.hide();
      return;
    }
    const compiler = await this.compilers.resolve(true);
    if (turn !== this.turn) {
      return; // a later one is on its way
    }
    const { updating } = this.compilers;
    if (compiler) {
      const from = { setting: 'from the "meem.path" setting', installed: "installed by the extension", PATH: "from your PATH" }[compiler.source];
      const waiting = compiler.source === "installed" && !updating ? this.updater.waiting() : undefined;
      this.item.text = `${updating ? "$(sync~spin) " : ""}Meem ${compiler.version?.raw ?? "(unknown version)"}${waiting ? " $(arrow-circle-up)" : ""}`;
      this.item.tooltip = updating ? `Updating to ${updating}…` : `Meem compiler, ${from}\n${compiler.path}\n${waiting ? `Meem ${waiting} is available, and it changes the language. Click to update` : "Click to install or update"}`;
    } else {
      this.item.text = updating ? "$(sync~spin) Meem" : "$(warning) Meem: no compiler";
      this.item.tooltip = updating ? `Installing ${updating}…` : "No Meem compiler was found. Click to install the latest release";
    }
    this.item.show();
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }
}
