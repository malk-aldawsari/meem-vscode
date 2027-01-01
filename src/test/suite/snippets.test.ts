import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { COMPILER, activate, at, closeAll, open, project, replaceAll, useCompiler } from "../helpers";
import { runCheck } from "../../check";

interface Snippet {
  prefix: string | string[];
  body: string[];
}

// Where each one goes in a program that has what its placeholders name.
const PROGRAMS: Record<string, string> = {
  "Main function": "HERE\n",
  Function: "HERE\n\nfunc main():\n    print(name(1))\n",
  "Loop over items": "func main():\n    items = [1, 2]\n    HERE\n",
  "Loop over a range": "func main():\n    HERE\n",
  "Loop over a map": "func main():\n    table = {\"a\": 1}\n    HERE\n",
  "Loop over items and their places": "func main():\n    items = [1, 2]\n    HERE\n",
  "Find by a handle": "import collections\n\nfunc main():\n    units = collections.Slots[str]()\n    handle = collections.slot_add(&units, \"a\")\n    HERE\n",
  "Loop while a condition holds": "func main():\n    condition = true\n    HERE\n",
  "Handle an error": "func main():\n    HERE\n    print(value)\n",
  "Pass an error on": "func load() error?:\n    HERE\n    print(value)\n\nfunc main():\n    load() iferr:\n        print(err)\n",
  "Function that may fail": "HERE\n\nfunc main():\n    check(1) iferr:\n        print(err)\n",
  "Public function": "HERE\n\nfunc main():\n    print(name(1))\n",
  Struct: "HERE\n\nfunc main():\n    print(Name(1))\n",
  "List that changes": "func main():\n    HERE\n    print(items)\n",
  "Map that changes": "func main():\n    HERE\n    print(table)\n",
  Danger: "func main():\n    HERE\n",
  Match: "func main():\n    value = 1\n    HERE\n",
};

describe("snippets", function () {
  this.timeout(60000);
  let snippets: Record<string, Snippet>;

  before(async () => {
    await activate();
    await useCompiler(COMPILER);
    const root = vscode.extensions.getExtension("meemlang.meem")!.extensionPath;
    snippets = JSON.parse(fs.readFileSync(path.join(root, "snippets", "meem.json"), "utf8"));
  });
  after(async () => {
    await closeAll();
    await useCompiler(undefined);
  });

  it("every snippet is tried below", () => {
    assert.deepStrictEqual(Object.keys(snippets).sort(), Object.keys(PROGRAMS).sort());
  });

  for (const [name, program] of Object.entries(PROGRAMS)) {
    it(`"${name}" gives code the compiler accepts, at its own indentation`, async function () {
      const file = path.join(project({ "s.me": program }), "s.me");
      const editor = await open(file);
      const start = at(editor.document, "HERE");
      const where = new vscode.Range(start, start.translate(0, 4));
      await editor.insertSnippet(new vscode.SnippetString(snippets[name].body.join("\n")), where);
      assert.ok(!editor.document.getText().includes("HERE"));
      await editor.document.save();
      const { language } = await activate();
      await language.ready;
      const has = (word: string) => language.project.info.keywords.some((k) => k.word === word);
      const since24 = name === "Loop over a map" && !language.project.info.features.includes("map-loop-value");
      const since25 = /places$|handle$/.test(name) && !language.project.info.features.includes("take-parameter");
      const needs = name.endsWith("that changes") ? "dynlist" : /error|may fail$|^Public/.test(name) ? "iferr" : "func";
      if (!COMPILER || !has(needs) || since24 || since25) {
        this.skip(); // dynlist and dynmap came with 0.22, iferr, try and pub with 0.23, and a loop over keys and values with 0.24, and over places with 0.25
      }
      const result = await runCheck(COMPILER, file);
      assert.deepStrictEqual(result.diagnostics.map((d) => d.message), [], editor.document.getText());
    });
  }

  it("are offered by their prefixes and inserted with Tab stops", async () => {
    const editor = await open(path.join(project({ "t.me": "" }), "t.me"));
    for (const [prefix, expected] of [
      ["main", "func main():\n    "],
      ["loop", "loop item in items:\n    "],
      ["loop k, v", "loop k, v in table:\n    print(k, v)"],
      ["loop i, x", "loop i, x in items:\n    print(i, x)"],
      ["slot_find", "place = collections.slot_find(units, handle)\nif place != nil:\n    print(units.items[place])"],
      ["iferr", 'value = parse("42", i64) iferr:\n    print(err)\n    return'],
      ["try", 'value = try parse("42", i64)'],
      ["func error", "func check(n i64) error?:\n    if n < 0:\n        return error.InvalidFormat("],
      ["pub func", "pub func name(x i64) i64:\n    return x"],
      ["struct", "struct Name:\n    field i64"],
      ["dynlist", "items = dynlist[str]()\nappend(items, \"one\")"],
      ["dynmap", "table = dynmap[str, i64]()\ntable[\"one\"] = 1"],
      ["danger", "danger:\n    memory = arena(default)\n    closure reset(memory)\n    "],
      ["match", "match value:\n    case 1:\n        "],
    ]) {
      await replaceAll(editor, prefix);
      const end = editor.document.lineAt(0).range.end;
      editor.selection = new vscode.Selection(end, end);
      const list = await vscode.commands.executeCommand<vscode.CompletionList>("vscode.executeCompletionItemProvider", editor.document.uri, end);
      const found = list.items.filter((i) => i.kind === vscode.CompletionItemKind.Snippet);
      const names = found.map((i) => (typeof i.label === "string" ? i.label : i.label.label));
      assert.ok(names.includes(prefix), `${prefix} is offered: ${names.join()}`);
      await vscode.commands.executeCommand("editor.action.insertSnippet", {
        name: Object.keys(snippets).find((k) => [snippets[k].prefix].flat().includes(prefix)),
        langId: "meem",
      });
      assert.ok(editor.document.getText().includes(expected), JSON.stringify(editor.document.getText()));
      await vscode.commands.executeCommand("leaveSnippet");
    }
    await vscode.commands.executeCommand("workbench.action.files.revert");
  });
});
