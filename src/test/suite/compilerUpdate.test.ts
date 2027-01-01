// The compiler's own updates, from a local release server. The real ones, from
// GitHub, are in ../installed/compiler.test.ts.
import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { ChildProcess, execFileSync, spawn } from "child_process";
import type { MeemApi } from "../../extension";
import { FakeReleases } from "../fakeReleases";
import { fixesSafety, marked, plan, Published } from "../../breaking";
import { parseVersion } from "../../commandLine";
import { BusyError, exclusively, freshFolder, inUse, sweep } from "../../compilerFiles";
import { activate, closeAll, open, project, until, useCompiler } from "../helpers";

const HOUR = 60 * 60 * 1000;

describe("the compiler's updates", function () {
  this.timeout(60000);
  let api: MeemApi;
  let tmp: string;
  let fake: FakeReleases;
  let root: string;
  let day = Date.now();
  let running: ChildProcess | undefined;
  /** Every message shown, and what is pressed on the next one. */
  let messages: string[] = [];
  let answer: string | undefined;
  const { showInformationMessage, showWarningMessage, showErrorMessage } = vscode.window;
  const config = () => vscode.workspace.getConfiguration("meem");
  const nextDay = () => api.compilerUpdater.check((day += 25 * HOUR));
  const version = () => api.compilers.installed()?.version;

  before(async () => {
    api = await activate();
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "meem-update-test-"));
    fake = new FakeReleases(tmp, path.join(tmp, "calls.log"));
    await fake.start();
    process.env.MEEM_VSCODE_RELEASES_API = `${fake.url}/releases/latest`;
    root = api.compilers.root;
    fs.rmSync(root, { recursive: true, force: true });
    for (const kind of ["showInformationMessage", "showWarningMessage", "showErrorMessage"] as const) {
      (vscode.window as any)[kind] = async (text: string, ...items: string[]) => {
        messages.push([text, ...items.filter((i) => typeof i === "string")].join(" | "));
        const pressed = answer;
        answer = undefined;
        return pressed;
      };
    }
  });
  beforeEach(async () => {
    // Every test starts with 0.19.2 installed, and a day since the last check.
    fs.rmSync(root, { recursive: true, force: true });
    fake.cut = false;
    fake.clear();
    fake.build("0.19.2");
    assert.ok(await api.compilers.install());
    fake.build("0.19.5");
    fake.requests = [];
    messages = [];
  });
  afterEach(async () => {
    running?.kill();
    running = undefined;
    await config().update("autoUpdateCompiler", undefined, vscode.ConfigurationTarget.Global);
    await useCompiler(undefined);
  });
  after(async () => {
    Object.assign(vscode.window, { showInformationMessage, showWarningMessage, showErrorMessage });
    fake.stop();
    delete process.env.MEEM_VSCODE_RELEASES_API;
    fs.rmSync(root, { recursive: true, force: true });
    await closeAll();
  });

  it("installs a newer release without a question, and says so once with What's new", async () => {
    await nextDay();
    assert.strictEqual(version(), "0.19.5");
    assert.strictEqual((await api.compilers.resolve(true))?.version?.raw, "0.19.5");
    assert.deepStrictEqual(messages, ["Meem updated to 0.19.5 | What's new"]);
    await nextDay();
    assert.strictEqual(messages.length, 1);
  });

  it("What's new opens the page of the release", async () => {
    const opened: string[] = [];
    const { openExternal } = vscode.env;
    Object.defineProperty(vscode.env, "openExternal", { configurable: true, writable: true, value: async (u: vscode.Uri) => opened.push(u.toString()) });
    try {
      answer = "What's new";
      await nextDay();
      await until("the page", () => opened.length > 0);
      assert.deepStrictEqual(opened, ["https://github.com/Malk-Aldawsari/meem-compiler/releases/tag/v0.19.5"]);
    } finally {
      Object.defineProperty(vscode.env, "openExternal", { configurable: true, writable: true, value: openExternal });
    }
  });

  it("asks GitHub once a day at most", async () => {
    fake.build("0.19.2");
    await nextDay();
    assert.deepStrictEqual(fake.requests, ["/releases/latest"]);
    await api.compilerUpdater.check(day + 23 * HOUR);
    assert.deepStrictEqual(fake.requests, ["/releases/latest"]);
    await nextDay();
    assert.strictEqual(fake.requests.length, 2);
    assert.deepStrictEqual(messages, []);
  });

  it("never goes back to an older release", async () => {
    fake.build("0.19.1");
    await nextDay();
    assert.strictEqual(version(), "0.19.2");
    assert.deepStrictEqual(messages, []);
  });

  it("does nothing when meem.autoUpdateCompiler is off", async () => {
    await config().update("autoUpdateCompiler", false, vscode.ConfigurationTarget.Global);
    await nextDay();
    assert.deepStrictEqual(fake.requests, []);
    assert.strictEqual(version(), "0.19.2");
  });

  const failures: [string, () => void | (() => void)][] = [
    ["the sha256 does not match", () => void (fake.digest = "0".repeat(64))],
    ["the connection breaks in the middle", () => void (fake.cut = true)],
    ["the new compiler fails its self-check", () => fake.build("0.19.5", 1)],
    [
      "there is no network",
      () => {
        process.env.MEEM_VSCODE_RELEASES_API = "http://127.0.0.1:9/releases/latest";
        return () => void (process.env.MEEM_VSCODE_RELEASES_API = `${fake.url}/releases/latest`);
      },
    ],
  ];
  for (const [what, arrange] of failures) {
    it(`stays on the old one, with no message, when ${what}`, async () => {
      const before = api.compilers.installed()!;
      const undo = arrange();
      try {
        await nextDay();
      } finally {
        undo?.();
      }
      assert.deepStrictEqual(api.compilers.installed(), before);
      assert.ok(fs.existsSync(before.executable));
      assert.deepStrictEqual(messages, []);
      assert.deepStrictEqual(fs.readdirSync(root).sort(), ["0.19.2", "installed.json", "update-check.json"], "nothing is left behind");
    });
  }

  it("keeps the old version while a program runs from it, and removes it after", async () => {
    const old = api.compilers.installed()!;
    const program = path.join(old.dir, "program");
    fs.copyFileSync("/bin/sleep", program);
    fs.chmodSync(program, 0o755);
    running = spawn(program, ["300"]);
    await until("it to start", () => inUse(old.dir));
    await nextDay(); // days later, by its clock
    assert.strictEqual(version(), "0.19.5");
    await api.compilers.sweep(day);
    assert.strictEqual(running.exitCode, null);
    assert.ok(fs.existsSync(program), "still there while it runs");
    const ended = new Promise((r) => running!.once("exit", r));
    running.kill();
    await ended;
    await api.compilers.sweep(day);
    assert.ok(!fs.existsSync(old.dir), "removed when nothing runs it");
    assert.ok(fs.existsSync(api.compilers.installed()!.executable));
  });

  const question = (next: string, now: string, guide: string, safety = "") =>
    `Meem ${next} changes the language${safety}, and programs written for ${now} may need changes: ` +
    `[${guide.startsWith("releases") ? "what changed" : "migration guide"}](https://github.com/Malk-Aldawsari/meem-compiler/${guide}). ` +
    `After the update, run "Meem: Migrate this file" on them (it is meem migrate): it rewrites what it can, and points at the lines to look at. ` +
    `Until you update, ${now} goes on working. You can update later from the status bar. | Update | Not now`;

  it("asks once before a release that breaks programs; Not now keeps the old one, and the status bar updates later", async () => {
    const dir = project({ "a.me": "func main():\n    print(1)\n" });
    await open(path.join(dir, "a.me"));
    fake.clear();
    fake.build("0.20.0", 0, "See 0.19-to-0.20.md.");
    answer = "Not now";
    await nextDay();
    const asked = question("0.20.0", "0.19.2", "blob/v0.20.0/docs/handbook/migration/0.19-to-0.20.md");
    assert.deepStrictEqual(messages, [asked]);
    const { item } = api.status;
    await until("the status bar to offer it", () => item.text === "Meem 0.19.2 $(arrow-circle-up)");
    assert.match(String(item.tooltip), /Meem 0\.20\.0 is available, and it changes the language\. Click to update/);
    assert.strictEqual(version(), "0.19.2");
    assert.ok((await api.compilers.resolve(true))!.path.includes("0.19.2"));
    await nextDay();
    // The next release of the same line is not another question, but it is what a click installs.
    fake.build("0.20.1");
    await nextDay();
    assert.deepStrictEqual(messages, [asked]);
    assert.ok(!fake.requests.some((r) => r.startsWith("/dl/")), "nothing was downloaded");
    await vscode.commands.executeCommand(item.command as string);
    assert.strictEqual(version(), "0.20.1");
    assert.deepStrictEqual(messages.slice(1), ["Meem 0.20.1 is installed."]);
    await until("the status bar after it", () => item.text === "Meem 0.20.1");
    // Another release that breaks programs is another question.
    fake.build("0.21.0");
    await nextDay();
    assert.strictEqual(messages.length, 3);
    assert.strictEqual(version(), "0.20.1");
  });

  it("from 0.22.1 to 0.23.0: Not now keeps 0.22.1 at work, and 0.22.2 still comes by itself", async () => {
    fake.clear();
    fake.build("0.22.1");
    assert.ok(await api.compilers.install());
    messages = [];
    fake.build("0.23.0", 0, "[guide](docs/handbook/migration/0.22-to-0.23.md)");
    answer = "Not now";
    await nextDay();
    assert.deepStrictEqual(messages, [question("0.23.0", "0.22.1", "blob/v0.23.0/docs/handbook/migration/0.22-to-0.23.md")]);
    const kept = (await api.compilers.resolve(true))!;
    assert.strictEqual(kept.version?.raw, "0.22.1");
    assert.match(execFileSync(kept.path, ["--version", "--json"], { encoding: "utf8" }), /"0\.22\.1"/);
    assert.strictEqual(api.compilerUpdater.waiting(), "0.23.0");
    fake.build("0.22.2");
    fake.build("0.23.1");
    await nextDay();
    assert.strictEqual(version(), "0.22.2");
    assert.deepStrictEqual(messages.slice(1), ["Meem updated to 0.22.2 | What's new"]);
  });

  it("Update installs it", async () => {
    fake.build("0.20.0");
    answer = "Update";
    // The safe release first, by itself; its message takes the answer, so the question gets its own.
    const pressed = vscode.window.showInformationMessage;
    (vscode.window as any).showInformationMessage = async (text: string, ...items: string[]) => {
      messages.push(text);
      return items.includes("Update") ? "Update" : undefined;
    };
    try {
      await nextDay();
      await until("the update", () => version() === "0.20.0");
      await until("the message", () => messages.length === 3);
    } finally {
      vscode.window.showInformationMessage = pressed;
      answer = undefined;
    }
    assert.strictEqual(messages[0], "Meem updated to 0.19.5");
    assert.match(messages[1], /^Meem 0\.20\.0 changes the language, and programs written for 0\.19\.5 may/);
    assert.strictEqual(messages[2], "Meem 0.20.0 is installed.");
  });

  it("installs what is safe on the way by itself, and asks about the rest", async () => {
    fake.build("0.19.6");
    fake.build("0.20.0", 0, "0.19-to-0.20.md");
    fake.build("0.21.3", 0, "0.20-to-0.21.md");
    await nextDay();
    assert.strictEqual(version(), "0.19.6");
    assert.deepStrictEqual(messages, ["Meem updated to 0.19.6 | What's new", question("0.21.3", "0.19.6", "tree/v0.21.3/docs/handbook/migration")]);
    // A safe release that comes after the answer is installed, too.
    fake.build("0.19.7");
    fake.build("0.21.4");
    await nextDay();
    assert.strictEqual(version(), "0.19.7");
    assert.strictEqual(messages.length, 3);
  });

  it("still asks when the safe release on the way fails", async () => {
    fake.clear();
    fake.build("0.19.6", 1);
    fake.build("0.20.0");
    await nextDay();
    assert.strictEqual(version(), "0.19.2");
    assert.strictEqual(messages.length, 1);
    assert.match(messages[0], /^Meem 0\.20\.0 changes the language/);
  });

  it("follows the mark in the notes, of a release in the middle too", async () => {
    fake.clear();
    fake.build("0.20.0", 0, "Notes\n<!-- meem:compatible -->\n");
    fake.build("0.20.1", 0, "<!-- meem:breaking --> 0.20-to-0.20.1.md");
    fake.build("0.20.2");
    await nextDay();
    assert.strictEqual(version(), "0.20.0");
    assert.deepStrictEqual(messages, ["Meem updated to 0.20.0 | What's new", question("0.20.2", "0.20.0", "blob/v0.20.2/docs/handbook/migration/0.20-to-0.20.1.md")]);
  });

  it("says that there are safety fixes on the way, and links to the release when nothing has to be migrated", async () => {
    fake.clear();
    fake.build("0.22.0");
    assert.ok(await api.compilers.install());
    messages = [];
    fake.build("0.22.1");
    fake.build("0.24.0");
    await nextDay();
    const page = "releases/tag/v0.24.0";
    assert.deepStrictEqual(messages, [question("0.24.0", "0.22.0", page, " and includes safety fixes")]);
    // From 0.23.0 there are none, until a release on the way has the mark.
    for (const [mark, safety] of [["", ""], ["Text\n<!-- meem:safety -->", " and includes safety fixes"]]) {
      fs.rmSync(root, { recursive: true, force: true });
      fake.clear();
      fake.build("0.23.0", 0, "<!-- meem:safety -->"); // the user has this one
      assert.ok(await api.compilers.install());
      messages = [];
      fake.build("0.24.0", 0, mark);
      fake.build("0.24.1");
      await nextDay();
      assert.deepStrictEqual(messages, [question("0.24.1", "0.23.0", "releases/tag/v0.24.1", safety)]);
    }
  });

  it("does not count safety fixes that were installed by themselves just before", async () => {
    fake.clear();
    fake.build("0.19.6", 0, "<!-- meem:safety -->");
    fake.build("0.20.0");
    await nextDay();
    assert.deepStrictEqual(messages, ["Meem updated to 0.19.6 | What's new", question("0.20.0", "0.19.6", "releases/tag/v0.20.0")]);
  });

  it("the command asks too, when the user was not asked yet", async () => {
    fake.build("0.20.0");
    answer = "Not now";
    await vscode.commands.executeCommand("meem.installCompiler");
    assert.strictEqual(version(), "0.19.2");
    assert.strictEqual(messages.length, 1);
    await nextDay(); // asked already; what is safe still comes
    assert.strictEqual(version(), "0.19.5");
    assert.strictEqual(messages.length, 2);
    process.env.MEEM_VSCODE_RELEASES_API = "http://127.0.0.1:9/releases/latest";
    try {
      await vscode.commands.executeCommand("meem.installCompiler");
    } finally {
      process.env.MEEM_VSCODE_RELEASES_API = `${fake.url}/releases/latest`;
    }
    assert.match(messages[2], /^Installing the Meem compiler failed/);
  });

  it("does not touch a compiler from meem.path, and says once that it is old", async () => {
    const own = path.join(tmp, "own-meem");
    const script = `#!/bin/sh\necho '{"version": "0.20.3"}'\n`;
    fs.writeFileSync(own, script, { mode: 0o755 });
    await useCompiler(own);
    fake.build("0.21.0");
    await nextDay();
    await nextDay();
    assert.strictEqual(messages.length, 1);
    assert.match(messages[0], /Meem 0\.21\.0 is available.*0\.20\.3 from the "meem\.path" setting/);
    assert.strictEqual(fs.readFileSync(own, "utf8"), script);
    assert.strictEqual(version(), "0.19.2");
    assert.ok(fake.requests.every((r) => r === "/releases/latest"), "nothing was downloaded");
    fake.build("0.21.1");
    await nextDay();
    assert.strictEqual(messages.length, 2, "the next release is said once, too");
    // The command does not replace it either.
    await api.compilers.installCommand();
    assert.match(messages[2], /comes from the "meem\.path" setting.*Open Settings/);
    assert.strictEqual(version(), "0.19.2");
  });

  it("does not touch a compiler from PATH, and says once that it is old", async () => {
    fs.rmSync(root, { recursive: true });
    const bin = path.join(tmp, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "meem"), `#!/bin/sh\necho '{"version": "0.20.3"}'\n`, { mode: 0o755 });
    const { PATH } = process.env;
    process.env.PATH = `${bin}:${PATH}`;
    fake.build("0.21.0");
    try {
      await nextDay();
      await nextDay();
      assert.strictEqual(messages.length, 1);
      assert.match(messages[0], /0\.20\.3 from your PATH/);
      await api.compilers.installCommand();
      assert.match(messages[1], /comes from your PATH.*Install$/);
      assert.strictEqual(version(), undefined, "nothing is installed until Install is pressed");
      answer = "Install";
      await api.compilers.installCommand();
      assert.strictEqual(version(), "0.21.0");
    } finally {
      process.env.PATH = PATH;
    }
  });

  it("leaves the update to another window that is at it, and uses what that one installed", async () => {
    let release!: () => void;
    const other = exclusively(root, () => new Promise<void>((r) => (release = r)));
    await nextDay();
    assert.strictEqual(version(), "0.19.2");
    assert.deepStrictEqual(messages, []);
    release();
    await other;
    // What the other window does: a new folder, and then the file that names it.
    let told = 0;
    const sub = api.compilers.onDidInstall(() => told++);
    const state = api.compilers.installed()!;
    const dir = path.join(root, "0.19.4");
    fs.cpSync(state.dir, dir, { recursive: true });
    fs.writeFileSync(path.join(root, "installed.json"), JSON.stringify({ version: "0.19.4", dir, executable: path.join(dir, path.relative(state.dir, state.executable)) }));
    assert.strictEqual((await api.compilers.resolve(true))?.version?.raw, "0.19.4");
    await until("this window to ask the new compiler", () => told === 1);
    sub.dispose();
  });

  it("shows the version in the status bar for .me files only, and a click runs the update command", async () => {
    const dir = project({ "a.me": "func main():\n    print(1)\n", "b.txt": "x" });
    await open(path.join(dir, "a.me"));
    const { item } = api.status;
    await until("the version", () => api.status.visible && item.text === "Meem 0.19.2");
    let letItGo!: () => void;
    fake.gate = new Promise((r) => (letItGo = r));
    const update = nextDay();
    await until("the update to show", () => item.text === "$(sync~spin) Meem 0.19.2");
    letItGo();
    fake.gate = undefined;
    await update;
    await until("the new version", () => item.text === "Meem 0.19.5");
    assert.strictEqual(item.command, "meem.installCompiler");
    fake.build("0.19.6");
    await vscode.commands.executeCommand(item.command as string);
    await until("the version after a click", () => item.text === "Meem 0.19.6");
    await open(path.join(dir, "b.txt"));
    await until("it to go", () => !api.status.visible);
  });
});

