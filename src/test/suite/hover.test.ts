import * as assert from "assert";
import * as path from "path";
import * as vscode from "vscode";
import { COMPILER, activate, at, closeAll, dialect, hasIferr, hasTake, open, project, until, useCompiler } from "../helpers";

const LIB = `/// A point on the plane.
pub struct Point:
    x i64
    /// Grows downwards.
    y i64 = 0

pub enum Shape:
    circle(radius f64)
    empty

/// Moves a point.
/// The caller's point changes.
pub func move(p &Point, by i64):
    p.x = p.x + by

pub func largest[T](a T, b T) T:
    if a > b:
        return a
    return b
`;

const MAIN = `import fs
import lib

/// How many times.
const TIMES = 3

func both(left str, right str) str:
    return left + right

func apply(f func(i64, str) bool, n i64) bool:
    return f(n, "a")

func each(action func(i64), rest list[func(str)]):
    action(len(rest))

func main():
    here = lib.Point(1, y = 2)
    lib.move(&here, TIMES)
    here.move(5)
    text = fs.read_file("a.txt") iferr:
        print(err)
        return
    big = lib.largest(1.5, 2.5)
    s = lib.Shape.circle(2.0)
    print("a, (b", len([1, 2]), text)
    number = parse("4", i64) iferr:
        number = 0
    print(here.y, big, s, number, both("a", "b"))
`;

