import * as vscode from "vscode";
import { CompilerManager } from "./compiler";
import { LanguageService, realPath } from "./service";
import { CheckDiagnostic, CheckResult, dropNoMainForLibrary, isLibrary, Limiter, runCheck } from "./check";
import { utf16Offset } from "./language/answer";
import { fixesFor, writtenBefore } from "./language/fixes";
import { MigrationNotice } from "./migration";
import { offer } from "./quickFixes";

interface Checked {
  /** Files that were part of the last program that loaded (real paths). */
  files: Set<string>;
  byUri: Map<string, vscode.Diagnostic[]>;
}

/** Runs the compiler's check when a file is opened or saved, and shows what it reports. */
export class Checker implements vscode.Disposable {
  private readonly collection = vscode.languages.createDiagnosticCollection("meem");
  private readonly checked = new Map<string, Checked>();
  private readonly running = new Map<string, AbortController>();
  private readonly disposables: vscode.Disposable[] = [];
  // Many files may be open at once, and each check is a process of its own.
  private readonly limiter = new Limiter(2);

  constructor(private readonly compilers: CompilerManager, private readonly language: LanguageService, private readonly migration: MigrationNotice, private readonly log: vscode.OutputChannel) {
    this.disposables.push(
      this.collection,
      vscode.workspace.onDidOpenTextDocument((d) => void this.check(d)),
      vscode.workspace.onDidSaveTextDocument((d) => void this.saved(d)),
      vscode.workspace.onDidCloseTextDocument((d) => this.forget(d.uri.toString())),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("meem.checkOnSave") || e.affectsConfiguration("meem.path")) {
          this.checkOpen();
        }
      }),
      compilers.onDidInstall(() => this.checkOpen())
    );
    this.checkOpen();
  }

  dispose(): void {
    for (const c of this.running.values()) {
      c.abort();
    }
    for (const d of this.disposables) {
      d.dispose();
    }
  }

  private checkOpen(): void {
    const active = vscode.window.activeTextEditor?.document;
    for (const d of vscode.workspace.textDocuments) {
      void this.check(d, d === active);
    }
  }

  private async saved(doc: vscode.TextDocument): Promise<void> {
    if (doc.languageId !== "meem") {
      return;
    }
    // Open programs that import the saved file may gain or lose errors too.
    const saved = realPath(doc.fileName);
    const users = vscode.workspace.textDocuments.filter(
      (d) => d !== doc && this.checked.get(d.uri.toString())?.files.has(saved)
    );
    await Promise.all([doc, ...users].map((d) => this.check(d, d === doc)));
  }

  private forget(root: string): void {
    this.running.get(root)?.abort();
    this.running.delete(root);
    this.publish(root, undefined);
  }

  /** `first`: the user is waiting for this one, and not for the others. */
  async check(doc: vscode.TextDocument, first = true): Promise<void> {
    if (doc.languageId !== "meem" || doc.uri.scheme !== "file" || doc.isClosed) {
      return;
    }
    const root = doc.uri.toString();
    if (!vscode.workspace.getConfiguration("meem", doc.uri).get<boolean>("checkOnSave", true)) {
      this.forget(root);
      return;
    }
    this.running.get(root)?.abort();
    const controller = new AbortController();
    this.running.set(root, controller);
    try {
      const compiler = await this.compilers.resolve(true);
      if (!compiler || controller.signal.aborted) {
        return;
      }
      // The standard library is not the user's to fix, and uses names only it may use.
      await this.language.ready;
      if (this.language.project.isStandard(doc.fileName) || this.compilers.owns(doc.fileName)) {
        return;
      }
      const result = await this.limiter.run(async () =>
        controller.signal.aborted ? undefined : runCheck(compiler.path, doc.fileName, {
            library: this.language.has("check-library") && isLibrary(doc.getText()),
            signal: controller.signal,
          }),
        first
      );
      if (result && !controller.signal.aborted) {
        this.publish(root, this.convert(doc, result));
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        this.log.appendLine(`check of ${doc.fileName} failed: ${err instanceof Error ? err.message : String(err)}`);
        this.publish(root, undefined);
      }
    } finally {
      if (this.running.get(root) === controller) {
        this.running.delete(root);
      }
    }
  }

  private convert(doc: vscode.TextDocument, result: CheckResult): Checked {
    const main = realPath(doc.fileName);
    const open = new Map(
      vscode.workspace.textDocuments.filter((d) => d.uri.scheme === "file").map((d) => [realPath(d.fileName), d])
    );
    open.set(main, doc);
    const uriOf = (file: string) => open.get(realPath(file))?.uri ?? vscode.Uri.file(file);
    const lineOf = (file: string, line: number, fallback: string | null): string => {
      const d = open.get(realPath(file));
      return d && line < d.lineCount ? d.lineAt(line).text : fallback ?? "";
    };

    const byUri = new Map<string, vscode.Diagnostic[]>();
    let older = Infinity;
    for (const d of dropNoMainForLibrary(result.diagnostics, doc.getText())) {
      const file = d.path ?? main;
      const key = uriOf(file).toString();
      const list = byUri.get(key) ?? [];
      const shown = this.diagnostic(d, file, lineOf, uriOf);
      list.push(shown);
      byUri.set(key, list);
      // The project knows an open file by the path the editor has for it.
      const { project } = this.language;
      const known = open.get(realPath(file))?.fileName ?? file;
      // One that was edited during the check is not what was checked.
      const fixes = open.get(realPath(file))?.isDirty ? [] : fixesFor(project, known, d);
      offer(shown, fixes, project.decls(known)?.lexed.text ?? "");
      if (realPath(file) === main) {
        // The oldest: its guide leads to the next.
        older = Math.min(older, writtenBefore(d, fixes) ?? Infinity);
      }
    }
    if (older !== Infinity) {
      void this.migration.show(doc.fileName, older);
    }
    const previous = this.checked.get(doc.uri.toString())?.files ?? [];
    // A compiler before 0.20.3 gives no `files` when there are errors: keep what was known.
    const files = result.files.length ? result.files.map((f) => realPath(f.path)) : previous;
    return { files: new Set(files), byUri };
  }

  private diagnostic(
    d: CheckDiagnostic,
    file: string,
    lineOf: (file: string, line: number, fallback: string | null) => string,
    uriOf: (file: string) => vscode.Uri
  ): vscode.Diagnostic {
    const line = Math.max(0, d.line - 1);
    const text = lineOf(file, line, d.source_line);
    const start = utf16Offset(text, Math.max(1, d.column));
    const end = Math.max(start + 1, utf16Offset(text, Math.max(1, d.column) + Math.max(1, d.length)));
    const parts = [d.message];
    if (d.hint) {
      parts.push(`hint: ${d.hint}`);
    }
    parts.push(...(d.notes ?? []).map((n) => `note: ${n}`));
    const out = new vscode.Diagnostic(
      new vscode.Range(line, start, line, end),
      parts.join("\n"),
      d.severity === "warning" ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Error
    );
    out.source = "meem";
    out.code = d.id ?? undefined;
    out.relatedInformation = (d.related ?? [])
      .filter((r) => r.path && r.line > 0)
      .map(
        (r) =>
          new vscode.DiagnosticRelatedInformation(
            new vscode.Location(uriOf(r.path!), new vscode.Position(r.line - 1, Math.max(0, r.column - 1))),
            r.kind.replace(/_/g, " ")
          )
      );
    return out;
  }

  /** Replaces what one checked file contributed, then shows the union of all of them. */
  private publish(root: string, next: Checked | undefined): void {
    const touched = new Set([...(this.checked.get(root)?.byUri.keys() ?? []), ...(next?.byUri.keys() ?? [])]);
    if (next) {
      this.checked.set(root, next);
    } else {
      this.checked.delete(root);
    }
    for (const uri of touched) {
      const seen = new Set<string>();
      const all: vscode.Diagnostic[] = [];
      for (const c of this.checked.values()) {
        for (const d of c.byUri.get(uri) ?? []) {
          const id = `${d.code}|${d.range.start.line}:${d.range.start.character}|${d.message}`;
          if (!seen.has(id)) {
            seen.add(id);
            all.push(d);
          }
        }
      }
      this.collection.set(vscode.Uri.parse(uri), all.length ? all : undefined);
    }
  }
}
