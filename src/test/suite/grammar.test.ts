import * as assert from "assert";
import { scopeOf, tokenize } from "../grammarHelper";

const SAMPLE = [
  "#!/usr/bin/env meem",
  "/// Adds two numbers.",
  "func add(a i64, b i64) i64:",
  "    return a + b",
  "",
  "/* a block /* nested */ still comment */",
  "struct Point:",
  "    x f64",
  "",
  "func main():",
  '    name str = "Meem\\n\\x41\\u0645"',
  "    c char = 'x'",
  "    total = add(0xFF, 0b1010) // trailing",
  "    ratio = 6.674e-11",
  "    if total >= 10 and name != nil:",
  "        print(len(name), true)",
  "    else:",
  "    loop i in range(0, 3):",
  "    marks = dynlist(17)",
  "    ages dynmap[str, i64] = dynmap()",
  "    swap(marks, 0, not_first)",
  "    if not ready:",
  "        عدد = 3",
].join("\n");

describe("grammar (generated from meem --list-keywords --json)", () => {
  let lines: Awaited<ReturnType<typeof tokenize>>;
  before(async () => {
    lines = await tokenize(SAMPLE);
  });

  const expect = (text: string, scope: string) =>
    it(`${JSON.stringify(text)} is ${scope}`, () => assert.strictEqual(scopeOf(lines, text), scope));

  expect("#!/usr/bin/env meem", "comment.line.shebang.meem");
  expect("/// Adds two numbers.", "comment.line.documentation.meem");
  expect("// trailing", "comment.line.double-slash.meem");
  expect(" nested ", "comment.block.meem");
  expect(" still comment ", "comment.block.meem");
  expect("func", "storage.type.function.meem");
  expect("add", "entity.name.function.meem");
  expect("struct", "storage.type.meem");
  expect("Point", "entity.name.type.meem");
  expect("return", "keyword.control.meem");
  expect("if", "keyword.control.meem");
  expect("else", "keyword.control.meem");
  expect("loop", "keyword.control.meem");
  expect("in", "keyword.control.meem");
  expect("and", "keyword.operator.logical.meem");
  expect("i64", "storage.type.primitive.meem");
  expect("f64", "storage.type.primitive.meem");
  expect("str", "storage.type.primitive.meem");
  expect("dynlist", "storage.type.primitive.meem");
  expect("dynmap", "storage.type.primitive.meem");
  expect("not", "keyword.operator.logical.meem");
  expect("swap", "support.function.builtin.meem");
  expect("nil", "constant.language.meem");
  expect("true", "constant.language.meem");
  expect("print", "support.function.builtin.meem");
  expect("len", "support.function.builtin.meem");
  expect("Meem", "string.quoted.double.meem");
  expect("\\n", "constant.character.escape.meem");
  expect("\\x41", "constant.character.escape.meem");
  expect("\\u0645", "constant.character.escape.meem");
  expect("'x'", "string.quoted.single.meem");
  expect("0xFF", "constant.numeric.hex.meem");
  expect("0b1010", "constant.numeric.binary.meem");
  expect("6.674e-11", "constant.numeric.float.meem");
  expect("10", "constant.numeric.integer.meem");
  expect(">=", "keyword.operator.comparison.meem");

  it("an Arabic name is not split into a keyword", () => {
    const last = lines[lines.length - 1];
    const name = last.find((t) => t.text.includes("عدد"));
    assert.ok(name && name.scopes.length === 1, JSON.stringify(last));
  });

  it("the loops removed in 0.20 (for, while) are not keywords", async () => {
    for (const word of ["for", "while"]) {
      const [line] = await tokenize(`${word} x`);
      assert.ok(line.every((t) => t.scopes.length === 1), JSON.stringify(line));
    }
  });

  it("the '!' removed in 0.22 is not an operator, and '!=' is", async () => {
    const [line] = await tokenize("!a != b");
    assert.deepStrictEqual(line.map((t) => [t.text, t.scopes.length > 1]).filter(([, scoped]) => scoped), [["!=", true]]);
  });

  it("a keyword inside a longer name is not highlighted", async () => {
    const [line] = await tokenize("format_if = iffy + return_value");
    for (const t of line) {
      assert.ok(!t.scopes.some((s) => s.startsWith("keyword.control")), `${t.text}: ${t.scopes.join(" ")}`);
    }
  });

  it("the words of 0.23, and `err` only in the block of an `iferr`", async () => {
    const source = [
      "pub func load(folder, name str) (str, error?):",
      "    err_count = err",
      "    text = try fs.read_file(name) // iferr",
      "    n = parse(text, i64) iferr:",
      "        if n > 1:",
      "            print(message(err), errno(err))",
      "",
      "        n = other.err + my_err",
      "        return error.Bad(\"line \" + str(n))",
      "    err = private + from + with",
      "    return err",
      "func after():",
    ].join("\n");
    const got = await tokenize(source);
    const scope = (row: number, text: string) => got[row].find((t) => t.text.trim() === text)?.scopes.filter((s) => !s.startsWith("meta.")).pop();
    assert.strictEqual(scope(0, "pub"), "storage.modifier.meem");
    assert.strictEqual(scope(0, "load"), "entity.name.function.meem");
    assert.strictEqual(scope(2, "try"), "keyword.control.meem");
    assert.strictEqual(scope(3, "iferr"), "keyword.control.meem");
    assert.strictEqual(scope(3, "i64"), "storage.type.primitive.meem");
    const err = got.map((line) => line.filter((t) => t.scopes.includes("variable.language.error.meem")).length);
    assert.deepStrictEqual(err, [0, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0]);
    assert.ok(got[9].every((t) => !t.scopes.some((x) => /keyword\.control|storage/.test(x))), "private, from and with are names now");
    assert.ok(got[11].every((t) => !t.scopes.some((x) => x.startsWith("meta."))), "the block has ended");
  });

  it("the forms of 0.24: two names in a `loop`, a part of a list, and an array with no value", async () => {
    const got = await tokenize(["func f():", "    loop k, v in m:", "        print(q[a:b], q[1:])", "    counts array[i64, 256]", "    reserve(q, 9)", "    loop w in q[1:]:"].join("\n"));
    const scope = (row: number, text: string) => got[row].find((t) => t.text.trim() === text)?.scopes.pop();
    assert.strictEqual(scope(1, "loop"), "keyword.control.meem");
    assert.strictEqual(scope(1, "in"), "keyword.control.meem");
    assert.strictEqual(scope(2, "1"), "constant.numeric.integer.meem");
    assert.strictEqual(scope(3, "array"), "storage.type.primitive.meem");
    assert.strictEqual(scope(3, "i64"), "storage.type.primitive.meem");
    assert.strictEqual(scope(3, "256"), "constant.numeric.integer.meem");
    assert.strictEqual(scope(4, "reserve"), "support.function.builtin.meem");
    assert.strictEqual(scope(5, "in"), "keyword.control.meem");
  });
  it("`take` is a word before the type of a parameter, and a name anywhere else", async () => {
    // Each `take` that is coloured as a word is put in « » here, and the rest is left as it is.
    const check = async (marked: string) => {
      const got = (await tokenize(marked.replace(/[«»]/g, ""))).map((l) => l.map((t) => (t.scopes[t.scopes.length - 1] === "storage.modifier.meem" && t.text === "take" ? `«${t.text}»` : t.text)).join(""));
      assert.strictEqual(got.join("\n"), marked);
    };
    await check("func add(units &dynlist[Unit], unit «take» Unit):");
    await check("func add[T](a, b «take» T, c «take» (i64, str), q «take» list[T]) T:");
    await check("func add(\n    units &dynlist[Unit], // all\n    unit «take» Unit\n) i64:\n    take take");
    await check("func take(take i64, b take) i64:\n    take(take)");
    await check("func f(take «take» take, b func(i64) take):");
    await check("struct take:\n    take i64\nfunc f():\n    take = 1\n    return take (3)\n    print(x, take (1), q.take)\n    if not take and take > 1:");
    // While the bracket is still open, what is below keeps its colours.
    await check("func f(a «take» Unit\nfunc g(b i64):\n    x take Unit");
    await check("func f(a [i64\npub func g(b «take» T):\n    x take Unit");
    const inside = (await tokenize("func add(units &dynlist[Unit], n i64 /* ) */, s str) i64:"))[0];
    assert.strictEqual(inside.find((t) => t.text === "add")?.scopes.pop(), "entity.name.function.meem");
    assert.strictEqual(inside.find((t) => t.text === "dynlist")?.scopes.pop(), "storage.type.primitive.meem");
    assert.strictEqual(inside.find((t) => t.text === "str")?.scopes.pop(), "storage.type.primitive.meem");
  });
});
