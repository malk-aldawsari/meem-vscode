// Files in the syntax of an earlier Meem: where to read what changed, and the
// compiler's own `meem migrate`, which runs only when the user asks for it and agrees.
import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import { execFile } from "child_process";
import { compareVersions, parseVersion } from "./commandLine";
import { CompilerManager } from "./compiler";
import { MigrateOutput, parseMigrate, Place } from "./migrateOutput";
import { realPath } from "./service";

const GUIDES = "https://github.com/Malk-Aldawsari/meem-compiler/blob/HEAD/docs/handbook/migration";
export const SHOWN = "meem.migrationGuidesShown";
export const MIGRATE = "Migrate this file";
/** The files that the button is shown for. */
const OLDER_FILES = "meem.olderFiles";
const SINCE = parseVersion("0.23.0")!;
const VERSIONS = ["0.22.1", "0.22", "0.21"];

/** Shows where to read what changed, once for each release that changed the language. The file is never touched. */
export class MigrationNotice {
  constructor(readonly state: vscode.Memento) {}

  /** `minor`: 22 for a file written before 0.22. `canMigrate`: the compiler in use has `meem migrate`. */
  async show(file: string, minor: number, canMigrate = false): Promise<void> {
    const shown = this.state.get<number[]>(SHOWN, []);
    if (shown.includes(minor)) {
      return;
    }
    void this.state.update(SHOWN, [...shown, minor]);
    const open = "Open the migration guide";
    const chosen = await vscode.window.showInformationMessage(
      `${path.basename(file)} looks written for a Meem before 0.${minor}. ` +
        (canMigrate ? "The compiler can rewrite it, after you agree; the guide shows what changed." : "The guide shows what changed and what to write now."),
      ...(canMigrate ? [MIGRATE] : []),
      open
    );
    if (chosen === MIGRATE) {
      await vscode.commands.executeCommand("meem.migrateFile", vscode.Uri.file(file));
    } else if (chosen === open) {
      await vscode.env.openExternal(vscode.Uri.parse(`${GUIDES}/0.${minor - 1}-to-0.${minor}.md`));
    }
  }
}

interface Ran {
  code: number;
  stdout: string;
  stderr: string;
}

/** The "Migrate this file" button. */
export class Migrator implements vscode.Disposable {
  /** What is left to do by hand, in the Problems view. */
  readonly places = vscode.languages.createDiagnosticCollection("meem migrate");
  private readonly older = new Set<string>();
  private readonly doneEmitter = new vscode.EventEmitter<string[]>();
  /** Fires with the files that were rewritten, when the editor has their new text. */
  readonly onDidMigrate = this.doneEmitter.event;
  private readonly subscriptions: vscode.Disposable[];
  private busy = false;

  constructor(private readonly compilers: CompilerManager, private readonly log: vscode.OutputChannel) {
    this.subscriptions = [
      this.places,
      this.doneEmitter,
      vscode.workspace.onDidChangeTextDocument((e) => this.edited(e)),
      vscode.workspace.onDidCloseTextDocument((d) => this.mark(d.fileName, false)),
    ];
  }

  dispose(): void {
    this.subscriptions.forEach((d) => d.dispose());
  }

  /** Whether the compiler in use can migrate. */
  async able(): Promise<boolean> {
    const version = (await this.compilers.resolve(true))?.version;
    return !!version && compareVersions(version, SINCE) >= 0;
  }

  /** Shows the button for a file, or takes it away. */
  mark(file: string, older: boolean): void {
    if (this.older.has(file) !== older) {
      this.older[older ? "add" : "delete"](file);
      void vscode.commands.executeCommand("setContext", OLDER_FILES, [...this.older]);
    }
  }

  isMarked(file: string): boolean {
    return this.older.has(file);
  }

  async run(uri?: vscode.Uri): Promise<void> {
    if (this.busy) {
      return;
    }
    this.busy = true;
    try {
      await this.migrate(uri);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log.appendLine(`migrate failed: ${message}`);
      void vscode.window.showErrorMessage(`Migrating failed: ${message}`);
    } finally {
      this.busy = false;
    }
  }