describe("which releases break programs", () => {
  const named = "0.22-to-0.22.1.md 0.22-to-0.23.md 0.30-to-1.0.md 1.4-to-2.0.md 0.21-to-0.22.md 0.23-to-0.23.1.md";
  const r = (raw: string, notes = "") => ({ version: parseVersion(raw)!, notes: `${notes} ${named}` });
  const of = (now: string, latest: Published, ...others: Published[]) => {
    const p = plan(parseVersion(now)!, latest, others);
    return [p.safe?.version.raw, p.breaking?.version.raw, p.guide?.split("/").pop()];
  };

  it("before 1.0 the middle number, and from 1.0 on the first", () => {
    assert.deepStrictEqual(of("0.22.1", r("0.22.2")), ["0.22.2", undefined, undefined]);
    assert.deepStrictEqual(of("0.22.1", r("0.23.0")), [undefined, "0.23.0", "0.22-to-0.23.md"]);
    assert.deepStrictEqual(of("0.30.2", r("1.0.0")), [undefined, "1.0.0", "0.30-to-1.0.md"]);
    assert.deepStrictEqual(of("1.0.0", r("1.4.0")), ["1.4.0", undefined, undefined]);
    assert.deepStrictEqual(of("1.4.0", r("2.0.0")), [undefined, "2.0.0", "1.4-to-2.0.md"]);
  });

  it("0.22.1 breaks them, whatever its notes say, and so does what follows it", () => {
    assert.deepStrictEqual(of("0.22.0", r("0.22.1")), [undefined, "0.22.1", "0.22-to-0.22.1.md"]);
    assert.deepStrictEqual(of("0.22.0", r("0.22.1", "<!-- meem:compatible -->")), [undefined, "0.22.1", "0.22-to-0.22.1.md"]);
    assert.deepStrictEqual(of("0.22.0", r("0.22.2"), r("0.22.1"), r("0.22.0")), [undefined, "0.22.2", "0.22-to-0.22.1.md"]);
    assert.deepStrictEqual(of("0.21.0", r("0.22.1"), r("0.22.0"), r("0.21.2")), ["0.21.2", "0.22.1", "migration"]);
  });

  it("the mark in the notes decides otherwise", () => {
    assert.strictEqual(marked("a\n<!-- meem:breaking -->\nb"), "breaking");
    assert.strictEqual(marked("<!--meem:compatible-->"), "compatible");
    assert.strictEqual(marked("<!-- meem:compatible --><!-- meem:breaking -->"), "breaking");
    assert.strictEqual(marked("It is breaking: meem:breaking"), undefined);
    assert.deepStrictEqual(of("0.23.0", r("0.24.0", "<!-- meem:compatible -->")), ["0.24.0", undefined, undefined]);
    assert.deepStrictEqual(of("0.23.0", r("0.23.1", "<!-- meem:breaking -->")), [undefined, "0.23.1", "0.23-to-0.23.1.md"]);
  });
});

