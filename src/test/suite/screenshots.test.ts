// Pictures for the README. Runs only with MEEM_SCREENSHOT_DIR and a compiler.
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { execFileSync } from "child_process";
import { COMPILER, activate, at, closeAll, open, project, sleep, until, useCompiler } from "../helpers";

const shots = process.env.MEEM_SCREENSHOT_DIR;

const SHAPES = `/// A point on the plane.
pub struct Point:
    x f64
    y f64

/// The square of the distance between two points.
/// Always zero or more.
pub func distance(a, b Point) f64:
    dx = a.x - b.x
    dy = a.y - b.y
    return (dx * dx + dy * dy)
`;

const MAIN = `import fs
import math
import shapes

func report(path str) error?:
    text = try fs.read_file(path)
    print(text, len(text))

func main():
    start = shapes.Point(0.0, 0.0)
    goal = shapes.Point(3.0, 4.0)
    print("distance:", math.sqrt(shapes.distance(start, goal)))
    report("notes.txt") iferr:
        print("no notes:", err)
`;

const HELLO = `import fs

struct Greeting:
    text str
    times i64

func main():
    greetings = [Greeting("Hello", 1), Greeting("Welcome", 2)]
    loop g in greetings:
        loop i in range(0, g.times):
            print(g.text + ", Meem!")
    fs.write_file("done.txt", "ok") iferr:
        print("could not write:", err)
`;

