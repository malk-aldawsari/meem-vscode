import * as vscode from "vscode";
import * as path from "path";
import { CompilerManager } from "./compiler";
import { CompilerUpdater } from "./compilerUpdate";
import { Checker } from "./diagnostics";
import { registerFeatures } from "./features";
import { MigrationNotice, Migrator } from "./migration";
import { quickFixes } from "./quickFixes";
import { SelfUpdater } from "./selfUpdate";
import { LanguageService } from "./service";
import { CompilerStatus } from "./statusBar";
import { buildArgs, commandLine, runArgs, shellQuote } from "./commandLine";

const TERMINAL_NAME = "Meem";
let terminal: vscode.Terminal | undefined;

function meemTerminal(cwd: string): vscode.Terminal {
  if (terminal && terminal.exitStatus === undefined) {
    return terminal;
  }
  terminal = vscode.window.createTerminal({ name: TERMINAL_NAME, cwd });
  return terminal;
}

async function targetDocument(uri?: vscode.Uri): Promise<vscode.TextDocument | undefined> {
  const doc = uri instanceof vscode.Uri ? await vscode.workspace.openTextDocument(uri) : vscode.window.activeTextEditor?.document;
  if (!doc) {
    vscode.window.showErrorMessage("Open a Meem (.me) file first.");
    return undefined;
  }
  if (doc.uri.scheme !== "file") {
    vscode.window.showErrorMessage("Save the file to disk before running it.");
    return undefined;
  }
  if (doc.isDirty && !(await doc.save())) {
    vscode.window.showErrorMessage(`Could not save ${path.basename(doc.fileName)}.`);
    return undefined;
  }
  return doc;
}

export interface MeemApi {
  compilers: CompilerManager;
  language: LanguageService;
  updater: SelfUpdater;
  compilerUpdater: CompilerUpdater;
  status: CompilerStatus;
  migration: MigrationNotice;
  migrator: Migrator;
  /** The last command line sent to the terminal (for tests). */
  lastCommandLine(): string | undefined;
}

export function activate(context: vscode.ExtensionContext): MeemApi {
  const log = vscode.window.createOutputChannel("Meem");
  const compilers = new CompilerManager(context, log);
  const language = new LanguageService(context, compilers, log);
  const updater = new SelfUpdater(context, log);
  const compilerUpdater = new CompilerUpdater(compilers, log);
  const status = new CompilerStatus(compilers, compilerUpdater);
  const migration = new MigrationNotice(context.globalState);
  const migrator = new Migrator(compilers, log);
  let last: string | undefined;

  const send = async (uri: vscode.Uri | undefined, kind: "run" | "build") => {
    const doc = await targetDocument(uri);
    if (!doc) {
      return;
    }
    const compiler = await compilers.require();
    if (!compiler) {
      return;
    }
    const file = path.basename(doc.fileName);
    const args = kind === "run" ? runArgs(compiler.version, file) : buildArgs(file);
    if (!compiler.version) {
      log.appendLine(`could not read the version of ${compiler.path}; assuming "meem run".`);
    }
    const line = commandLine(compiler.path, args);
    last = line;
    log.appendLine(`${kind}: ${line}  (in ${path.dirname(doc.fileName)})`);
    const term = meemTerminal(path.dirname(doc.fileName));
    term.show(true);
    // Each command runs in the file's own directory, as imports resolve from there.
    const sep = process.platform === "win32" ? "; " : " && ";
    term.sendText(`cd ${shellQuote(path.dirname(doc.fileName))}${sep}${line}`, true);
  };

  context.subscriptions.push(
    log,
    migrator,
    new Checker(compilers, language, migration, migrator, log),
    language,
    updater,
    compilerUpdater,
    status,
    ...registerFeatures(language, compilers),
    vscode.languages.registerCodeActionsProvider({ language: "meem", scheme: "file" }, quickFixes, {
      providedCodeActionKinds: [vscode.CodeActionKind.QuickFix],
    }),
    vscode.commands.registerCommand("meem.run", (uri?: vscode.Uri) => send(uri, "run")),
    vscode.commands.registerCommand("meem.build", (uri?: vscode.Uri) => send(uri, "build")),
    vscode.commands.registerCommand("meem.migrateFile", (uri?: vscode.Uri) => migrator.run(uri)),
    vscode.commands.registerCommand("meem.installCompiler", () => compilerUpdater.command()),
    vscode.commands.registerCommand("meem.showCompilerVersion", async () => {
      const compiler = await compilers.resolve();
      if (!compiler) {
        vscode.window.showInformationMessage("No Meem compiler found. Run \"Meem: Install/Update Compiler\" or set \"meem.path\".");
        return undefined;
      }
      vscode.window.showInformationMessage(
        `Meem ${compiler.version?.raw ?? "(unknown version)"} — ${compiler.path} (from ${compiler.source})`
      );
      return compiler;
    }),
    vscode.window.onDidCloseTerminal((t) => {
      if (t === terminal) {
        terminal = undefined;
      }
    })
  );

  if (process.env.MEEM_VSCODE_SKIP_FIRST_RUN !== "1") {
    void compilers.firstRun().finally(() => compilerUpdater.start());
  }

  updater.start();

  return { compilers, language, updater, compilerUpdater, status, migration, migrator, lastCommandLine: () => last };
}

export function deactivate(): void {
  terminal = undefined;
}
