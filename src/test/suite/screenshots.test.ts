// Pictures for the README. Runs only with MEEM_SCREENSHOT_DIR and a compiler.
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { execFileSync } from "child_process";
import { COMPILER, activate, at, closeAll, open, project, sleep, until, useCompiler } from "../helpers";

const shots = process.env.MEEM_SCREENSHOT_DIR;

const SHAPES = `/// A point on the plane.
struct Point:
    x f64
    y f64

/// The square of the distance between two points.
/// Always zero or more.
func distance(a Point, b Point) f64:
    dx = a.x - b.x
    dy = a.y - b.y
    return (dx * dx + dy * dy)
`;

const MAIN = `import fs
import math
import shapes

func report(path str) error?:
    text, err = fs.read_file(path)
    if err != nil:
        return err
    print(text, " ", len(text))
    return nil

func main():
    start = shapes.Point(0.0, 0.0)
    goal = shapes.Point(3.0, 4.0)
    print("distance: ", math.sqrt(shapes.distance(start, goal)))
    err = report("notes.txt")
    if err != nil:
        print("no notes: ", err)
`;

(shots && COMPILER ? describe : describe.skip)("screenshots", function () {
  this.timeout(90000);
  let editor: vscode.TextEditor;

  const take = async (name: string) => {
    await sleep(1200);
    fs.mkdirSync(shots!, { recursive: true });
    execFileSync("import", ["-window", "root", path.join(shots!, name)]);
  };
  const cursor = (p: vscode.Position) => {
    editor.selection = new vscode.Selection(p, p);
  };

  before(async () => {
    const api = await activate();
    await useCompiler(COMPILER);
    await api.language.ready;
    const dir = project({ "main.me": MAIN, "shapes.me": SHAPES });
    for (const c of ["workbench.action.closeAllEditors", "workbench.action.closeAuxiliaryBar", "workbench.action.closePanel", "workbench.action.closeSidebar", "notifications.clearAll"]) {
      await Promise.resolve(vscode.commands.executeCommand(c)).catch(() => undefined);
    }
    editor = await open(path.join(dir, "main.me"));
  });
  after(async () => {
    await closeAll();
    await useCompiler(undefined);
  });

  it("completion", async () => {
    const p = at(editor.document, "    return nil", 0, 0);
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
});
