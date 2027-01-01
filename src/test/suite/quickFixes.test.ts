// The light bulb where the compiler says what to write, and the guide for older files.
import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { isLibrary, runCheck } from "../../check";
import { MigrationNotice, SHOWN } from "../../migration";
import { moved } from "../../quickFixes";
import { COMPILER, activate, closeAll, hasIferr, hasParts, hasTake, open, project, sleep, until, useCompiler } from "../helpers";

const errorsOf = (uri: vscode.Uri) => vscode.languages.getDiagnostics(uri).filter((d) => d.source === "meem");

const main = (...lines: string[]) => `func main():\n${lines.map((l) => `    ${l}\n`).join("")}`;

interface Case {
  name: string;
  source: string;
  code: string;
  title: string;
  fixed: string;
  /** The titles of the other fixes offered with it. */
  others?: string[];
  since23?: boolean;
  since24?: boolean;
  since25?: boolean;
}

const TRY = "Write 'try': pass the error to the caller";
const IFERR = "Write 'iferr:': handle the error here";
const load = (...lines: string[]) => `func load(name str) (i64, error?):\n${lines.map((l) => `    ${l}\n`).join("")}\n${main("print(load(\"1\"))").replace("print(load(\"1\"))", "n = load(\"1\") iferr:\n        return\n    print(n)")}`;

const CASES23: Case[] = [
  {
    name: "E0670: try, in a function that may fail",
    source: load("n i64 = parse(name, i64) // ب🌍", "return n"),
    code: "E0670",
    title: TRY,
    others: [IFERR],
    fixed: load("n i64 = try parse(name, i64) // ب🌍", "return n"),
  },
  {
    name: "E0670: iferr:, in a function that may fail",
    source: load("n = parse(name, i64) // ب🌍", "return n"),
    code: "E0670",
    title: IFERR,
    others: [TRY],
    fixed: load("n = parse(name, i64) iferr: // ب🌍", "    return err", "return n"),
  },
  {
    name: "E0670: try before what is returned",
    source: load("return parse(name, i64)"),
    code: "E0670",
    title: TRY,
    fixed: load("return try parse(name, i64)"),
  },
  {
    name: "E0670: iferr: for a call alone, of a module",
    source: `import fs\n\n${main('fs.write_file("a", "b")', "print(1)")}`,
    code: "E0670",
    title: IFERR,
    fixed: `import fs\n\n${main('fs.write_file("a", "b") iferr:', "    print(err)", "print(1)")}`,
  },
  {
    name: "E0670: iferr: leaves a function that returns nothing",
    source: main("if true:", "    n = parse(", '        "4", i64)', "    print(n)"),
    code: "E0670",
    title: IFERR,
    fixed: main("if true:", "    n = parse(", '        "4", i64) iferr:', "        print(err)", "        return", "    print(n)"),
  },
  {
    name: "E0670: iferr: gives the names a value in a function that must return one",
    source: `func two() (i64, str, error?):\n    return 1, "a"\n\nfunc size() i64:\n    n, s = two()\n    return n + len(s)\n\n${main("print(size())")}`,
    code: "E0670",
    title: IFERR,
    fixed: `func two() (i64, str, error?):\n    return 1, "a"\n\nfunc size() i64:\n    n, s = two() iferr:\n        print(err)\n        n = 0\n        s = ""\n    return n + len(s)\n\n${main("print(size())")}`,
  },
  {
    name: "E0670 in a function that nothing calls, which has another number",
    source: `func idle(name str) error?:\n    n = parse(name, i64)\n    print(n)\n\n${main("print(1)")}`,
    code: "E0400",
    title: TRY,
    others: [IFERR],
    fixed: `func idle(name str) error?:\n    n = try parse(name, i64)\n    print(n)\n\n${main("print(1)")}`,
  },
  {
    name: "E0658: the & that a built-in does not take",
    source: main("q = dynlist(1, 2)", "swap(&q, 0, 1)", "print(q)"),
    code: "E0658",
    title: "Remove the '&'",
    fixed: main("q = dynlist(1, 2)", "swap(q, 0, 1)", "print(q)"),
  },
].map((c) => ({ ...c, since23: true }));