(COMPILER ? describe : describe.skip)("signature help and hover", function () {
  this.timeout(60000);
  let doc: vscode.TextDocument;

  before(async () => {
    const api = await activate();
    await useCompiler(COMPILER);
    await api.language.ready;
    const dir = project({ "main.me": dialect(api, hasIferr(api) ? MAIN.replace("left str, right", "left, right") : MAIN), "lib.me": dialect(api, LIB) });
    doc = (await open(path.join(dir, "main.me"))).document;
  });
  after(async () => {
    await closeAll();
    await useCompiler(undefined);
  });

  /** The signature at a place, as "label" with the active parameter in «». */
  const signature = async (needle: string, delta: number, n = 0) => {
    const help = await vscode.commands.executeCommand<vscode.SignatureHelp>(
      "vscode.executeSignatureHelpProvider",
      doc.uri,
      at(doc, needle, n, delta)
    );
    const s = help?.signatures[help.activeSignature];
    const span = s?.parameters[help.activeParameter]?.label as [number, number] | undefined;
    return s && (span ? `${s.label.slice(0, span[0])}«${s.label.slice(...span)}»${s.label.slice(span[1])}` : s.label);
  };

  const hovers = async (needle: string, n = 0, delta = 1) => {
    const all = await vscode.commands.executeCommand<vscode.Hover[]>("vscode.executeHoverProvider", doc.uri, at(doc, needle, n, delta));
    return all.flatMap((h) => h.contents.map((c) => (c as vscode.MarkdownString).value)).join("\n");
  };

  it("shows the signature of a call, and which argument is being written", async () => {
    assert.strictEqual(await signature("fs.read_file(", 13), "read_file(«path str», a allocator) (str, error?)");
    assert.strictEqual(await signature("lib.move(&here, T", 9), "move(«p &Point», by i64)");
    assert.strictEqual(await signature("lib.move(&here, T", 16), "move(p &Point, «by i64»)");
    assert.strictEqual(await signature("lib.largest(1.5, 2", 17), "largest[T](a T, «b T») T");
  });

  it("knows structs and their named fields, enum members, and function values", async () => {
    assert.strictEqual(await signature("lib.Point(1, y", 10), "Point(«x i64», y i64 = 0)");
    assert.strictEqual(await signature("y = 2", 4), "Point(x i64, «y i64 = 0»)");
    assert.strictEqual(await signature("Shape.circle(", 13), "Shape.circle(«radius f64»)");
    assert.strictEqual(await signature('f(n, "a")', 5), "f(i64, «str») bool");
  });

  it("knows built-ins, nested calls, and value.fn()", async () => {
    assert.strictEqual(await signature('parse("4", ', 11), "parse(text str, «T») (T, error?)");
    assert.strictEqual(await signature("len([1, 2]", 8), "len(«items list[T]») i64");
    assert.match((await signature('print("a, (b", l', 15))!, /^print\(«values T», \.\.\.\)/);
    assert.strictEqual(await signature("here.move(", 10), "move(p &Point, «by i64»)");
  });

  it("writes a function type that returns nothing without a return type", async () => {
    assert.match(await hovers("each(action"), /func each\(action func\(i64\), rest list\[func\(str\)\]\)\n/);
    assert.match(await hovers("action func"), /\baction func\(i64\)\n/);
    assert.strictEqual(await signature("action(len", 7), "action(«i64»)");
  });

  it("is quiet where a function is defined, and in a plain bracket", async () => {
    assert.strictEqual(await signature("func main(", 10), undefined);
    assert.strictEqual(await signature("func apply(", 11), undefined);
  });

  it("works on a call that is still being written", async () => {
    const dir = project({ "t.me": "import math\n\nfunc main():\n    print(1)\n    x = math.pow\n" });
    const editor = await open(path.join(dir, "t.me"));
    const end = at(editor.document, "math.pow", 0, 8);
    editor.selection = new vscode.Selection(end, end);
    await vscode.commands.executeCommand("type", { text: "(" });
    const help = await until("the signature", async () => {
      const h = await vscode.commands.executeCommand<vscode.SignatureHelp>(
        "vscode.executeSignatureHelpProvider",
        editor.document.uri,
        editor.selection.active,
        "("
      );
      return h?.signatures.length ? h : undefined;
    });
    assert.strictEqual(help.signatures[0].label, "pow(base f64, exponent f64) f64");
    await vscode.commands.executeCommand("workbench.action.files.revert");
    await open(doc.fileName);
  });

  it("hover shows a function's signature and its /// documentation", async () => {
    const move = await hovers("move(&here");
    assert.match(move, /func move\(p &Point, by i64\)/);
    assert.match(move, /Moves a point\./);
    assert.match(move, /The caller's point changes\./);
    const read = await hovers("read_file");
    assert.match(read, /func read_file\(path str, a allocator\) \(str, error\?\)/);
    assert.match(read, /whole content of the file/);
  });

  it("hover shows the type of variables, parameters, fields and constants", async () => {
    assert.match(await hovers("here = "), /\bhere Point\b/);
    assert.match(await hovers("text"), /\btext str\b/);
    assert.match(await hovers("err)"), /\berr error\b/);
    assert.match(await hovers("big = "), /\bbig f64\b/);
    assert.match(await hovers("number"), /\bnumber i64\b/);
    assert.match(await hovers("n, \"a\"", 0, 0), /\bn i64\b/);
    const y = await hovers("here.y", 0, 5);
    assert.match(y, /Point\.y i64/);
    assert.match(y, /Grows downwards/);
    const times = await hovers("TIMES)");
    assert.match(times, /const TIMES i64 = 3/);
    assert.match(times, /How many times/);
  });

  it("parameters of one type may share it, and `pub` is shown", async function () {
    assert.strictEqual(await signature('both("a", "b"', 10), "both(left str, «right str») str");
    if (!hasIferr(await activate())) {
      this.skip();
    }
    assert.match(await hovers("largest(1.5"), /pub func largest\[T\]\(a T, b T\) T/);
    assert.match(await hovers("iferr:"), /block for the failure/);
  });

  it("hover shows structs, enum members, modules, built-ins and keywords", async () => {
    const point = await hovers("Point(1");
    assert.match(point, /struct Point:\n {4}x i64\n {4}y i64 = 0/);
    assert.match(point, /A point on the plane/);
    assert.match(await hovers("circle("), /Shape\.circle\(radius f64\)/);
    assert.match(await hovers("lib.move", 0, 1), /module lib/);
    assert.match(await hovers("len("), /len\(text str\) i64\nlen\(items list\[T\]\) i64/);
    assert.match(await hovers("return f"), /return/);
  });

  it("`take` and the two names of a `loop` over a list, also where the compiler has no answer", async function () {
    if (!hasTake(await activate())) {
      this.skip();
    }
    const source = (bad: string) => `func add(units &dynlist[str], unit take str):\n    append(units, unit)\n\nfunc take(take i64) i64:\n    return take\n\nfunc main():\n    q = [1.5]\n    loop i, x in q:\n        print(i, x)\n    loop j, y in q[0:]:\n        print(j, y, take(1))\n    add(&dynlist[str](), "a")${bad}\n`;
    for (const bad of ["", "\n    q = = 1"]) {
      const { document } = await open(path.join(project({ "t.me": source(bad) }), "t.me"));
      const said = async (needle: string, delta = 0) =>
        (await vscode.commands.executeCommand<vscode.Hover[]>("vscode.executeHoverProvider", document.uri, at(document, needle, 0, delta)))
          .flatMap((h) => h.contents.map((c) => (c as vscode.MarkdownString).value))
          .join("\n");
      for (const [needle, delta, want] of [
        ["i, x in", 0, /\bi i64\b/], ["i, x in", 3, /\bx f64\b/], ["i, x)", 3, /\bx f64\b/],
        ["j, y in", 0, /\bj i64\b/], ["j, y in", 3, /\by f64\b/],
        ["add(&dyn", 1, /func add\(units &dynlist\[str\], unit take str\)/],
        ["take str", 1, /takes the value over/],
        ["take(1)", 1, /func take\(take i64\) i64/],
        ["return take", 8, /\btake i64\b/],
      ] as const) {
        assert.match(await said(needle, delta), want, `${needle} ${bad}`);
      }
    }
  });

  it("the handle of a struct is written as a program writes it", async function () {
    if (!hasTake(await activate())) {
      this.skip();
    }
    const source = 'import collections\n\nstruct Unit:\n    name str\n\nfunc main():\n    units = collections.Slots[Unit]()\n    h = collections.slot_add(&units, Unit("a"))\n    print(h)\n';
    const { document } = await open(path.join(project({ "h.me": source }), "h.me"));
    await (await activate()).language.symbols(document.fileName); // on a busy machine the hover does not wait for the compiler
    const all = await vscode.commands.executeCommand<vscode.Hover[]>("vscode.executeHoverProvider", document.uri, at(document, "h = "));
    assert.match(all.flatMap((h) => h.contents.map((c) => (c as vscode.MarkdownString).value)).join(), /h collections\.Handle\[Unit\]/);
  });

  it("hover says nothing in a string or a comment", async () => {
    assert.strictEqual(await hovers("a, (b"), "");
    assert.strictEqual(await hovers("How many times"), "");
  });
});