describe("what the question says about a way through several releases", () => {
  const r = (raw: string, notes = "") => ({ version: parseVersion(raw)!, notes });
  const all = [r("0.22.0", "0.21-to-0.22.md"), r("0.22.1", "0.22-to-0.22.1.md"), r("0.23.0", "blob/v0.23.0/0.22-to-0.23.md")];
  const last = r("0.24.0", "Nothing to migrate");
  const from = (now: string) => plan(parseVersion(now)!, last, all);

  it("the guide is one that is there", () => {
    assert.strictEqual(from("0.23.0").guide, undefined);
    assert.match(from("0.22.1").guide!, /\/blob\/v0\.24\.0\/docs\/handbook\/migration\/0\.22-to-0\.23\.md$/);
    assert.match(from("0.22.0").guide!, /\/tree\/v0\.24\.0\/docs\/handbook\/migration$/);
  });

  it("0.25.0, whose notes have no mark, is asked about from 0.24.0, with its guide", () => {
    const notes = "**Four things that worked mean something else now**, and [the migration page](https://github.com/Malk-Aldawsari/meem-compiler/blob/v0.25.0/docs/handbook/migration/0.24-to-0.25.md) has them";
    const p = plan(parseVersion("0.24.0")!, r("0.25.0", notes), [last, ...all]);
    assert.deepStrictEqual([p.safe, p.breaking?.version.raw, p.because, p.safety], [undefined, "0.25.0", "0.25.0", undefined]);
    assert.match(p.guide!, /\/blob\/v0\.25\.0\/docs\/handbook\/migration\/0\.24-to-0\.25\.md$/);
  });

  it("0.22.1 fixes the safety of programs, and so does a release with the mark", () => {
    assert.deepStrictEqual(["0.21.0", "0.22.0", "0.22.1", "0.23.0"].map((v) => from(v).safety?.raw), ["0.22.1", "0.22.1", undefined, undefined]);
    assert.ok(fixesSafety(r("0.25.0", "a\n<!--meem:safety-->")));
    assert.ok(!fixesSafety(r("0.25.0", "a safety release, meem:safety")));
  });
});