const CASES24: Case[] = [
  {
    name: "E0699: a copy of a part that gets a name",
    source: main("q = dynlist(1, 2, 3)", "a = /* ب🌍 */ q[1:] // a", "print(a)"),
    code: "E0699",
    title: "Write copy(q[1:])",
    fixed: main("q = dynlist(1, 2, 3)", "a = /* ب🌍 */ copy(q[1:]) // a", "print(a)"),
  },
  {
    name: "E0699: a part of a field's item, with ends that have brackets of their own",
    source: `struct Box:\n    all dynlist[dynlist[i64]]\n\n${main("b = Box(dynlist(dynlist(1, 2)))", "print(b.all[0][len(b.all) - 1:(2)], 5)")}`,
    code: "E0699",
    title: "Write copy(b.all[0][len(b.all) - 1:(2)])",
    fixed: `struct Box:\n    all dynlist[dynlist[i64]]\n\n${main("b = Box(dynlist(dynlist(1, 2)))", "print(copy(b.all[0][len(b.all) - 1:(2)]), 5)")}`,
  },
  {
    name: "E0699 in a function that nothing calls",
    source: `func rest() list[str]:\n    q = ["a", "b"]\n    return q[1:]\n\n${main("print(1)")}`,
    code: "E0400",
    title: "Write copy(q[1:])",
    fixed: `func rest() list[str]:\n    q = ["a", "b"]\n    return copy(q[1:])\n\n${main("print(1)")}`,
  },
].map((c) => ({ ...c, since24: true }));

const CASES: Case[] = [
  {
    name: "E0627: a copy where a function takes the list over",
    source: `func keep(q take dynlist[i64], n i64):\n    print(q, n)\n\n${main("a = dynlist(1)", "keep(a, 2)", "print(a)")}`,
    code: "E0627",
    title: "Write copy(a) on line 6",
    fixed: `func keep(q take dynlist[i64], n i64):\n    print(q, n)\n\n${main("a = dynlist(1)", "keep(copy(a), 2)", "print(a)")}`,
    since25: true,
  },
  {
    name: "E0627: a copy where the list moved",
    source: main("a = dynlist(1, 2)", "b = a", "print(a, b)"),
    code: "E0627",
    title: "Write copy(a) on line 3",
    fixed: main("a = dynlist(1, 2)", "b = copy(a)", "print(a, b)"),
  },
  {
    name: "E0627: where it moves, and not where it is only read on the same line",
    source: `struct Box:\n    items dynlist[i64]\n    size i64\n\n${main("a = dynlist(1)", "b = /* ب🌍 */ Box(a, len(a)) // a", "print(b)")}`,
    code: "E0627",
    title: "Write copy(a) on line 7",
    fixed: `struct Box:\n    items dynlist[i64]\n    size i64\n\n${main("a = dynlist(1)", "b = /* ب🌍 */ Box(copy(a), len(a)) // a", "print(b)")}`,
  },
  {
    name: "E0636: a copy for each round of a loop",
    source: main("all = dynlist[dynlist[i64]]()", "q = dynlist(1)", "loop i in range(0, 2):", "    append(all, q)", "print(all)"),
    code: "E0636",
    title: "Write copy(q) on line 5",
    fixed: main("all = dynlist[dynlist[i64]]()", "q = dynlist(1)", "loop i in range(0, 2):", "    append(all, copy(q))", "print(all)"),
  },
  {
    name: "E0610: an empty list",
    source: main("q list[i64] = []", "append(q, 1)", "print(q)"),
    code: "E0610",
    title: "Make 'q' a dynlist: q = dynlist[i64]()",
    fixed: main("q = dynlist[i64]()", "append(q, 1)", "print(q)"),
  },
  {
    name: "E0610: a list with items, given again later",
    source: main("q = [1, 2]", "if len(q) > 1:", "    q = [3]", "append(q, 1)", "print(q)"),
    code: "E0610",
    title: "Make 'q' a dynlist: q = dynlist(1, 2)",
    fixed: main("q = dynlist(1, 2)", "if len(q) > 1:", "    q = dynlist(3)", "append(q, 1)", "print(q)"),
  },
  {
    name: "E0610: a list from a function is copied",
    source: main('q = split("a,b", ",")', 'append(q, "c")', "print(q)"),
    code: "E0610",
    title: 'Make \'q\' a dynlist: q = copy(split("a,b", ","))',
    fixed: main('q = copy(split("a,b", ","))', 'append(q, "c")', "print(q)"),
  },
  {
    name: "E0611: a map with a written type",
    source: main('m map[str, i64] = {"a": 1}', 'm["b"] = 2', "print(m)"),
    code: "E0611",
    title: "Make 'm' a dynmap: m dynmap[str, i64] = dynmap(\"a\": 1)",
    fixed: main('m dynmap[str, i64] = dynmap("a": 1)', 'm["b"] = 2', "print(m)"),
  },
  {
    name: "E0610: a parameter that is lent",
    source: `func fill(q &list[i64]):\n    append(q, 1)\n`,
    code: "E0610",
    title: "Make 'q' a dynlist: q &dynlist[i64]",
    fixed: `func fill(q &dynlist[i64]):\n    append(q, 1)\n`,
  },
];

