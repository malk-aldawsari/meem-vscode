import * as assert from "assert";
import * as path from "path";
import * as vscode from "vscode";
import { alwaysQualified } from "../../language/info";
import { COMPILER, activate, at, closeAll, dialect, hasIferr, hasParts, hasTake, open, project, useCompiler } from "../helpers";

const SHAPES = `/// A point on the plane.
pub struct Point:
    x i64
    /// Grows downwards.
    y i64

pub struct Box[T]:
    item T

pub enum Shape:
    circle(radius f64)
    empty

pub errors:
    TooFar

pub const LIMIT i64 = 10

/// Moves a point.
pub func move(p &Point, by i64):
    p.x = p.x + by

HIDDENfunc hidden() i64:
    return 1
`;

const MAIN = `import fs
import math as m
import shapes
import "sub/util"

func helper(count i64) i64:
    total = count * 2
    return total

func main():
    here = shapes.Point(1, 2)
    boxed = shapes.Box(here)
    points list[shapes.Point] = [here]
    text = fs.read_file("a.txt") iferr:
        text = "" //ERR
    loop (key) in {"a": 1}:
        print(key)
    match shapes.Shape.empty:
        case shapes.Shape.circle(radius):
            print(radius)
        case _:
            print(2)
    //HERE
`;

async function labels(doc: vscode.TextDocument, position: vscode.Position): Promise<Map<string, vscode.CompletionItem>> {
  const list = await vscode.commands.executeCommand<vscode.CompletionList>("vscode.executeCompletionItemProvider", doc.uri, position);
  // Word-based suggestions have kind Text and are not ours.
  return new Map(
    list.items
      .filter((i) => i.kind !== vscode.CompletionItemKind.Text && i.kind !== vscode.CompletionItemKind.Snippet)
      .map((i) => [typeof i.label === "string" ? i.label : i.label.label, i])
  );
}