  private async migrate(uri?: vscode.Uri): Promise<void> {
    const doc = uri instanceof vscode.Uri ? await vscode.workspace.openTextDocument(uri) : vscode.window.activeTextEditor?.document;
    if (!doc || doc.languageId !== "meem" || doc.uri.scheme !== "file") {
      void vscode.window.showErrorMessage("Open a Meem (.me) file first.");
      return;
    }
    const compiler = await this.compilers.resolve();
    if (!compiler || !(await this.able())) {
      void vscode.window.showErrorMessage("Migrating a file needs Meem 0.23.0 or later. Update the compiler first, with \"Meem: Install/Update Compiler\".");
      return;
    }
    const file = doc.fileName;
    const name = path.basename(file);
    if (!(await this.saved([doc]))) {
      return;
    }
    let from: string | undefined;
    for (;;) {
      // This writes nothing: it tells what there is to agree to.
      const plan = await this.ask(compiler.path, file, from, true);
      if (!plan) {
        return;
      }
      if (plan.left.length) {
        await this.showLeft(name, plan);
        return;
      }
      if (!plan.changed.length) {
        await this.unchanged(name, plan);
        return;
      }
      const touched = new Set(plan.changed.map(realPath));
      if (!(await this.saved(vscode.workspace.textDocuments.filter((d) => d.uri.scheme === "file" && touched.has(realPath(d.fileName)))))) {
        return;
      }
      const other = "Written for Another Version…";
      const detail = [
        `This rewrites ${plan.changed.length > 1 ? "these files, the ones it imports included" : "this file"}:`,
        ...plan.changed.map((f) => `  ${vscode.workspace.asRelativePath(f)}`),
        "",
        "The original of each stays beside it, with .bak after its name. Nothing is written unless the result compiles.",
        "",
        `Read as written for Meem ${plan.source}.`,
        ...plan.notes.map((n) => n.replace(/\s*If (this program was written for [\d.]+), use\s+--from [\d.]+/, (_, was: string) => ` If ${was}, choose "${other}"`)),
      ].join("\n");
      const choice = await vscode.window.showWarningMessage(
        `Migrate ${name} to the syntax of Meem ${compiler.version!.raw}?`,
        { modal: true, detail },
        "Migrate",
        ...(plan.notes.length ? [other] : [])
      );
      if (choice === other) {
        from = await vscode.window.showQuickPick(VERSIONS, { placeHolder: `Which Meem was ${name} written for?` });
        if (!from) {
          return;
        }
        continue;
      }
      if (choice !== "Migrate") {
        return;
      }
      // The user agreed to this reading of the program, and to no other.
      const done = await this.ask(compiler.path, file, plan.source, false);
      if (done) {
        await (done.left.length ? this.showLeft(name, done) : this.finished(file, done));
      }
      return;
    }
  }

  /** Whether nothing is unsaved: the tool reads the files on the disk. */
  private async saved(docs: vscode.TextDocument[]): Promise<boolean> {
    const dirty = docs.filter((d) => d.isDirty);
    if (!dirty.length) {
      return true;
    }
    const names = dirty.map((d) => path.basename(d.fileName)).join(", ");
    const choice = await vscode.window.showWarningMessage(`${names} must be saved before migrating.`, "Save");
    return choice === "Save" && (await Promise.all(dirty.map((d) => d.save()))).every(Boolean);
  }

