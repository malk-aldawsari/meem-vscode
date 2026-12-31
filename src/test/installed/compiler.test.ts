// A real compiler, installed by an earlier version of the extension, is updated from
// GitHub when the editor starts, while a program runs with it: by itself to what breaks no
// programs, and to the latest release when the user says so.
import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { execFileSync, spawn } from "child_process";
import { compareVersions, parseVersion } from "../../commandLine";
import { activate, open, sleep, until } from "../helpers";

const shots = process.env.MEEM_SCREENSHOT_DIR;

describe("the compiler's update at the start of the editor, from GitHub", function () {
  this.timeout(300000);

  it("replaces the old version, after a question when programs may break, and a program that runs with it goes on", async () => {
    const root = path.join(process.env.MEEM_TEST_EXTENSIONS!, "..", "user", "User", "globalStorage", "meemlang.meem", "compiler");
    const state = () => JSON.parse(fs.readFileSync(path.join(root, "installed.json"), "utf8")) as { version: string; dir: string; executable: string };
    const old = state();
    const oldVersion = parseVersion(old.version)!;
    const workspace = vscode.workspace.workspaceFolders![0].uri.fsPath;

    // A program that waits for a file, started before the extension.
    const slow = path.join(workspace, "slow.me");
    const gate = path.join(workspace, "gate");
    const started = path.join(workspace, "started");
    [gate, started].forEach((f) => fs.rmSync(f, { force: true })); // of the version tried before this one
    const loops = oldVersion.minor >= 20; // and `func main`
    const lines = [`_ = fs.write_file("${started}", "1")`, `${loops ? "loop" : "while"} ${oldVersion.minor >= 22 ? "not " : "!"}fs.file_exists("${gate}"):`, "    os.sleep(100)", `print("went on")`];
    fs.writeFileSync(slow, `import fs\nimport os\n\n${loops ? "func main():\n" : ""}${lines.map((l) => `${loops ? "    " : ""}${l}\n`).join("")}`);
    const program = spawn(old.executable, loops ? ["run", slow] : [slow], { stdio: "pipe" });
    let out = "";
    program.stdout.on("data", (d) => (out += d));
    program.stderr.on("data", (d) => (out += d));
    const ended = new Promise<number | null>((r) => program.once("exit", r));
    await until("the program to start", () => fs.existsSync(started) || program.exitCode !== null, 60000);
    assert.strictEqual(program.exitCode, null, out);

    const file = path.join(workspace, "hello.me");
    fs.writeFileSync(file, 'func main():\n    q = dynlist(41)\n    append(q, 1)\n    print("hello", q[0] + q[1])\n');
    await open(file);
    const api = await activate();
    const waiting = await until("the question", () => api.compilerUpdater.waiting(), 240000);
    await until("the safe release before it", () => !api.compilers.updating && !(api.compilerUpdater as unknown as { busy: boolean }).busy, 240000);
    const safe = state();
    console.log(`      ${old.version} -> ${safe.version} by itself; ${waiting} waits`);
    assert.strictEqual(parseVersion(safe.version)!.minor, oldVersion.minor);
    await until("the status bar to offer it", () => api.status.item.text === `Meem ${safe.version} $(arrow-circle-up)`);
    if (shots) {
      await sleep(1500);
      fs.mkdirSync(shots, { recursive: true });
      execFileSync("import", ["-window", "root", path.join(shots, `question-from-${old.version}.png`)]);
    }
    assert.strictEqual(state().version, safe.version, "nothing more without an answer");
    if (oldVersion.minor === 22) {
      // Not now: the installed one goes on working, and the status bar has the update for later.
      await vscode.commands.executeCommand("notifications.clearAll");
      await sleep(2000);
      assert.strictEqual(state().version, safe.version);
      assert.strictEqual(execFileSync((await api.compilers.resolve(true))!.path, ["run", file], { encoding: "utf8" }).trim(), "hello 42");
      assert.strictEqual(api.compilerUpdater.waiting(), waiting);
      void vscode.commands.executeCommand(api.status.item.command as string);
    } else if (safe.version === old.version) {
      // The question is the only message. One press, and time to see what it did: the next button is "Cancel".
      const began = () => api.compilers.updating !== undefined || state().version !== old.version;
      for (let i = 0; i < 8 && !began(); i++) {
        await vscode.commands.executeCommand("notification.acceptPrimaryAction");
        await until("the download", began, 4000).catch(() => undefined);
      }
      assert.ok(began(), "the download began after Update was pressed");
    } else {
      void vscode.commands.executeCommand(api.status.item.command as string); // later, from the status bar
    }
    const updated = await until("the update", () => (state().version === waiting ? state() : undefined), 240000);
    console.log(`      ${safe.version} -> ${updated.version}`);
    assert.ok(compareVersions(parseVersion(updated.version)!, oldVersion) > 0);
    assert.strictEqual(JSON.parse(execFileSync(updated.executable, ["--version", "--json"], { encoding: "utf8" })).version, updated.version);
    assert.strictEqual(execFileSync(updated.executable, ["run", file], { encoding: "utf8" }).trim(), "hello 42");
    await until("the status bar", () => api.status.item.text === `Meem ${updated.version}`);
    // The older one may have found errors in what only the new one understands.
    await until("the open file to be checked again", () => vscode.languages.getDiagnostics(vscode.Uri.file(file)).length === 0);
    if (shots) {
      await sleep(1500);
      fs.mkdirSync(shots, { recursive: true });
      execFileSync("import", ["-window", "root", path.join(shots, `compiler-from-${old.version}.png`)]);
    }

    // An hour later the program still runs, so the old version is still there.
    await api.compilers.sweep(Date.now() + 60 * 60 * 1000);
    assert.ok(fs.existsSync(old.executable));
    fs.writeFileSync(gate, "");
    assert.strictEqual(await ended, 0, out);
    assert.match(out, /went on/);
    await api.compilers.sweep(Date.now() + 60 * 60 * 1000);
    assert.ok(!fs.existsSync(old.dir), "the old version goes when nothing runs it");
    assert.ok(fs.existsSync(updated.executable));
  });
});