// Once with what a real compiler says, once with what ships in the extension.
for (const compiler of COMPILER ? [COMPILER, undefined] : [undefined]) {
  describe(`completion (${compiler ? "real compiler" : "no compiler"})`, function () {
    this.timeout(60000);
    let dir: string;
    let n = 0;

    const qualified = async () => alwaysQualified((await activate()).language.project.info);

    /** Completes at the end of `line`, put as the last line of main(). */
    const complete = async (line: string, source = MAIN) => {
      const file = path.join(dir, `main${n++}.me`);
      const text = dialect(await activate(), source).replace("//HERE", line + "|");
      const position = text.indexOf("|");
      await vscode.workspace.fs.writeFile(vscode.Uri.file(file), Buffer.from(text.replace("|", "")));
      const { document } = await open(file);
      return labels(document, document.positionAt(position));
    };

    before(async () => {
      const api = await activate();
      await useCompiler(compiler);
      await api.language.ready;
      dir = project({ "shapes.me": dialect(api, SHAPES).replace("HIDDEN", hasIferr(api) ? "" : "private "), "sub/util.me": dialect(api, "/// Twice.\npub func twice(x i64) i64:\n    return x * 2\n") });
    });
    after(async () => {
      await closeAll();
      await useCompiler(undefined);
    });

    it("the standard library after a dot, with signatures and docs", async () => {
      const fs = await complete("fs.");
      assert.ok(fs.has("read_file") && fs.has("write_file") && fs.has("Reader"), [...fs.keys()].join());
      assert.ok(![...fs.keys()].some((k) => k.startsWith("_")), "nothing private");
      assert.strictEqual(fs.get("read_file")!.detail, "read_file(path str, a allocator) (str, error?)");
      assert.match((fs.get("read_file")!.documentation as vscode.MarkdownString).value, /whole content/);
      assert.ok(!fs.has("if"), "no keywords after a dot");
      const m = await complete("print(m.sq");
      assert.ok(m.has("sqrt") && m.has("floor"), [...m.keys()].join());
    });

    it("keywords, types, built-ins, and the names of this file and its imports", async () => {
      const all = await complete("");
      for (const name of ["loop", "if", "return", "func", "struct", "i64", "str", "list", "print", "len", "true", "nil"]) {
        assert.ok(all.has(name), name);
      }
      for (const name of ["here", "points", "text", "key", "helper", "main", "shapes", "fs", "m", "util"]) {
        assert.ok(all.has(name), name);
      }
      // From 0.22 on they are written with their module.
      for (const [module, name] of [["shapes", "move"], ["util", "twice"], ["shapes", "LIMIT"], ["m", "sqrt"]]) {
        assert.strictEqual(all.has(`${module}.${name}`), await qualified(), `${module}.${name}`);
        assert.strictEqual(all.has(name), !(await qualified()), name);
      }
      if (await qualified()) {
        for (const name of ["dynlist", "dynmap", "not", "char", "swap", "sorted"]) {
          assert.ok(all.has(name), name);
        }
      }
      for (const name of ["total", "count", "radius", "hidden", "for", "while", "void"]) {
        assert.ok(!all.has(name), `${name} is not usable here`);
      }
      assert.strictEqual(all.get("here")!.detail, "shapes.Point".replace("shapes.", ""));
    });

    it("`err` in the block of an `iferr`, and only there", async function () {
      if (!hasIferr(await activate())) {
        this.skip();
      }
      const inside = await complete("", MAIN.replace("//ERR", "\n        //HERE").replace(/ {4}\/\/HERE\n$/, ""));
      assert.strictEqual(inside.get("err")?.detail, "error");
      assert.ok(!(await complete("")).has("err"));
      for (const name of ["pub", "try", "iferr"]) {
        assert.ok(inside.has(name), name);
      }
      for (const name of ["private", "with", "from", "cause"]) {
        assert.ok(!inside.has(name), name);
      }
      const lines = "func pair() (i64, str, error?):\n    return 1, \"a\"\n\nfunc f() error?:\n    here, there = try pair()\n    one = try parse(\"1\", i64)\n    //HERE\n";
      const names = await complete("", lines);
      assert.deepStrictEqual(["here", "there", "one"].map((k) => names.get(k)?.detail), ["i64", "str", "i64"]);
    });

    it("the key and the value of a map in a `loop`, a part of a list, and an array with no value", async function () {
      if (!hasParts(await activate())) {
        this.skip();
      }
      const source = MAIN.replace("    //HERE", "    counts array[i64, 256]\n    at = dynmap[str, shapes.Point]()\n    grid = dynlist(dynlist(here))\n    loop place, spot in at:\n        loop row in grid[1:]:\n            loop p in row[:len(row) - 1]:\n                last = copy(points[0:1])\n                //HERE");
      const all = await complete("", source);
      assert.deepStrictEqual(
        ["place", "spot", "row", "p", "last", "counts"].map((k) => all.get(k)?.detail),
        ["str", "shapes.Point", "dynlist[Point]", "Point", "dynlist[shapes.Point]", "array[i64, 256]"]
      );
      assert.match(all.get("reserve")!.detail!, /^reserve\(items dynlist\[T\], count i64\)/);
      for (const line of ["spot.", "p.", "print(row[1:][0].", "at[place]."]) {
        const fields = await complete(line, source);
        assert.ok(fields.has("x") && fields.has("y"), `${line} gives ${[...fields.keys()].join()}`);
      }
    });

    it("`take` where the type of a parameter is written, and nowhere else", async function () {
      if (!hasTake(await activate())) {
        this.skip();
      }
      const head = (params: string) => complete("", `import shapes\n\n${params}`);
      for (const here of ["func add(unit //HERE", "pub func add(units &dynlist[i64], unit ta//HERE", "func add[T](a, b //HERE", "func add(unit //HERE) i64:\n    return 1\n"]) {
        const found = await head(here);
        assert.ok(found.has("take") && found.has("i64"), here);
        assert.match((found.get("take")!.documentation as vscode.MarkdownString).value, /takes the value over/);
      }
      for (const here of ["func add(//HERE", "func add(unit take //HERE", "func add(unit i64) //HERE", "func add(unit &//HERE", "func f():\n    //HERE", "func f():\n    print(a //HERE"]) {
        assert.ok(!(await head(here)).has("take"), here);
      }
      assert.strictEqual((await complete("", "func add(units &dynlist[i64], unit take i64):\n    append(units, unit)\n\nfunc main():\n    //HERE\n")).get("add")?.detail, "add(units &dynlist[i64], unit take i64)");
    });

    it("a name that is first used in a call with a named argument further in", async () => {
      const found = await complete("", "struct Unit:\n    x i64\n    home i64\n\nfunc give(u Unit) Unit:\n    return u\n\nfunc main():\n    units = dynlist(Unit(1, 2))\n    append(units, give(Unit(1, home = 2)))\n    //HERE\n");
      assert.ok(found.has("units"));
      assert.ok(!found.has("append") || found.get("append")!.kind === vscode.CompletionItemKind.Function, "`append` is not taken for a variable");
    });

    it("the place and the item of a list in a `loop`", async function () {
      if (!hasTake(await activate())) {
        this.skip();
      }
      const source = MAIN.replace("    //HERE", "    counts array[f64, 4]\n    loop i, spot in points:\n        loop j, c in counts:\n            loop n, part in points[1:]:\n                //HERE");
      const all = await complete("", source);
      assert.deepStrictEqual(["i", "spot", "j", "c", "n", "part"].map((k) => all.get(k)?.detail), ["i64", "shapes.Point", "i64", "f64", "i64", "shapes.Point"]);
      assert.ok((await complete("spot.", source)).has("x"));
    });

    it("collections.Slots: its functions, its handles, and what is found with them", async function () {
      if (!hasTake(await activate())) {
        this.skip();
      }
      const source = `import collections

struct Unit:
    name str
    health i64

func main():
    units = collections.Slots[Unit]()
    h = collections.slot_add(&units, Unit("a", 1))
    place = collections.slot_find(units, h)
    gone = collections.slot_take(&units, h)
    //HERE
`;
      const mod = await complete("collections.", source);
      for (const name of ["Slots", "Handle", "slot_add", "slot_find", "slot_take", "slot_handle", "slot_len"]) {
        assert.ok(mod.has(name), name);
      }
      assert.strictEqual(mod.get("slot_add")!.detail, "slot_add[T](slots &Slots[T], item take T) Handle[T]");
      assert.match((mod.get("slot_find")!.documentation as vscode.MarkdownString).value, /or nil when it is gone/);
      const all = await complete("", source);
      assert.deepStrictEqual(["units", "h", "place", "gone"].map((k) => all.get(k)?.detail), ["Slots[Unit]", "Handle[Unit]", "i64?", "Unit?"]);
      for (const line of ["units.items[place].", "gone."]) {
        assert.ok((await complete(line, source)).has("health"), line);
      }
      const typed = await complete("", "import collections\n\nfunc add(units &collections.//HERE");
      assert.ok(typed.has("Slots") && typed.has("Handle"), "where a type is written");
    });

    it("a file beside this one before a standard module with its name", async function () {
      const own = hasParts(await activate());
      const beside = project({ "math.me": dialect(await activate(), "pub func mine() i64:\n    return 1\n"), "a.me": "import math\n\nfunc main():\n    math.\n" });
      const { document } = await open(path.join(beside, "a.me"));
      const found = await labels(document, at(document, "    math.", 0, 9));
      assert.deepStrictEqual([found.has("mine"), found.has("sqrt")], [own, !own]);
    });

    it("the fields of a struct, through lists, generics, pointers and calls", async () => {
      for (const line of ["here.", "points[0].", "boxed.item.", "new(here).", "shapes.Point(1, 2).", "if here."]) {
        const f = await complete(line);
        assert.ok(f.has("x") && f.has("y"), `${line} gives ${[...f.keys()].join()}`);
        assert.strictEqual(f.get("y")!.detail, "i64");
      }
      assert.match(((await complete("here.")).get("y")!.documentation as vscode.MarkdownString).value, /downwards/);
    });

    it("functions that take the value first, as value.fn()", async () => {
      assert.ok((await complete("here.")).has("move"));
      const list = await complete("points.");
      assert.ok(list.has("len") && !list.has("upper"), [...list.keys()].join());
      assert.strictEqual(list.has("append"), !(await qualified()), "a list never changes from 0.22 on");
      if (await qualified()) {
        const grows = await complete("dynlist(1, 2).");
        assert.ok(grows.has("append") && grows.has("sort") && grows.has("sorted") && grows.has("len"), [...grows.keys()].join());
        assert.strictEqual(grows.has("swap"), hasIferr(await activate()), "before 0.23 it was swap(&q, i, j)");
        assert.ok((await complete("dynmap(\"a\": here)[\"a\"].")).has("x"));
      }
      const text = await complete("text.");
      assert.ok(text.has("upper") && text.has("trim") && !text.has("append"), [...text.keys()].join());
    });

    it("the members of an imported module, an enum, and the errors", async () => {
      const mod = await complete("shapes.");
      assert.ok(mod.has("Point") && mod.has("move") && mod.has("LIMIT") && !mod.has("hidden"), [...mod.keys()].join());
      assert.ok((await complete("util.")).has("twice"));
      assert.deepStrictEqual([...(await complete("s = shapes.Shape.")).keys()].sort(), ["circle", "empty"]);
      const errors = await complete("return error.");
      assert.ok(errors.has("NotFound") && errors.has("TooFar"), [...errors.keys()].join());
    });

    it("modules after import", async () => {
      const mods = await complete("", MAIN.replace("import fs", "import //HERE").replace(/ {4}\/\/HERE/, ""));
      assert.ok(mods.has("math") && mods.has("collections") && mods.has("shapes") && !mods.has("if"), [...mods.keys()].join());
    });

    it("nothing in comments, strings and numbers, or where a new name is written", async () => {
      for (const line of ["// he", 'x = "he', "x = 1.", "/* he"]) {
        assert.deepStrictEqual([...(await complete(line)).keys()], [], line);
      }
    });

    it("sees what is typed but not saved, in this file and in an imported one", async () => {
      const shapes = await vscode.workspace.openTextDocument(path.join(dir, "shapes.me"));
      const edit = new vscode.WorkspaceEdit();
      edit.insert(shapes.uri, new vscode.Position(0, 0), (hasIferr(await activate()) ? "pub " : "") + "func unsaved_one() i64:\n    return 1\n\n");
      await vscode.workspace.applyEdit(edit);
      assert.ok((await complete("shapes.")).has("unsaved_one"));
      await vscode.window.showTextDocument(shapes);
      await vscode.commands.executeCommand("workbench.action.files.revert");
      assert.ok(!(await complete("shapes.")).has("unsaved_one"));
    });

    it("typing a dot and accepting inserts the call", async () => {
      const file = path.join(dir, `typed${n++}.me`);
      await vscode.workspace.fs.writeFile(vscode.Uri.file(file), Buffer.from("import math\n\nfunc main():\n    print(math)\n"));
      const editor = await open(file);
      const pos = at(editor.document, "math)", 0, 4);
      editor.selection = new vscode.Selection(pos, pos);
      await vscode.commands.executeCommand("type", { text: "." });
      await vscode.commands.executeCommand("type", { text: "sqr" });
      await vscode.commands.executeCommand("editor.action.triggerSuggest");
      for (let i = 0; i < 40 && !/sqrt/.test(editor.document.getText()); i++) {
        await new Promise((r) => setTimeout(r, 250));
        await vscode.commands.executeCommand("acceptSelectedSuggestion");
      }
      assert.match(editor.document.getText(), /print\(math\.sqrt\(\)\)/);
    });
  });
}