(shots && COMPILER ? describe : describe.skip)("screenshots", function () {
  this.timeout(90000);
  let editor: vscode.TextEditor;
  let main: string;
  // Readable at the size of a web page, and without what is not about Meem.
  const look: Record<string, unknown> = {
    "workbench.colorTheme": "Default Dark Modern",
    "window.zoomLevel": 1,
    "window.title": "${activeEditorShort} — Visual Studio Code",
    "window.commandCenter": false,
    "workbench.layoutControl.enabled": false,
    "chat.disableAIFeatures": true,
    "editor.minimap.enabled": false,
    "terminal.integrated.shellIntegration.decorationsEnabled": "never",
    "extensions.ignoreRecommendations": true,
    "terminal.integrated.env.linux": { PROMPT_COMMAND: "PS1='$ '" },
  };
  const dress = async (on: boolean) => {
    for (const [key, value] of Object.entries(look)) {
      const config = vscode.workspace.getConfiguration();
      if (config.inspect(key)?.defaultValue !== undefined) {
        await config.update(key, on ? value : undefined, vscode.ConfigurationTarget.Global);
      }
    }
  };
  const mouse = (...args: (string | number)[]) => execFileSync("xdotool", args.map(String));

  const take = async (name: string) => {
    await sleep(1200);
    fs.mkdirSync(shots!, { recursive: true });
    // Without the title bar, which says "Extension Development Host" here.
    execFileSync("import", ["-window", "root", "-crop", "1440x859+0+41", "+repage", "-strip", path.join(shots!, name)]);
  };
  const cursor = (p: vscode.Position) => {
    editor.selection = new vscode.Selection(p, p);
  };

  before(async () => {
    const api = await activate();
    await useCompiler(COMPILER);
    await api.language.ready;
    await dress(true);
    const dir = project({ "main.me": MAIN, "shapes.me": SHAPES });
    for (const c of ["workbench.action.closeAllEditors", "workbench.action.closeAuxiliaryBar", "workbench.action.closePanel", "workbench.action.closeSidebar", "notifications.clearAll"]) {
      await Promise.resolve(vscode.commands.executeCommand(c)).catch(() => undefined);
    }
    main = dir;
    editor = await open(path.join(dir, "main.me"));
  });
  after(async () => {
    await closeAll();
    await dress(false);
    await useCompiler(undefined);
  });

  it("Install from VSIX in the Extensions view", async () => {
    await vscode.commands.executeCommand("workbench.extensions.search", "@installed ");
    await sleep(2500);
    mouse("mousemove", 404, 62, "click", 1); // the "…" of the view
    await sleep(700);
    mouse("mousemove", 494, 316); // "Install from VSIX…"
    await take("install-vsix.png");
    mouse("key", "Escape");
    await vscode.commands.executeCommand("workbench.action.closeSidebar");
  });

  it("▶ and the program's output", async () => {
    const dir = path.join(os.tmpdir(), "hello");
    fs.mkdirSync(dir);
    fs.symlinkSync(COMPILER!, path.join(dir, "meem"));
    await useCompiler(path.join(dir, "meem"));
    fs.writeFileSync(path.join(dir, "hello.me"), HELLO);
    editor = await open(path.join(dir, "hello.me"));
    // The first run opens the terminal, which shows a command typed before its shell is ready twice.
    for (const _ of [1, 2]) {
      await vscode.commands.executeCommand("workbench.action.terminal.clear");
      await vscode.commands.executeCommand("meem.run");
      await until("the program to end", () => fs.existsSync(path.join(dir, "done.txt")), 60000);
      await sleep(1000);
      fs.rmSync(path.join(dir, "done.txt"));
    }
    cursor(new vscode.Position(0, 0));
    await sleep(800);
    await take("run.png");
    await vscode.commands.executeCommand("workbench.action.closePanel");
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
    editor = await open(path.join(main, "main.me"));
    await useCompiler(COMPILER);
    fs.rmSync(dir, { recursive: true });
  });

  it("completion", async () => {
    const p = at(editor.document, "len(text))\n", 0, 11);
    await editor.edit((e) => e.insert(p, "    fs.\n"));
    cursor(p.translate(0, 7));
    await vscode.commands.executeCommand("editor.action.triggerSuggest");
    await sleep(1500);
    await vscode.commands.executeCommand("toggleSuggestionDetails");
    await take("completion.png");
    await vscode.commands.executeCommand("hideSuggestWidget");
    await vscode.commands.executeCommand("undo");
  });

  it("signature help", async () => {
    cursor(at(editor.document, "distance(start, goal", 0, 16));
    await vscode.commands.executeCommand("editor.action.triggerParameterHints");
    await take("signature.png");
    await vscode.commands.executeCommand("closeParameterHints");
  });

  it("hover", async () => {
    cursor(at(editor.document, "distance(start", 0, 2));
    await vscode.commands.executeCommand("editor.action.showHover");
    await take("hover.png");
  });

  it("errors", async () => {
    const bad = at(editor.document, "start, goal", 0, 7);
    await editor.edit((e) => e.replace(new vscode.Range(bad, bad.translate(0, 4)), "gaol"));
    await editor.document.save();
    await until("the error", () => vscode.languages.getDiagnostics(editor.document.uri).length > 0);
    cursor(bad.translate(0, 1));
    await vscode.commands.executeCommand("workbench.actions.view.problems");
    await vscode.commands.executeCommand("workbench.action.focusActiveEditorGroup");
    await Promise.resolve(vscode.commands.executeCommand("editor.action.hideHover")).catch(() => undefined);
    await sleep(500);
    await vscode.commands.executeCommand("editor.action.showHover");
    await take("errors.png");
  });

  it("Migrate this file", async () => {
    const api = await activate();
    const old = "import fs\n\nfunc main():\n    text, err = fs.read_file(\"notes.txt\")\n    if err != nil:\n        print(\"no notes:\", err)\n        return\n    print(len(text))\n";
    fs.writeFileSync(path.join(main, "notes.me"), old);
    const { document } = await open(path.join(main, "notes.me"));
    await until("the button", () => api.migrator.isMarked(document.fileName));
    await sleep(500);
    await vscode.commands.executeCommand("notifications.clearAll");
    await vscode.commands.executeCommand("workbench.action.closePanel");
    mouse("mousemove", 1304, 56); // the button, with its name
    await sleep(1500);
    await take("migrate.png");
  });
});
