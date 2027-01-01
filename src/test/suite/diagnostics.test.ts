import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { COMPILER, activate, closeAll, dialect, hasTake, open, project, replaceAll, sleep, until, useCompiler } from "../helpers";

const errorsOf = (uri: vscode.Uri) => vscode.languages.getDiagnostics(uri).filter((d) => d.source === "meem");

(COMPILER ? describe : describe.skip)("diagnostics (real compiler)", function () {
  this.timeout(60000);
  before(async () => {
    const api = await activate();
    await useCompiler(COMPILER);
    await api.language.ready;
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
      "lib.me": dialect(await activate(), "pub func twice(x i64) i64:\n    return x * 2\n"),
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

  it("the errors of 0.25 are at their lines, one in an imported module is there and only once", async function () {
    if (!hasTake(await activate())) {
      this.skip();
    }
    const shown = async (files: Record<string, string>, n: number, ...others: string[]) => {
      const dir = project(files);
      for (const o of others) {
        await open(path.join(dir, o));
      }
      const { document } = await open(path.join(dir, "main.me"));
      const all = () => Object.keys(files).flatMap((f) => errorsOf(vscode.Uri.file(path.join(dir, f))).map((d) => ({ f, d, at: `${f}:${d.range.start.line + 1} ${d.code}` })));
      await until(`${n} errors: ${JSON.stringify(files)}`, () => all().length >= n && all().every((e) => !/never called/.test(e.d.message)));
      await sleep(others.length ? 1500 : 200);
      return { document, all: all() };
    };
    for (const [source, want, word] of [
      ["func main():\n    if true:\n    print(1)\n", "main.me:3 E0036", undefined],
      ["func see(a take dynlist[i64]):\n    print(a)\n\nfunc main():\n    u = dynlist(1)\n    see(u)\n    print(u)\n", "main.me:7 E0627", "u"],
      ["func see(a take dynlist[i64]):\n    print(a)\n\nfunc main():\n    u = dynlist(1)\n    see(&u)\n", "main.me:6 E0707", "&"],
      ["func see(a take i64):\n    print(a)\n\nfunc main():\n    f = see\n    f(1)\n", "main.me:5 E0706", "see"],
      ["func see(a &take i64):\n    print(a)\n\nfunc main():\n    print(1)\n", "main.me:1 E0704", "&"],
      ["func main():\n    loop i, c in \"abc\":\n        print(i, c)\n", "main.me:2 E0708", "c"],
      ["struct Node:\n    name str\n    parent Node? = nil\n\nfunc main():\n    print(Node(\"a\").name)\n", "main.me:3 E0702", "parent"],
      ["struct A:\n    b B?\n\nstruct B:\n    a A?\n\nfunc main():\n    print(1)\n", "main.me:2 E0701", "b"],
    ] as const) {
      const { document, all } = await shown({ "main.me": source }, 1);
      assert.deepStrictEqual(all.map((e) => e.at), [want], all.map((e) => e.d.message).join("\n"));
      if (word) {
        assert.strictEqual(document.getText(all[0].d.range), word, want);
      }
    }
    const lib = "pub func same[T](a T) str:\n    return a\n\npub func plain(a i64) str:\n    return a\n";
    const main = "import lib\n\nfunc main():\n    print(lib.same(1))\n    print(lib.plain(1))\n";
    // With the module open, too, it is checked by itself and as a part of the program.
    for (const others of [[], ["lib.me"]]) {
      const { all } = await shown({ "main.me": main, "lib.me": lib }, 2, ...others);
      assert.deepStrictEqual(all.map((e) => e.at).sort(), ["lib.me:2 E0246", "lib.me:5 E0246"], all.map((e) => e.d.message).join("\n"));
      const generic = all.find((e) => e.d.range.start.line === 1)!.d;
      assert.match(generic.message, /note: called from main\.me, line 4/);
      assert.deepStrictEqual(generic.relatedInformation?.map((r) => [path.basename(r.location.uri.fsPath), r.location.range.start.line, r.message]), [["main.me", 3, "call site"]]);
    }
  });

  it("does not ask a library for func main(), and does ask an empty program", async () => {
    const dir = project({ "lib.me": "func f() i64:\n    return nope\n", "empty.me": "// nothing yet\n" });
    const lib = (await open(path.join(dir, "lib.me"))).document;
    await until("the library's own error", () => errorsOf(lib.uri).length > 0);
    assert.ok(!errorsOf(lib.uri).some((d) => d.code === "E0583"), "no E0583 in a library");
    const empty = (await open(path.join(dir, "empty.me"))).document;
    await until("E0583", () => errorsOf(empty.uri).some((d) => d.code === "E0583"));
  });

  it("checks many open files a few at a time", async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 25; i++) {
      files[`many${i}.me`] = `func main():\n    print(nope${i})\n`;
    }
    const dir = project(files);
    let most = 0;
    const running = () =>
      fs.readdirSync("/proc").filter((p) => {
        try {
          return /^\d+$/.test(p) && fs.readFileSync(`/proc/${p}/cmdline`, "utf8").startsWith(`${COMPILER}\0--check`);
        } catch {
          return false;
        }
      }).length;
    const docs = await Promise.all(Object.keys(files).map((f) => vscode.workspace.openTextDocument(path.join(dir, f))));
    await until("every file to be checked", () => {
      most = Math.max(most, running());
      return docs.every((d) => errorsOf(d.uri).length > 0);
    }, 50000);
    // The released compiler is a bundle: each check is a launcher and the compiler itself.
    assert.ok(most > 0 && most <= 4, `${most} compiler processes at once`);
  });

  it("a file that was just opened does not wait for the others", async () => {
    const files: Record<string, string> = { "now.me": "func main():\n    print(nope)\n" };
    for (let i = 0; i < 25; i++) {
      files[`other${i}.me`] = `func main():\n    print(nope${i})\n`;
    }
    const dir = project(files);
    const config = vscode.workspace.getConfiguration("meem");
    await config.update("checkOnSave", false, vscode.ConfigurationTarget.Global);
    const others = await Promise.all(
      Object.keys(files).filter((f) => f !== "now.me").map((f) => vscode.workspace.openTextDocument(path.join(dir, f)))
    );
    await config.update("checkOnSave", undefined, vscode.ConfigurationTarget.Global); // all of them are checked again
    const { document } = await open(path.join(dir, "now.me"));
    await until("its error", () => errorsOf(document.uri).length > 0, 50000);
    const done = others.filter((d) => errorsOf(d.uri).length > 0).length;
    assert.ok(done < 20, `${done} of the 25 others came first`);
    await until("the others", () => others.every((d) => errorsOf(d.uri).length > 0), 50000);
  });

  it("does not check the standard library when it is opened", async () => {
    const compiler = fs.realpathSync(COMPILER!);
    const file = path.join(path.dirname(compiler), "_internal", "my_compiler", "stdlib", "fs.me");
    const { document } = await open(file);
    const other = (await open(path.join(project({ "z.me": "func main():\n    print(nope)\n" }), "z.me"))).document;
    await until("a later file to be checked", () => errorsOf(other.uri).length > 0);
    assert.deepStrictEqual(errorsOf(document.uri), []);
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
