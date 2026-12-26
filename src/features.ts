import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import { complete, definition, hover, Item, ItemKind, signatureHelp } from "./language/query";
import { rename, renameTarget } from "./language/rename";
import { CompilerManager } from "./compiler";
import { Change, newProblem } from "./renameCheck";
import { LanguageService } from "./service";

const SELECTOR: vscode.DocumentSelector = { language: "meem", scheme: "file" };

const KINDS: Record<ItemKind, vscode.CompletionItemKind> = {
  function: vscode.CompletionItemKind.Function,
  builtin: vscode.CompletionItemKind.Function,
  struct: vscode.CompletionItemKind.Struct,
  enum: vscode.CompletionItemKind.Enum,
  member: vscode.CompletionItemKind.EnumMember,
  constant: vscode.CompletionItemKind.Constant,
  error: vscode.CompletionItemKind.EnumMember,
  field: vscode.CompletionItemKind.Field,
  payload: vscode.CompletionItemKind.Field,
  parameter: vscode.CompletionItemKind.Variable,
  variable: vscode.CompletionItemKind.Variable,
  typeParameter: vscode.CompletionItemKind.TypeParameter,
  module: vscode.CompletionItemKind.Module,
  keyword: vscode.CompletionItemKind.Keyword,
  type: vscode.CompletionItemKind.Class,
};

function completionItem(i: Item, bracketFollows: boolean): vscode.CompletionItem {
  const out = new vscode.CompletionItem(i.label, KINDS[i.kind]);
  out.detail = i.detail;
  out.documentation = i.doc ? new vscode.MarkdownString(i.doc) : undefined;
  out.sortText = `${i.rank}${i.label}`;
  if (i.call && !bracketFollows) {
    out.insertText = new vscode.SnippetString(`${i.label}($0)`);
    out.command = { command: "editor.action.triggerParameterHints", title: "Show parameters" };
  }
  return out;
}

/** An editor that waits long feels broken: after a while the extension's own reading does. */
function promptly<T>(answer: Promise<T | undefined>): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), 3000);
    void answer.then((a) => {
      clearTimeout(timer);
      resolve(a);
    });
  });
}

async function renameEdits(
  service: LanguageService,
  compilers: CompilerManager,
  doc: vscode.TextDocument,
  offset: number,
  newName: string
): Promise<vscode.WorkspaceEdit> {
  const { version } = doc;
  const files = new Set((await vscode.workspace.findFiles("**/*.me", "**/node_modules/**")).map((u) => u.fsPath));
  // A file opened without its folder: look beside it, and at what else is open.
  for (const d of vscode.workspace.textDocuments) {
    if (d.languageId === "meem" && d.uri.scheme === "file") {
      files.add(d.fileName);
    }
  }
  const folder = path.dirname(doc.fileName);
  for (const f of await fs.promises.readdir(folder)) {
    if (f.endsWith(".me")) {
      files.add(path.join(folder, f));
    }
  }
  const { project } = service;
  const result = await rename(project, [...files], doc.fileName, offset, newName, (f) => service.symbols(f));
  if ("error" in result) {
    throw new Error(result.error);
  }
  const edit = new vscode.WorkspaceEdit();
  const changes = new Map<string, Change>();
  // From the end of each file backwards, so earlier offsets stay right.
  for (const p of [...result.places].sort((a, b) => b.start - a.start)) {
    const { lexed } = project.decls(p.file)!;
    const c = changes.get(p.file) ?? { file: p.file, before: lexed.text, after: lexed.text };
    c.after = c.after.slice(0, p.start) + newName + c.after.slice(p.end);
    changes.set(p.file, c);
    const open = await vscode.workspace.openTextDocument(p.file);
    edit.replace(open.uri, new vscode.Range(open.positionAt(p.start), open.positionAt(p.end)), newName);
  }
  const compiler = changes.size ? await compilers.resolve(true) : undefined;
  if (compiler) {
    const unsaved = vscode.workspace.textDocuments
      .filter((d) => d.languageId === "meem" && d.isDirty && d.uri.scheme === "file")
      .map((d) => ({ file: d.fileName, text: d.getText() }));
    const programs = result.related
      .filter((f) => !changes.has(f))
      .flatMap((file): Change[] => {
        const text = project.decls(file)?.lexed.text;
        return text === undefined ? [] : [{ file, before: text, after: text }];
      });
    const problem = await newProblem(compiler.path, [...changes.values()], programs, unsaved, service.has("check-library"));
    if (problem) {
      throw new Error(`Renaming to '${newName}' would break the program (${problem}). Nothing was renamed.`);
    }
  }
  if (doc.version !== version) {
    throw new Error("The file changed while the rename was being checked. Try again.");
  }
  return edit;
}

export function registerFeatures(service: LanguageService, compilers: CompilerManager): vscode.Disposable[] {
  return [
    vscode.languages.registerCompletionItemProvider(
      SELECTOR,
      {
        provideCompletionItems(doc, position) {
          const offset = doc.offsetAt(position);
          const bracketFollows = /^\w*\s*\(/.test(doc.lineAt(position.line).text.slice(position.character));
          return complete(service.project, doc.fileName, offset).map((i) => completionItem(i, bracketFollows));
        },
      },
      "."
    ),
    vscode.languages.registerSignatureHelpProvider(
      SELECTOR,
      {
        provideSignatureHelp(doc, position) {
          const found = signatureHelp(service.project, doc.fileName, doc.offsetAt(position));
          if (!found) {
            return undefined;
          }
          const help = new vscode.SignatureHelp();
          help.signatures = found.signatures.map((s) => {
            const info = new vscode.SignatureInformation(s.label, s.doc ? new vscode.MarkdownString(s.doc) : undefined);
            info.parameters = s.params.map((p) => new vscode.ParameterInformation(p));
            return info;
          });
          help.activeSignature = found.active;
          help.activeParameter = found.activeParam;
          return help;
        },
      },
      { triggerCharacters: ["(", ","], retriggerCharacters: [")", "="] }
    ),
    vscode.languages.registerDefinitionProvider(SELECTOR, {
      async provideDefinition(doc, position) {
        const answer = await promptly(service.symbols(doc.fileName));
        const found = definition(service.project, doc.fileName, doc.offsetAt(position), answer);
        if (!found) {
          return undefined;
        }
        const target = await vscode.workspace.openTextDocument(found.file);
        return new vscode.Location(target.uri, new vscode.Range(target.positionAt(found.start), target.positionAt(found.end)));
      },
    }),
    vscode.languages.registerRenameProvider(SELECTOR, {
      async prepareRename(doc, position) {
        const answer = await promptly(service.symbols(doc.fileName));
        const found = renameTarget(service.project, doc.fileName, doc.offsetAt(position), answer);
        if ("error" in found) {
          throw new Error(found.error);
        }
        return new vscode.Range(doc.positionAt(found.start), doc.positionAt(found.end));
      },
      provideRenameEdits: (doc, position, newName) => renameEdits(service, compilers, doc, doc.offsetAt(position), newName),
    }),
    vscode.languages.registerHoverProvider(SELECTOR, {
      async provideHover(doc, position) {
        const answer = await promptly(service.symbols(doc.fileName));
        const found = hover(service.project, doc.fileName, doc.offsetAt(position), answer);
        if (!found) {
          return undefined;
        }
        const text = new vscode.MarkdownString().appendCodeblock(found.code, "meem");
        if (found.doc) {
          text.appendMarkdown(`\n${found.doc}`);
        }
        return new vscode.Hover(text, new vscode.Range(doc.positionAt(found.start), doc.positionAt(found.end)));
      },
    }),
  ];
}
