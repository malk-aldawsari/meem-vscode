// What the extension asks a compiler of tools contract 4 (0.20.3 on) for, and
// what it does by itself where such a compiler has no answer.
import * as assert from "assert";
import * as path from "path";
import * as vscode from "vscode";
import type { MeemApi } from "../../extension";
import { COMPILER, activate, at, closeAll, dialect, hasTake, open, project, replaceAll, until, useCompiler } from "../helpers";

const SHAPES = `pub enum Shape:
    circle(radius f64)
    empty
`;

const MAIN = `import shapes as s

/// Adds them up.
func total(q list) i64:
    m = 0
    loop z in q:
        m = m + z
    return m

func size(shape s.Shape) f64:
    match shape:
        case s.Shape.circle(r):
            return r
        case s.Shape.empty:
            return 0.0

func main():
    numbers = [3, 1]
    copy = copy(numbers)
    copy[0] = 5
    print(total(numbers), copy, size(s.Shape.circle(2.0)))
    print(contains({"a": 1}, "a"), sub("text", 1, 2), numbers.find(3))
`;

(COMPILER ? describe : describe.skip)("tools contract 4", function () {
  this.timeout(60000);
  let api: MeemApi;
  let editor: vscode.TextEditor;
  let dir: string;

  before(async function () {
    api = await activate();
    await useCompiler(COMPILER);
    await api.language.ready;
    if (!api.language.has("symbols")) {
      this.skip(); // an older compiler: the other suites cover it
    }
  });
  beforeEach(async () => {
    dir = project({ "main.me": MAIN, "shapes.me": dialect(api, SHAPES) });
    editor = await open(path.join(dir, "main.me"));
  });
  afterEach(async () => {
    for (const d of vscode.workspace.textDocuments.filter((t) => t.isDirty)) {
      await vscode.window.showTextDocument(d);
      await vscode.commands.executeCommand("workbench.action.files.revert");
    }
    await closeAll();
  });
  after(() => useCompiler(undefined));

  const hovers = async (needle: string, n = 0, delta = 0) => {
    const { document } = editor;
    const all = await vscode.commands.executeCommand<vscode.Hover[]>("vscode.executeHoverProvider", document.uri, at(document, needle, n, delta));
    return all.flatMap((h) => h.contents.map((c) => (c as vscode.MarkdownString).value)).join("\n");
  };
  const rename = async (needle: string, to: string) => {
    const { document } = editor;
    const edit = await vscode.commands.executeCommand<vscode.WorkspaceEdit>(
      "vscode.executeDocumentRenameProvider",
      document.uri,
      at(document, needle),
      to
    );
    assert.ok(await vscode.workspace.applyEdit(edit));
    return document.getText();
  };
  const signature = async (needle: string, delta: number) => {
    const { document } = editor;
    const help = await vscode.commands.executeCommand<vscode.SignatureHelp>(
      "vscode.executeSignatureHelpProvider",
      document.uri,
      at(document, needle, 0, delta)
    );
    const s = help.signatures[help.activeSignature];
    const [from, to] = s.parameters[help.activeParameter].label as [number, number];
    return `${s.label.slice(0, from)}«${s.label.slice(from, to)}»${s.label.slice(to)}`;
  };

  it("hover shows a type that only the compiler can tell", async () => {
    // `z` comes from a list whose item type is known only from the calls.
    assert.match(await hovers("z in q"), /\bz i64\b/);
    assert.match(await hovers("total(numbers"), /func total\(q list\) i64/);
    assert.match(await hovers("total(numbers"), /Adds them up/);
  });

  it("knows unsaved edits, in this file and in an imported one", async () => {
    await replaceAll(editor, MAIN.replace("numbers = [3, 1]", "numbers = [3, 1]\n    fresh = 1.5\n    print(fresh)"));
    assert.match(await hovers("fresh"), /\bfresh f64\b/);
    const lib = await open(path.join(dir, "shapes.me"));
    await replaceAll(lib, dialect(api, SHAPES).replace("circle(radius f64)", "circle(radius f64)\n    square(side f64)"));
    editor = await open(path.join(dir, "main.me"));
    await replaceAll(editor, MAIN.replace("circle(2.0)", "square(2.0)").replace("case s.Shape.empty", "case s.Shape.square(r)"));
    const answer = await api.language.symbols(editor.document.fileName);
    assert.ok(answer?.result.symbols.some((s) => s.name === "square" && s.kind === "enum_member"), "the compiler saw the unsaved member");
    assert.match(await hovers("square(2"), /Shape\.square\(side f64\)/);
  });

  it("falls back to its own reading in a function with a syntax error", async () => {
    await replaceAll(editor, MAIN.replace("copy[0] = 5", "copy[0] = = 5"));
    const answer = await api.language.symbols(editor.document.fileName);
    assert.strictEqual(answer?.result.ok, false);
    // Since 0.25 only the line with the error is left out of its answer, and before that all of main was.
    assert.strictEqual(answer.result.symbols.some((s) => s.name === "numbers"), hasTake(api));
    assert.match(await hovers("numbers = "), /\bnumbers list\[i64\]/);
    const [l] = await vscode.commands.executeCommand<vscode.Location[]>(
      "vscode.executeDefinitionProvider",
      editor.document.uri,
      at(editor.document, "total(numbers")
    );
    assert.strictEqual(l.range.start.line, 3);
  });

  it("follows and renames an imported enum's member in `case`", async () => {
    const text = await rename("circle(r)", "disc");
    assert.ok(text.includes("case s.Shape.disc(r):") && text.includes("size(s.Shape.disc(2.0))"));
    const shapes = await vscode.workspace.openTextDocument(path.join(dir, "shapes.me"));
    assert.ok(shapes.getText().includes("    disc(radius f64)"));
  });

  it("renames a variable named after a built-in, and not the call of the built-in", async () => {
    const text = await rename("copy = ", "twin");
    assert.ok(text.includes("twin = copy(numbers)\n    twin[0] = 5"), text);
    assert.ok(text.includes("print(total(numbers), twin, "));
  });

  it("shows the form of a built-in that fits its arguments", async () => {
    assert.strictEqual(await signature('contains({"a": 1}, "a"', 20), "contains(table map[K, V], «key K») bool");
    assert.strictEqual(await signature('sub("text", 1, 2', 15), "sub(text str, start i64[, «end i64»]) str");
    assert.strictEqual(await signature("numbers.find(3", 13), "find(items list[T], «value T») i64?");
  });

  it("describes standard errors in the compiler's words", async () => {
    await replaceAll(editor, "func main():\n    print(error.NotFound)\n");
    assert.match(await hovers("NotFound"), /error\.NotFound[^]*there is nothing by this name/);
  });

  it("finds the errors of a library's functions, though nothing calls them", async () => {
    const lib = project({ "lib.me": "func f(items list[i64]) str:\n    n = len(items)\n    return n\n" });
    const { document } = await open(path.join(lib, "lib.me"));
    const found = await until("the error", () => {
      const d = vscode.languages.getDiagnostics(document.uri);
      return d.length ? d : undefined;
    });
    assert.deepStrictEqual(found.map((d) => d.range.start.line), [2], found.map((d) => d.message).join("\n"));
    assert.ok(!/never called/.test(found[0].message), "checked as if another file called it");
  });
});