describe("the folders of installed compilers", () => {
  let root: string;
  beforeEach(() => (root = fs.mkdtempSync(path.join(os.tmpdir(), "meem-folders-"))));
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it("a lock keeps others out, and one left by an editor that ended does not", async () => {
    await exclusively(root, async () => {
      await assert.rejects(exclusively(root, async () => undefined), BusyError);
    });
    const gone = spawn("/bin/true");
    await new Promise((r) => gone.once("exit", r));
    fs.writeFileSync(path.join(root, ".lock"), String(gone.pid));
    assert.strictEqual(await exclusively(root, async () => 7), 7);
    assert.ok(!fs.existsSync(path.join(root, ".lock")));
    await assert.rejects(exclusively(root, async () => assert.fail("x")), /x/);
    assert.ok(!fs.existsSync(path.join(root, ".lock")), "released after a failure");
  });

  it("nothing is removed right after an update, and never the current one", async () => {
    for (const d of ["0.19.2", "0.21.0", ".download-new", "mine"]) {
      fs.mkdirSync(path.join(root, d));
    }
    const current = { dir: path.join(root, "0.21.0"), since: Date.now() };
    assert.deepStrictEqual(await sweep(root, current), []);
    assert.deepStrictEqual(await sweep(root, current, Date.now() + HOUR), ["0.19.2"]);
    assert.deepStrictEqual(await sweep(root, current, Date.now() + 25 * HOUR), [".download-new"]);
    assert.deepStrictEqual(fs.readdirSync(root).sort(), ["0.21.0", "mine"]);
    assert.strictEqual(path.basename(freshFolder(root, "0.21.0")), "0.21.0-2");
  });
});