(COMPILER ? describe : describe.skip)("quick fixes (real compiler)", function () {
  this.timeout(60000);
  before(async function () {
    const api = await activate();
    await useCompiler(COMPILER);
    await api.language.ready;
    if (!api.language.project.builtin("swap")) {
      this.skip(); // before 0.22 the compiler says none of this
    }
  });
  afterEach(async () => {
    for (const d of vscode.workspace.textDocuments.filter((t) => t.isDirty)) {
      await vscode.window.showTextDocument(d);
      await vscode.commands.executeCommand("workbench.action.files.revert");
    }
    await closeAll();
  });
  after(() => useCompiler(undefined));

  const found = (uri: vscode.Uri, code: string) => until(code, () => errorsOf(uri).find((d) => d.code === code));
  const actions = async (uri: vscode.Uri, range: vscode.Range) =>
    (await vscode.commands.executeCommand<vscode.CodeAction[]>("vscode.executeCodeActionProvider", uri, range)).filter((a) =>
      /^(Write |Make '|Remove the)/.test(a.title)
    );

  for (const c of [...CASES, ...CASES23, ...CASES24]) {
    it(`${c.name}: offered, not applied by itself, and accepted by the compiler`, async function () {
      const api = await activate();
      if ((c.since23 && !hasIferr(api)) || (c.since24 && !hasParts(api)) || (c.since25 && !hasTake(api))) {
        this.skip();
      }
      const file = path.join(project({ "f.me": c.source }), "f.me");
      const { document } = await open(file);
      const d = await found(document.uri, c.code);
      const offered = await actions(document.uri, d.range);
      assert.deepStrictEqual(offered.map((a) => a.title).sort(), [c.title, ...(c.others ?? [])].sort());
      const chosen = offered.find((a) => a.title === c.title)!;
      assert.ok(vscode.CodeActionKind.QuickFix.contains(chosen.kind!));
      assert.ok(offered.every((a) => !a.isPreferred), "not a part of any automatic fix");
      assert.strictEqual(document.getText(), c.source);
      assert.ok(await vscode.workspace.applyEdit(chosen.edit!));
      assert.strictEqual(document.getText(), c.fixed);
      await document.save();
      await until("no errors", () => errorsOf(document.uri).length === 0);
      assert.deepStrictEqual((await runCheck(COMPILER!, file, { library: isLibrary(c.fixed) })).diagnostics.map((x) => x.message), []);
    });
  }

  it("saving changes nothing, even with every fix on save turned on", async () => {
    const { source } = CASES.find((c) => c.code === "E0627" && !c.since25)!;
    const editor = await open(path.join(project({ "s.me": source }), "s.me"));
    const config = vscode.workspace.getConfiguration("editor");
    await config.update("codeActionsOnSave", { "source.fixAll": "always" }, vscode.ConfigurationTarget.Global);
    try {
      await found(editor.document.uri, "E0627");
      await editor.edit((e) => e.insert(new vscode.Position(0, 0), "// x\n"));
      await editor.document.save();
      assert.strictEqual(editor.document.getText(), `// x\n${source}`);
    } finally {
      await config.update("codeActionsOnSave", undefined, vscode.ConfigurationTarget.Global);
    }
  });

  it("the second error can be fixed before the file is saved again, and a changed line is left alone", async () => {
    const source = main("a list[i64] = []", "b = [1]", "append(a, 1)", "append(b, 2)", "print(a, b)");
    const editor = await open(path.join(project({ "t.me": source }), "t.me"));
    const { document } = editor;
    await found(document.uri, "E0610");
    const [first, second] = errorsOf(document.uri);
    assert.ok(await vscode.workspace.applyEdit((await actions(document.uri, first.range))[0].edit!));
    assert.ok(document.isDirty);
    assert.ok(await vscode.workspace.applyEdit((await actions(document.uri, second.range))[0].edit!));
    assert.strictEqual(document.getText(), main("a = dynlist[i64]()", "b = dynlist(1)", "append(a, 1)", "append(b, 2)", "print(a, b)"));
    assert.deepStrictEqual((await actions(document.uri, second.range)).map((a) => a.title), [], "it is already done");
  });

  it("offers nothing where the list is not made in this function", async () => {
    const source = `struct Box:\n    items list[i64]\n\n${main("b = Box([1])", "append(b.items, 2)", "print(b)")}`;
    const { document } = await open(path.join(project({ "n.me": source }), "n.me"));
    const d = await found(document.uri, "E0610");
    assert.deepStrictEqual(await actions(document.uri, d.range), []);
  });

  it("E0670: offers nothing where neither `try` nor `iferr:` can stand", async function () {
    if (!hasIferr(await activate())) {
      this.skip();
    }
    const source = main('print(parse("4", i64) + 1)', 'n, err = parse("5", i64)', "print(n, err)");
    const { document } = await open(path.join(project({ "no.me": source }), "no.me"));
    await found(document.uri, "E0670");
    for (const d of errorsOf(document.uri).filter((x) => x.code === "E0670")) {
      assert.deepStrictEqual((await actions(document.uri, d.range)).map((a) => a.title), [], d.message);
    }
  });

  it("E0699: offers nothing where a copy would not help", async function () {
    if (!hasParts(await activate())) {
      this.skip();
    }
    const source = main("q = dynlist(3, 1, 2)", "sort(q[1:])", "append(q[:1], 4)", "print(q[1:] == q)");
    const { document } = await open(path.join(project({ "part.me": source }), "part.me"));
    await found(document.uri, "E0699");
    const parts = errorsOf(document.uri).filter((x) => x.code === "E0699");
    assert.strictEqual(parts.length, 3);
    for (const d of parts) {
      assert.deepStrictEqual((await actions(document.uri, d.range)).map((a) => a.title), [], d.message);
    }
  });

  it("E0656, E0661, E0666: `pub` in the file that has the name, open or not", async function () {
    if (!hasIferr(await activate())) {
      this.skip();
    }
    const lib = "/// A box.\nstruct Box:\n    n i64\n\nerrors:\n    Full\n\nfunc area(b Box) i64:\n    return b.n\n";
    const source = `import lib\n\nfunc f() error?:\n    return error.Full\n\n${main("f() iferr:", "    print(err)", "print(lib.area(lib.Box(2)))")}`;
    const dir = project({ "m.me": source, "lib.me": lib });
    const { document } = await open(path.join(dir, "m.me"));
    await found(document.uri, "E0656");
    const titles = new Set<string>();
    for (const d of errorsOf(document.uri)) {
      for (const a of await actions(document.uri, d.range)) {
        if (!titles.has(a.title)) {
          titles.add(a.title);
          assert.ok(await vscode.workspace.applyEdit(a.edit!));
        }
      }
    }
    assert.deepStrictEqual([...titles].sort(), ["Write 'pub' before 'Box' in lib.me", "Write 'pub' before 'area' in lib.me", "Write 'pub' before errors: in lib.me"]);
    const other = await vscode.workspace.openTextDocument(path.join(dir, "lib.me"));
    assert.ok(other.isDirty && !document.isDirty);
    assert.strictEqual(other.getText(), lib.replace("struct", "pub struct").replace("errors:", "pub errors:").replace("func area", "pub func area"));
    await other.save();
    await until("no errors", () => errorsOf(document.uri).length === 0);
    // A name that is `pub` and names a type that is not, in one file.
    const { document: one } = await open(path.join(project({ "one.me": lib.replace("func area", "pub func area") }), "one.me"));
    const d = await found(one.uri, "E0666");
    const [a] = await actions(one.uri, d.range);
    assert.strictEqual(a.title, "Write 'pub' before 'Box'");
    assert.ok(await vscode.workspace.applyEdit(a.edit!));
    await one.save();
    await until("no errors", () => errorsOf(one.uri).length === 0);
  });

  it("asks which one when two places on the line may be the move", async () => {
    const source = main('h = dynmap("k": 1)', "all = [h, h]", "x = h", "print(all, x)");
    const { document } = await open(path.join(project({ "w.me": source }), "w.me"));
    const d = await found(document.uri, "E0627");
    const titles = (await actions(document.uri, d.range)).map((a) => a.title);
    assert.ok(titles.length >= 1 && titles.every((t) => t.startsWith("Write copy(h) on line 3")), titles.join());
  });
});

describe("a fix after the text has changed", () => {
  const before = "a\nbb\nccc\nd";
  const place = { start: 5, end: 8, text: "x" }; // ccc
  const now = (text: string) => {
    const r = moved(before, text, place);
    return r && text.slice(r.start, r.end);
  };
  it("follows its line, and is dropped when the line is not certain", () => {
    assert.strictEqual(now(before), "ccc");
    assert.strictEqual(now("a\nlonger\nccc\nd"), "ccc");
    assert.strictEqual(now("new\na\nbb\nccc\nd"), "ccc");
    assert.strictEqual(now("ccc\nd"), "ccc");
    assert.strictEqual(now("a\nbb\nccc\nd\ne\nf"), "ccc");
    assert.strictEqual(now("a\nbb\ncc\nd"), undefined);
    assert.strictEqual(now("a\nbb\nd"), undefined);
    assert.strictEqual(now(""), undefined);
  });
});

describe("the migration guide", function () {
  this.timeout(60000);
  const { showInformationMessage } = vscode.window;
  let messages: string[];
  beforeEach(() => {
    messages = [];
    Object.assign(vscode.window, {
      showInformationMessage: async (message: string) => {
        messages.push(message);
        return undefined;
      },
    });
  });
  afterEach(async () => {
    Object.assign(vscode.window, { showInformationMessage });
    await closeAll();
  });

  it("is offered once for each release", async () => {
    const kept = new Map<string, unknown>();
    const state = {
      get: (k: string, d: unknown) => kept.get(k) ?? d,
      update: async (k: string, v: unknown) => void kept.set(k, v),
      keys: () => [...kept.keys()],
    } as unknown as vscode.Memento;
    await new MigrationNotice(state).show("/x/old.me", 22);
    await new MigrationNotice(state).show("/x/other.me", 22);
    assert.strictEqual(messages.length, 1);
    assert.match(messages[0], /^old\.me looks written for a Meem before 0\.22\./);
    await new MigrationNotice(state).show("/x/older.me", 20);
    assert.strictEqual(messages.length, 2);
  });

  it("does not come for a file that is newer than the compiler", async function () {
    const api = await activate();
    await useCompiler(COMPILER);
    await api.language.ready;
    if (!COMPILER || hasIferr(api)) {
      this.skip(); // only with a compiler before 0.23
    }
    await api.migration.state.update(SHOWN, undefined);
    try {
      const { document } = await open(path.join(project({ "newer.me": main('n = parse("1", i64) iferr:', "    return", "print(n)") }), "newer.me"));
      await until("its error", () => errorsOf(document.uri).length > 0);
      await sleep(300);
      assert.deepStrictEqual(messages.filter((m) => m.startsWith("newer.me")), []);
      assert.ok(!api.migrator.isMarked(document.fileName));
    } finally {
      await useCompiler(undefined);
    }
  });

  it("comes for a file in the older syntax and not for a new one, and changes neither", async function () {
    const api = await activate();
    await useCompiler(COMPILER);
    await api.language.ready;
    if (!COMPILER || !api.language.project.builtin("swap")) {
      this.skip();
    }
    await api.migration.state.update(SHOWN, undefined);
    try {
      const fresh = main("a = dynlist(1)", "b = a", "print(a, b)");
      const old = main("ready = false", "if !ready:", "    print(1)");
      const dir = project({ "fresh.me": fresh, "old.me": old, "old2.me": old });
      const first = (await open(path.join(dir, "fresh.me"))).document;
      await until("its error", () => errorsOf(first.uri).length > 0);
      assert.strictEqual(messages.length, 0, "a mistake in the new syntax is not an old file");
      const second = (await open(path.join(dir, "old.me"))).document;
      await until("the message", () => messages.length > 0);
      const third = (await open(path.join(dir, "old2.me"))).document;
      await until("the error of the third", () => errorsOf(third.uri).length > 0);
      await sleep(300);
      assert.deepStrictEqual(messages.map((m) => m.split(" ")[0]), ["old.me"]);
      assert.ok(!second.isDirty && !third.isDirty);
      assert.strictEqual(fs.readFileSync(second.fileName, "utf8"), old);
    } finally {
      await useCompiler(undefined);
    }
  });
});

(COMPILER ? describe : describe.skip)("the examples", function () {
  this.timeout(60000);
  const folder = path.join(vscode.extensions.getExtension("meemlang.meem")!.extensionPath, "examples");
  for (const name of fs.readdirSync(folder).filter((f) => f.endsWith(".me"))) {
    it(`${name} is accepted by the compiler and calls no free`, async function () {
      const api = await activate();
      await useCompiler(COMPILER);
      await api.language.ready;
      const modern = hasIferr(api);
      await useCompiler(undefined);
      if (!modern) {
        this.skip();
      }
      const file = path.join(folder, name);
      assert.ok(!/\bfree\s*\(/.test(fs.readFileSync(file, "utf8")));
      assert.deepStrictEqual((await runCheck(COMPILER!, file)).diagnostics.map((d) => d.message), []);
    });
  }
});
