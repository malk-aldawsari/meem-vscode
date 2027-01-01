import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import type { MeemApi } from "../extension";

/** A real compiler for the tests that need one (MEEM_TEST_COMPILER=/path/to/meem). */
export const COMPILER = process.env.MEEM_TEST_COMPILER;

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function until<T>(what: string, probe: () => T | undefined | false | Promise<T | undefined | false>, timeoutMs = 45000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await probe();
    if (v) {
      return v;
    }
    if (Date.now() > end) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await sleep(50);
  }
}

export async function activate(): Promise<MeemApi> {
  const ext = vscode.extensions.getExtension<MeemApi>("meemlang.meem");
  assert.ok(ext, "extension is present");
  return ext.activate();
}

export async function useCompiler(file: string | undefined): Promise<void> {
  await vscode.workspace.getConfiguration("meem").update("path", file, vscode.ConfigurationTarget.Global);
}

/** Writes files into a fresh folder of the open workspace and returns its real path. */
export function project(files: Record<string, string>): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(vscode.workspace.workspaceFolders?.[0].uri.fsPath ?? os.tmpdir(), "proj-")));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

export async function open(file: string): Promise<vscode.TextEditor> {
  return vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file), { preview: false });
}

/** The position of the n-th occurrence (0-based) of `needle`, moved by `delta` characters. */
export function at(doc: vscode.TextDocument, needle: string, n = 0, delta = 0): vscode.Position {
  let i = -1;
  for (let k = 0; k <= n; k++) {
    i = doc.getText().indexOf(needle, i + 1);
    assert.ok(i >= 0, `"${needle}" #${n} is in the document`);
  }
  return doc.positionAt(i + delta);
}

export async function replaceAll(editor: vscode.TextEditor, text: string): Promise<void> {
  // A WorkspaceEdit works on a document whose editor is no longer visible, too.
  const doc = editor.document;
  const edit = new vscode.WorkspaceEdit();
  edit.replace(doc.uri, new vscode.Range(new vscode.Position(0, 0), doc.lineAt(doc.lineCount - 1).range.end), text);
  assert.ok(await vscode.workspace.applyEdit(edit));
}

export async function closeAll(): Promise<void> {
  await vscode.commands.executeCommand("workbench.action.files.revert");
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
}

/** Whether the compiler in use has the syntax of 0.23: `pub`, `try` and `iferr:`. */
export const hasIferr = (api: MeemApi) => api.language.project.info.keywords.some((k) => k.word === "iferr");

/** Whether the compiler in use has what came with 0.24: `loop k, v in m`, `q[a:b]`, and an array with no value. */
export const hasParts = (api: MeemApi) => api.language.project.info.features.includes("list-part");

/** Whether the compiler in use has what came with 0.25: `take`, `loop i, x in q` and `collections.Slots`. */
export const hasTake = (api: MeemApi) => api.language.project.info.features.includes("take-parameter");

/** A program in the syntax of 0.23, as a compiler before it takes it. `//OLD: ` starts a line that only such a one needs. */
export function dialect(api: MeemApi, source: string): string {
  return hasIferr(api)
    ? source.replace(/^ *\/\/OLD: .*\n/gm, "")
    : source
        .replace(/\/\/OLD: /g, "")
        .replace(/^pub /gm, "")
        .replace(/^( *)(\w+) = (.*) iferr:$/gm, "$1$2, err = $3\n$1if err != nil:")
        .replace(/^( *)(\S.*) iferr:$/gm, "$1err = $2\n$1if err != nil:");
}
