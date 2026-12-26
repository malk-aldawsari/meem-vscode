import * as assert from "assert";
import * as path from "path";
import * as vscode from "vscode";
import { COMPILER, activate, closeAll, open, project, replaceAll, until, useCompiler } from "../helpers";

const errorsOf = (uri: vscode.Uri) => vscode.languages.getDiagnostics(uri).filter((d) => d.source === "meem");

(COMPILER ? describe : describe.skip)("diagnostics (real compiler)", function () {
  this.timeout(60000);
  before(async () => {
    await activate();
    await useCompiler(COMPILER);
  });
  after(async () => {
    await closeAll();
    await useCompiler(undefined);
  });

  it("underlines an error at its place, with its message and number", async () => {
    const dir = project({ "a.me": 'func main():\n    print("ب🌍", nope)\n' });
    const { document } = await open(path.join(dir, "a.me"));
    const [d] = await until("the error", () => errorsOf(document.uri).length > 0 && errorsOf(document.uri));
    assert.strictEqual(document.getText(d.range), "nope", "columns after an Arabic letter and an emoji");
    assert.strictEqual(d.code, "E0138");
    assert.strictEqual(d.severity, vscode.DiagnosticSeverity.Error);
    assert.match(d.message, /'nope' is not defined/);
  });

  it("is updated on save: a new error appears, and goes when it is fixed", async () => {
    const good = "func main():\n    print(1)\n";
    const dir = project({ "b.me": good });
    const editor = await open(path.join(dir, "b.me"));
    await replaceAll(editor, "func main()\n    print(1)\n");
    await editor.document.save();
    const [d] = await until("the error", () => errorsOf(editor.document.uri).length > 0 && errorsOf(editor.document.uri));
    assert.strictEqual(d.range.start.line, 0);
    assert.match(String(d.code), /^E\d{4}$/);
    await replaceAll(editor, good);
    await editor.document.save();
    await until("the error to go", () => errorsOf(editor.document.uri).length === 0);
  });

  it("shows an error of an imported file in that file, and rechecks the program when it is saved", async () => {
    const dir = project({
      "main.me": "import lib\n\nfunc main():\n    print(lib.twice(2))\n",
      "lib.me": "func twice(x i64) i64:\n    return x * 2\n",
    });
    const main = await open(path.join(dir, "main.me"));
    const lib = await open(path.join(dir, "lib.me"));
    // The program must have been checked once, so its files are known.
    await replaceAll(main, "import lib\n\nfunc main():\n    print(lib.twice(2), oops)\n");
    await main.document.save();
    await until("the first check", () => errorsOf(main.document.uri).length > 0);
    await replaceAll(main, "import lib\n\nfunc main():\n    print(lib.twice(2))\n");
    await main.document.save();
    await until("no errors", () => errorsOf(main.document.uri).length === 0);

    await replaceAll(lib, "func thrice(x i64) i64:\n    return x * missing\n");
    await lib.document.save();
    await until("the error in the library", () => errorsOf(lib.document.uri).some((d) => /missing/.test(d.message)));
    await until("the error in the program", () => errorsOf(main.document.uri).some((d) => /twice/.test(d.message)));
  });

  it("does not ask a library for func main(), and does ask an empty program", async () => {
    const dir = project({ "lib.me": "func f() i64:\n    return nope\n", "empty.me": "// nothing yet\n" });
    const lib = (await open(path.join(dir, "lib.me"))).document;
    await until("the library's own error", () => errorsOf(lib.uri).length > 0);
    assert.ok(!errorsOf(lib.uri).some((d) => d.code === "E0583"), "no E0583 in a library");
    const empty = (await open(path.join(dir, "empty.me"))).document;
    await until("E0583", () => errorsOf(empty.uri).some((d) => d.code === "E0583"));
  });

  it("meem.checkOnSave = false turns it off and clears what is shown", async () => {
    const dir = project({ "c.me": "func main():\n    print(nope)\n" });
    const { document } = await open(path.join(dir, "c.me"));
    await until("the error", () => errorsOf(document.uri).length > 0);
    const config = vscode.workspace.getConfiguration("meem");
    await config.update("checkOnSave", false, vscode.ConfigurationTarget.Global);
    try {
      await until("the error to go", () => errorsOf(document.uri).length === 0);
    } finally {
      await config.update("checkOnSave", undefined, vscode.ConfigurationTarget.Global);
    }
  });
});
