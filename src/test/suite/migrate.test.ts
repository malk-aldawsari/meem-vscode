// "Migrate this file": the compiler's own `meem migrate`, only after the user agrees.
import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { runCheck } from "../../check";
import type { MeemApi } from "../../extension";
import { parseMigrate } from "../../migrateOutput";
import { COMPILER, activate, closeAll, hasIferr, hasTake, open, project, sleep, until, useCompiler } from "../helpers";

const LIB = `func half(text str) (i64, error?):
    n, err = parse(text, i64)
    if err != nil:
        return 0, err
    return n / 2, nil
`;

const OLD = `import lib

func main():
    n, err = lib.half("8")
    if err != nil:
        print("bad", err)
        return
    q = dynlist(n, 2)
    swap(&q, 0, 1)
    print(q)
`;

const BY_HAND = `func main():
    n, err = parse("8", i64)
    if err != nil or n < 1:
        print("bad")
    print(n)
`;

(COMPILER ? describe : describe.skip)("Migrate this file (real compiler)", function () {
  this.timeout(60000);
  let api: MeemApi;
  let shown: { text: string; detail: string; items: string[]; modal: boolean }[];
  let press: (text: string, items: string[]) => string | undefined;
  const { showInformationMessage, showWarningMessage, showErrorMessage, showQuickPick } = vscode.window;

  before(async function () {
    api = await activate();
    await useCompiler(COMPILER);
    await api.language.ready;
    if (!hasIferr(api)) {
      this.skip();
    }
    await api.migration.state.update("meem.migrationGuidesShown", [20, 21, 22, 23]);
  });
  beforeEach(() => {
    shown = [];
    press = () => undefined;
    for (const kind of ["showInformationMessage", "showWarningMessage", "showErrorMessage"] as const) {
      (vscode.window as any)[kind] = async (text: string, ...rest: (string | vscode.MessageOptions)[]) => {
        const options = rest.find((r) => typeof r === "object") as vscode.MessageOptions | undefined;
        const items = rest.filter((r): r is string => typeof r === "string");
        shown.push({ text, detail: options?.detail ?? "", items, modal: !!options?.modal });
        return press(text, items);
      };
    }
  });
  afterEach(async () => {
    Object.assign(vscode.window, { showInformationMessage, showWarningMessage, showErrorMessage, showQuickPick });
    api.migrator?.places.clear();
    for (const d of vscode.workspace.textDocuments.filter((t) => t.isDirty)) {
      await vscode.window.showTextDocument(d);
      await vscode.commands.executeCommand("workbench.action.files.revert");
    }
    await closeAll();
  });
  after(async () => {
    await api.migration.state.update("meem.migrationGuidesShown", undefined);
    await useCompiler(undefined);
  });

  const read = (dir: string) => Object.fromEntries(fs.readdirSync(dir).sort().map((f) => [f, fs.readFileSync(path.join(dir, f), "utf8")]));
  const migrate = () => vscode.commands.executeCommand("meem.migrateFile");
  const older = (doc: vscode.TextDocument) => until("the button", () => api.migrator.isMarked(doc.fileName));

  it("the button is there for a file in an older syntax, and not for another; nothing runs by itself", async () => {
    const dir = project({ "old.me": OLD, "lib.me": LIB, "new.me": 'func main():\n    n = parse("1", i64)\n    print(n)\n' });
    const before = read(dir);
    const { document } = await open(path.join(dir, "old.me"));
    await older(document);
    const fresh = (await open(path.join(dir, "new.me"))).document;
    await until("its error", () => vscode.languages.getDiagnostics(fresh.uri).length > 0);
    await sleep(300);
    assert.ok(!api.migrator.isMarked(fresh.fileName), "a mistake in the new syntax");
    assert.deepStrictEqual(read(dir), before);
    assert.deepStrictEqual(shown, []);
  });

  it("asks first with the names of the files, and changes nothing when the answer is no", async () => {
    const dir = project({ "old.me": OLD, "lib.me": LIB });
    const before = read(dir);
    await open(path.join(dir, "old.me"));
    await migrate();
    assert.strictEqual(shown.length, 1);
    const [q] = shown;
    assert.ok(q.modal);
    assert.match(q.text, /^Migrate old\.me to the syntax of Meem 0\.\d+\.\d+\?$/);
    assert.match(q.detail, /lib\.me/);
    assert.match(q.detail, /\.bak/);
    assert.deepStrictEqual(q.items, ["Migrate", "Written for Another Version…"]);
    assert.deepStrictEqual(read(dir), before);
  });

  it("rewrites the file and what it imports, keeps the originals, and takes the button away", async () => {
    const dir = project({ "old.me": OLD, "lib.me": LIB });
    const { document } = await open(path.join(dir, "old.me"));
    await older(document);
    press = (_, items) => items.find((i) => i === "Migrate");
    await migrate();
    const files = read(dir);
    assert.deepStrictEqual(Object.keys(files), ["lib.me", "lib.me.bak", "old.me", "old.me.bak"]);
    assert.strictEqual(files["old.me.bak"], OLD);
    assert.strictEqual(files["lib.me.bak"], LIB);
    assert.match(files["old.me"], /n = lib\.half\("8"\) iferr:/);
    assert.match(files["lib.me"], /^pub func half/);
    assert.strictEqual(document.getText(), files["old.me"], "the editor has the new text");
    assert.ok(!document.isDirty);
    assert.deepStrictEqual((await runCheck(COMPILER!, document.fileName)).diagnostics.map((d) => d.message), []);
    assert.match(shown[1].text, /^Migrated old\.me and 1 imported file\. The original is kept/);
    // `parse` is strict since 0.23: the tool names the line to look at.
    const look = api.migrator.places.get(vscode.Uri.file(path.join(dir, "lib.me")))!;
    assert.strictEqual(look.length, 1);
    assert.strictEqual(look[0].severity, vscode.DiagnosticSeverity.Information);
    assert.match(files["lib.me"].split("\n")[look[0].range.start.line], /parse\(/);
    await until("the button to go", () => !api.migrator.isMarked(document.fileName));
    await until("no errors", () => vscode.languages.getDiagnostics(document.uri).length === 0);
    // A second time would change its output: the tool refuses, and that is said.
    shown = [];
    await migrate();
    assert.match(shown[0].text, /^Nothing was changed: .*was migrated before/);
  });

  it("shows what is left by hand at its lines, and writes nothing", async () => {
    const dir = project({ "hand.me": BY_HAND });
    const editor = await open(path.join(dir, "hand.me"));
    const { document } = editor;
    press = (_, items) => items.find((i) => i === "Migrate");
    await migrate();
    assert.deepStrictEqual(read(dir), { "hand.me": BY_HAND });
    assert.strictEqual(shown.length, 1, "there was nothing to agree to");
    assert.match(shown[0].text, /^Nothing was changed: 1 place in hand\.me needs a decision of yours first\./);
    const places = () => api.migrator.places.get(document.uri) ?? [];
    assert.strictEqual(places().length, 1);
    assert.strictEqual(places()[0].range.start.line, 1);
    assert.match(places()[0].message, /try.*iferr/);
    await editor.edit((e) => e.insert(new vscode.Position(0, 0), "// a line above\n"));
    assert.strictEqual(places()[0].range.start.line, 2, "it moves with its line");
    await editor.edit((e) => e.replace(new vscode.Range(2, 0, 4, 100), '    n = parse("8", i64) iferr:\n        n = 0\n    if n < 1:\n        print("bad")'));
    assert.deepStrictEqual(places(), [], "it goes when the line is changed");
    // Unsaved: the tool reads the disk, so it asks to save first.
    shown = [];
    press = () => undefined;
    await migrate();
    assert.match(shown[0].text, /^hand\.me must be saved before migrating/);
    assert.ok(document.isDirty);
  });

  it("a file in this syntax: nothing to change, and the lines whose meaning is another now", async function () {
    if (!hasTake(api)) {
      this.skip();
    }
    const text = 'func main():\n    x = parse("1.5", f64) iferr:\n        return\n    print(x)\n';
    const dir = project({ "now.me": text, "bad.me": text + "    print(nope)\n" });
    await open(path.join(dir, "now.me"));
    await migrate();
    assert.deepStrictEqual(shown.map((s) => [s.text, s.items]), [["There is nothing to change in now.me. 1 line needs a look, in the Problems view.", ["Show What to Look At"]]]);
    const look = api.migrator.places.get(vscode.Uri.file(path.join(dir, "now.me")))!;
    assert.deepStrictEqual(look.map((d) => [d.range.start.line, d.severity, /nan and inf/.test(d.message)]), [[1, vscode.DiagnosticSeverity.Information, true]]);
    await open(path.join(dir, "bad.me"));
    await migrate();
    assert.match(shown[1].text, /^Nothing was changed: 1 place in bad\.me needs a decision/);
    assert.deepStrictEqual(api.migrator.places.get(vscode.Uri.file(path.join(dir, "bad.me")))!.map((d) => d.range.start.line), [4]);
    assert.deepStrictEqual(Object.keys(read(dir)), ["bad.me", "now.me"], "nothing was written");
  });

  it("another version can be chosen when the tool only guessed", async () => {
    const dir = project({ "v.me": 'func main():\n    print("a: ", 1)\n    q = dynlist(1)\n    remove(&q, 0)\n' });
    await open(path.join(dir, "v.me"));
    let asked = 0;
    press = (_, items) => (items.length > 1 && asked++ === 0 ? items[1] : items.find((i) => i === "Migrate"));
    (vscode.window as any).showQuickPick = async (items: string[]) => items.find((i) => i === "0.21");
    await migrate();
    assert.match(shown[0].detail, /If this program was written for 0\.21, choose "Written for Another Version…"/);
    assert.match(shown[1].detail, /Read as written for Meem 0\.21\./);
    assert.match(read(dir)["v.me"], /print\("a:", 1\)/);
  });
});

describe("what `meem migrate` prints", () => {
  it("is read into files, places and notes", () => {
    const a = parseMigrate(
      "written for 0.22.1 (guessed from its text; to say it yourself:  --from 0.21)\nnote: print puts a space\n\nnothing was written: 2 places need a decision of yours. Change the original there, then run the command again:\n\n" +
        '/a b/x.me:18: import "y.me": 1\n  [E0670] first\n  hint: second\n\n/a b/y.me: code\n  third\n'
    );
    assert.deepStrictEqual(a, {
      source: "0.22.1",
      notes: ["print puts a space"],
      changed: [],
      look: [],
      left: [
        { file: "/a b/x.me", line: 18, message: "[E0670] first\nhint: second" },
        { file: "/a b/y.me", line: undefined, message: "third" },
      ],
    });
    const b = parseMigrate("written for 0.21\n/a/x.me: changed; the original is /a/x.me.bak\n/a/z.me: nothing to change\n/a/y.me: would change\nlook at /a/x.me, line 3: parse is strict\n");
    assert.deepStrictEqual([b.source, b.changed, b.look], ["0.21", ["/a/x.me", "/a/y.me"], [{ file: "/a/x.me", line: 3, message: "parse is strict" }]]);
    // From 0.25 on, for a program of 0.23 or later: errors with no heading, and a file with no line.
    const c = parseMigrate(
      "written for 0.23 or 0.24: the syntax is that of this version, so there is nothing to rewrite\n\n/a/l.me:5: return a\n  [E0246] first\n  hint: second\nlook at /a/x.me, line 8: parse of a fraction\nlook at /a/x.me: import json takes json.me beside it\n"
    );
    assert.deepStrictEqual(c, {
      source: "0.23",
      notes: [],
      changed: [],
      left: [{ file: "/a/l.me", line: 5, message: "[E0246] first\nhint: second" }],
      look: [{ file: "/a/x.me", line: 8, message: "parse of a fraction" }, { file: "/a/x.me", line: undefined, message: "import json takes json.me beside it" }],
    });
  });
});