  private async ask(compiler: string, file: string, from: string | undefined, dry: boolean): Promise<MigrateOutput | undefined> {
    const args = ["migrate", file, ...(from ? ["--from", from] : []), ...(dry ? ["--dry-run"] : [])];
    const { code, stdout, stderr } = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: "Meem: migrating…" },
      () =>
        new Promise<Ran>((resolve, reject) =>
          execFile(compiler, args, { cwd: path.dirname(file), timeout: 120000, maxBuffer: 16 * 1024 * 1024 }, (err, out, errors) => {
            const exit = err ? (err as { code?: unknown }).code : 0;
            typeof exit === "number" ? resolve({ code: exit, stdout: out, stderr: errors }) : reject(err);
          })
        )
    );
    this.log.appendLine(`meem ${args.join(" ")}\n${stdout}${stderr}`);
    const result = parseMigrate(stdout);
    if (code !== 0 && !(code === 2 && result.left.length)) {
      void vscode.window.showErrorMessage(`Nothing was changed: ${(stderr || stdout).trim().replace(/^error: /, "") || `meem migrate ended with ${code}`}`);
      return undefined;
    }
    return result;
  }

  private async finished(file: string, { changed, look }: MigrateOutput): Promise<void> {
    await this.reloaded(changed);
    this.publish(look, vscode.DiagnosticSeverity.Information);
    this.mark(file, false);
    this.doneEmitter.fire(changed);
    const name = path.basename(file);
    const more = changed.filter((f) => realPath(f) !== realPath(file)).length;
    const compare = "Compare with the Original";
    const show = "Show What to Look At";
    const choice = await vscode.window.showInformationMessage(
      `Migrated ${changed.length === more ? "" : name}${more ? `${changed.length === more ? "" : " and "}${more} imported file${more > 1 ? "s" : ""}` : ""}. The original is kept with .bak after its name.` +
        (look.length ? ` ${look.length} line${look.length > 1 ? "s need" : " needs"} a look, in the Problems view.` : ""),
      compare,
      ...(look.length ? [show] : [])
    );
    if (choice === compare) {
      const first = changed.find((f) => realPath(f) === realPath(file)) ?? changed[0];
      await vscode.commands.executeCommand("vscode.diff", vscode.Uri.file(`${first}.bak`), vscode.Uri.file(first), `${path.basename(first)}: before and after`);
    } else if (choice === show) {
      await this.reveal(look);
    }
  }

  /** The syntax is that of this version; what a line means may still be another (from 0.25 on). */
  private async unchanged(name: string, { look }: MigrateOutput): Promise<void> {
    this.publish(look, vscode.DiagnosticSeverity.Information);
    const show = "Show What to Look At";
    const choice = await vscode.window.showInformationMessage(
      `There is nothing to change in ${name}.` + (look.length ? ` ${look.length} line${look.length > 1 ? "s need" : " needs"} a look, in the Problems view.` : ""),
      ...(look.length ? [show] : [])
    );
    if (choice === show) {
      await this.reveal(look);
    }
  }

  private async showLeft(name: string, { left }: MigrateOutput): Promise<void> {
    this.publish(left, vscode.DiagnosticSeverity.Warning);
    const show = "Show";
    const many = left.length > 1;
    const choice = await vscode.window.showWarningMessage(
      `Nothing was changed: ${left.length} place${many ? "s" : ""} in ${name}${left.some((p) => path.basename(p.file) !== name) ? " and what it imports" : ""} need${many ? "" : "s"} a decision of yours first. ` +
        `Change ${many ? "them" : "it"} by hand, save, and press "${MIGRATE}" again.`,
      show
    );
    if (choice === show) {
      await this.reveal(left);
    }
  }

  private async reveal(places: Place[]): Promise<void> {
    const at = new vscode.Position((places[0].line ?? 1) - 1, 0);
    await vscode.window.showTextDocument(vscode.Uri.file(places[0].file), { selection: new vscode.Range(at, at) });
    await vscode.commands.executeCommand("workbench.actions.view.problems");
  }

  private publish(places: Place[], severity: vscode.DiagnosticSeverity): void {
    this.places.clear();
    const byFile = new Map<string, vscode.Diagnostic[]>();
    for (const p of places) {
      const row = (p.line ?? 1) - 1;
      const doc = vscode.workspace.textDocuments.find((d) => d.uri.scheme === "file" && realPath(d.fileName) === realPath(p.file));
      const range = doc && row < doc.lineCount ? new vscode.Range(row, doc.lineAt(row).firstNonWhitespaceCharacterIndex, row, doc.lineAt(row).text.trimEnd().length) : new vscode.Range(row, 0, row, 1);
      const d = new vscode.Diagnostic(range, p.message, severity);
      d.source = "meem migrate";
      const key = doc?.fileName ?? p.file;
      byFile.set(key, [...(byFile.get(key) ?? []), d]);
    }
    for (const [file, list] of byFile) {
      this.places.set(vscode.Uri.file(file), list);
    }
  }

  /** A changed line is taken as done, and the others move with the text. */
  private edited(e: vscode.TextDocumentChangeEvent): void {
    const list = this.places.get(e.document.uri);
    if (!list?.length || !e.contentChanges.length) {
      return;
    }
    let kept = [...list];
    for (const c of e.contentChanges) {
      const by = c.text.split("\n").length - 1 - (c.range.end.line - c.range.start.line);
      kept = kept.flatMap((d) => {
        if (c.range.end.isBeforeOrEqual(d.range.start) && (c.range.end.line < d.range.start.line || by !== 0)) {
          const moved = new vscode.Diagnostic(d.range.with(d.range.start.translate(by), d.range.end.translate(by)), d.message, d.severity);
          moved.source = d.source;
          return [moved];
        }
        return c.range.start.isAfterOrEqual(d.range.end) && (c.range.start.line > d.range.end.line || c.text.startsWith("\n")) ? [d] : [];
      });
    }
    this.places.set(e.document.uri, kept);
  }

  /** The editor reads a file that changed on the disk again, a little later. */
  private async reloaded(files: string[]): Promise<void> {
    const real = new Set(files.map(realPath));
    const docs = vscode.workspace.textDocuments.filter((d) => d.uri.scheme === "file" && real.has(realPath(d.fileName)));
    const texts = new Map(docs.map((d) => [d, fs.readFileSync(d.fileName, "utf8").replace(/^\uFEFF/, "")]));
    for (let i = 0; i < 100 && docs.some((d) => !d.isClosed && d.getText() !== texts.get(d)); i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}
