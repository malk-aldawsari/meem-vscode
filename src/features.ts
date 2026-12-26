import * as vscode from "vscode";
import { complete, hover, Item, ItemKind, signatureHelp } from "./language/query";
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

export function registerFeatures(service: LanguageService): vscode.Disposable[] {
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
    vscode.languages.registerHoverProvider(SELECTOR, {
      provideHover(doc, position) {
        const found = hover(service.project, doc.fileName, doc.offsetAt(position));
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
