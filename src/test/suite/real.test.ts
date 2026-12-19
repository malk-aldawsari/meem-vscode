// End-to-end against the real GitHub release. Runs only with MEEM_TEST_REAL=1
// (it downloads ~50 MB). With MEEM_SCREENSHOT_DIR set, it also saves screenshots.
import * as assert from "assert";
import * as vscode from "vscode";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { execFileSync } from "child_process";
import type { MeemApi } from "../../extension";

const enabled = process.env.MEEM_TEST_REAL === "1";
const shots = process.env.MEEM_SCREENSHOT_DIR;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForFile(file: string, timeoutMs = 90000): Promise<string> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (fs.existsSync(file)) {
      await sleep(300);
      return fs.readFileSync(file, "utf8");
    }
    await sleep(300);
  }
  throw new Error(`timed out waiting for ${file}`);
}

async function tidy(): Promise<void> {
  for (const c of ["workbench.action.closeAuxiliaryBar", "notifications.clearAll", "workbench.action.terminal.clear"]) {
    try {
      await vscode.commands.executeCommand(c);
    } catch {
      // not in every VS Code version
    }
  }
}

function screenshot(name: string): void {
  if (!shots) {
    return;
  }
  fs.mkdirSync(shots, { recursive: true });
  execFileSync("import", ["-window", "root", path.join(shots, name)]);
}

const PROGRAM = `/// Greets in two languages and writes a file the test can read.
import fs

struct Greeting:
    text str
    times i64

func main() void:
    greetings list[Greeting] = [Greeting("Hello", 1), Greeting("مرحبا", 2)]
    closure free(greetings)
    for g in greetings:
        for i in range(0, g.times):
            print(g.text, ", Meem!")
    /* write a marker for the test */
    err = fs.write_file("result.txt", "ran ok")
    if err != nil:
        print("could not write: ", err)

// Meem 0.19 runs top-level code; main() is called here.
main()
`;

(enabled ? describe : describe.skip)("real compiler release (network)", function () {
  this.timeout(600000);
  let api: MeemApi;
  let dir: string;

  before(async () => {
    delete process.env.MEEM_VSCODE_RELEASES_API;
    api = (await vscode.extensions.getExtension<MeemApi>("meemlang.meem")!.activate()) as MeemApi;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "meem-real-"));
  });

  it("downloads, verifies and installs the latest release from GitHub", async () => {
    const compiler = await api.compilers.install();
    assert.ok(compiler, "installed");
    const out = execFileSync(compiler.path, ["--version", "--json"], { encoding: "utf8" });
    assert.strictEqual(JSON.parse(out).version, api.compilers.installed()?.version);
  });

  it("▶ runs a real program in the terminal", async () => {
    const file = path.join(dir, "greet.me");
    fs.writeFileSync(file, PROGRAM);
    // Check the program with the compiler first, so a language change shows up clearly here.
    const exe = api.compilers.installed()!.executable;
    execFileSync(exe, ["--check", file], { encoding: "utf8" });
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    const editor = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file));
    editor.selection = new vscode.Selection(0, 0, 0, 0);
    await tidy();
    await vscode.commands.executeCommand("meem.run");
    assert.strictEqual(await waitForFile(path.join(dir, "result.txt")), "ran ok");
    await sleep(1500);
    await vscode.commands.executeCommand("notifications.clearAll");
    screenshot("run.png");
  });

  it("builds a standalone executable", async () => {
    await tidy();
    await vscode.commands.executeCommand("meem.build");
    const bin = path.join(dir, "greet");
    await waitForFile(bin, 180000);
    // wait until the linker is done writing
    let size = -1;
    for (let i = 0; i < 60 && size !== fs.statSync(bin).size; i++) {
      size = fs.statSync(bin).size;
      await sleep(1000);
    }
    fs.rmSync(path.join(dir, "result.txt"));
    const out = execFileSync(bin, { cwd: dir, encoding: "utf8" });
    assert.match(out, /Hello, Meem!/);
    assert.match(out, /مرحبا, Meem!/);
    await sleep(1000);
    await vscode.commands.executeCommand("notifications.clearAll");
    screenshot("build.png");
  });
});
