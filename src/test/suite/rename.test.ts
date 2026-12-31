import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { COMPILER, activate, at, closeAll, dialect, open, project, useCompiler } from "../helpers";
import { runCheck } from "../../check";

const LIB = `pub struct Point:
    x i64
    y i64

pub errors:
    TooFar

pub func twice(x i64) i64:
    return x * 2

pub func far(p Point) error?:
    if p.x > 100:
        return error.TooFar
    //OLD: return nil
`;

const MAIN = `import lib as l
import math

enum Shape:
    circle(radius f64)
    empty

func area(s Shape) f64:
    match s:
        case Shape.circle(radius):
            return radius * radius
        case Shape.empty:
            return 0.0
    return 0.0

func main():
    x = 1
    here l.Point = l.Point(x = x, y = l.twice(x))
    l.far(here) iferr:
        print("x is too far")
    print(here.x, x, area(Shape.circle(2.0)), math.sqrt(4.0), l.twice(2))
`;

const OTHER = `func twice(x i64) i64:
    return x + x

func main():
    print(twice(1))
`;

const DEEP = `import "../lib" as k

func main():
    print(k.twice(3))
`;

(COMPILER ? describe : describe.skip)("definition (F12) and rename (F2)", function () {
  this.timeout(60000);
  let dir: string;
  let main: vscode.TextDocument;

  before(async () => {
    const api = await activate();
    await useCompiler(COMPILER);
    await api.language.ready;
  });
  beforeEach(async () => {
    dir = project({ "main.me": dialect(await activate(), MAIN), "lib.me": dialect(await activate(), LIB), "other.me": OTHER, "tools/deep.me": DEEP });
    main = (await open(path.join(dir, "main.me"))).document;
  });
  afterEach(async () => {
    for (const d of vscode.workspace.textDocuments.filter((t) => t.isDirty)) {
      await vscode.window.showTextDocument(d);
      await vscode.commands.executeCommand("workbench.action.files.revert");
    }
    await closeAll();
  });
  after(() => useCompiler(undefined));

  const define = async (needle: string, n = 0, delta = 1) => {
    const [l] = await vscode.commands.executeCommand<vscode.Location[]>("vscode.executeDefinitionProvider", main.uri, at(main, needle, n, delta));
    if (!l) {
      return undefined;
    }
    const doc = await vscode.workspace.openTextDocument(l.uri);
    return `${path.basename(l.uri.fsPath)}:${l.range.start.line + 1}:${doc.getText(l.range)}`;
  };

  /** Renames and returns the new text of each changed file; the compiler must accept the result. */
  const rename = async (needle: string, to: string, n = 0, delta = 0) => {
    const edit = await vscode.commands.executeCommand<vscode.WorkspaceEdit>(
      "vscode.executeDocumentRenameProvider",
      main.uri,
      at(main, needle, n, delta),
      to
    );
    assert.ok(await vscode.workspace.applyEdit(edit));
    const out: Record<string, string> = {};
    for (const [uri] of edit.entries()) {
      const doc = await vscode.workspace.openTextDocument(uri);
      await doc.save();
      out[path.basename(uri.fsPath)] = doc.getText();
    }
    const check = await runCheck(COMPILER!, main.fileName);
    assert.deepStrictEqual(check.diagnostics.map((d) => d.message), [], "the compiler accepts the program");
    return out;
  };

  const refused = async (needle: string, to: string, why: RegExp, n = 0, delta = 0) => {
    await assert.rejects(rename(needle, to, n, delta), (e: Error) => why.test(e.message) || assert.fail(e.message));
    assert.strictEqual(fs.readFileSync(main.fileName, "utf8"), dialect(await activate(), MAIN));
    assert.strictEqual(main.getText(), dialect(await activate(), MAIN));
  };

  it("goes to variables, functions, fields, members and parameters", async () => {
    assert.strictEqual(await define("x, area", 0, 0), "main.me:17:x");
    assert.strictEqual(await define("area(Shape.circle(2"), "main.me:8:area");
    assert.strictEqual(await define("twice(x)"), "lib.me:8:twice");
    assert.strictEqual(await define("here.x", 0, 5), "lib.me:2:x");
    assert.strictEqual(await define("Point ="), "lib.me:1:Point");
    assert.strictEqual(await define("circle(radius)"), "main.me:5:circle");
    assert.strictEqual(await define("radius * radius"), "main.me:10:radius");
  });

  it("goes to imported files and into the standard library", async () => {
    assert.strictEqual(await define("import lib", 0, 8), "lib.me:1:");
    assert.match((await define("sqrt("))!, /^math\.me:\d+:sqrt$/);
  });

  it("the F12 command moves the cursor there", async () => {
    const editor = await open(main.fileName);
    const from = at(main, "l.far(", 0, 3);
    editor.selection = new vscode.Selection(from, from);
    await vscode.commands.executeCommand("editor.action.revealDefinition");
    const active = vscode.window.activeTextEditor!;
    assert.strictEqual(path.basename(active.document.fileName), "lib.me");
    assert.strictEqual(active.document.lineAt(active.selection.active.line).text, dialect(await activate(), "pub func far(p Point) error?:"));
  });

  it("renames a variable, and not the field, the text or the other function's name", async () => {
    const out = await rename("x = 1", "count");
    assert.deepStrictEqual(Object.keys(out), ["main.me"]);
    assert.ok(out["main.me"].includes("l.Point(x = count, y = l.twice(count))"));
    assert.ok(out["main.me"].includes('"x is too far"'));
    assert.ok(out["main.me"].includes("print(here.x, count,"));
  });

  it("renames a function in every file that uses it, and not a namesake elsewhere", async () => {
    const out = await rename("twice(x)", "double");
    assert.deepStrictEqual(Object.keys(out).sort(), ["deep.me", "lib.me", "main.me"]);
    assert.ok(out["deep.me"].includes("print(k.double(3))"));
    assert.ok(out["lib.me"].includes("func double(x i64)"));
    assert.ok(out["main.me"].includes("y = l.double(x)") && out["main.me"].includes("l.double(2)"));
    assert.strictEqual(fs.readFileSync(path.join(dir, "other.me"), "utf8"), OTHER);
  });

  it("renames fields, structs, enum members, errors, case names and import aliases", async () => {
    let out = await rename("here.x", "column", 0, 5);
    assert.ok(out["main.me"].includes("l.Point(column = x, y") && out["main.me"].includes("here.column, x"));
    assert.ok(out["lib.me"].includes("    column i64") && out["lib.me"].includes("p.column > 100") && out["lib.me"].includes("return x * 2"));
    out = await rename("Point =", "Place");
    assert.ok(out["main.me"].includes("here l.Place = l.Place(") && out["lib.me"].includes("far(p Place)"));
    out = await rename("circle(radius)", "disc");
    assert.ok(out["main.me"].includes("case Shape.disc(radius)") && out["main.me"].includes("    disc(radius f64)"));
    out = await rename("radius * radius", "r");
    assert.ok(out["main.me"].includes("disc(r):\n            return r * r"));
    out = await rename("lib as l", "shapes", 0, 7);
    assert.ok(out["main.me"].includes("import lib as shapes") && out["main.me"].includes("shapes.far(here)"));
  });

  it("refuses what is not the project's, and bad names, and says why", async () => {
    await refused("sqrt(", "root", /standard library/);
    await refused("print(here", "show", /built into the language/);
    await refused("x = 1", "loop", /reserved word/);
    await refused("x = 1", "2x", /not a name/);
    await refused("x = 1", "عدد", /not a name/);
    await refused("math\n", "maths", /named after its file/);
  });

  it("refuses a name that is taken", async () => {
    await refused("x = 1", "here", /already used/);
    await refused("x = 1", "area", /already/);
    await refused("here.x", "y", /already has 'y'/, 0, 5);
    await refused("twice(x)", "far", /already used/);
  });

  it("refuses when a use cannot be understood", async () => {
    const lib = path.join(dir, "lib.me");
    fs.writeFileSync(path.join(dir, "third.me"), "import lib\n\nfunc main():\n    q = unknown_thing()\n    print(q.x)\n");
    await open(path.join(dir, "third.me"));
    await vscode.window.showTextDocument(main);
    assert.ok(fs.existsSync(lib));
    await refused("here.x", "column", /third\.me:5 could not be understood/, 0, 5);
  });

  it("the compiler has the last word: a rename that breaks the program is refused", async () => {
    // `len` is not used in this file, but a function may not take its name.
    const file = path.join(dir, "last.me");
    const text = "func pick(n i64) i64:\n    return n\n\nfunc main():\n    value = pick(2)\n    print(value)\n";
    fs.writeFileSync(file, text);
    const doc = (await open(file)).document;
    await assert.rejects(
      Promise.resolve(
        vscode.commands.executeCommand("vscode.executeDocumentRenameProvider", doc.uri, at(doc, "pick(n"), "len")
      ),
      /would break the program .*len/
    );
    assert.strictEqual(doc.getText(), text);
  });
});
