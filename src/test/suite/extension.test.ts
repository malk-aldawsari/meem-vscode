import * as assert from "assert";
import * as vscode from "vscode";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as http from "http";
import * as crypto from "crypto";
import { execFileSync } from "child_process";
import type { MeemApi } from "../../extension";

const EXTENSION_ID = "meemlang.meem";

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor<T>(what: string, probe: () => T | undefined, timeoutMs = 30000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = probe();
    if (v !== undefined && v !== null && (v as unknown) !== false) {
      return v;
    }
    if (Date.now() > end) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await sleep(200);
  }
}

function readIfExists(file: string): string | undefined {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

/** A fake release server: a tar.xz holding a `meem` shell script that logs its arguments. */
class FakeReleases {
  server!: http.Server;
  url = "";
  archive = Buffer.alloc(0);
  archiveName = "";
  digest = "";
  tag = "";

  constructor(private readonly dir: string, readonly logFile: string) {}

  build(version: string): void {
    const top = `meem-${version}-linux-x86_64`;
    const stage = fs.mkdtempSync(path.join(this.dir, "stage-"));
    fs.mkdirSync(path.join(stage, top));
    const script = [
      "#!/bin/sh",
      `if [ "$1" = "--version" ]; then echo '{"name": "meem", "version": "${version}"}'; exit 0; fi`,
      `case "$1" in --*) exit 1;; esac`, // checks and questions about the language
      `echo "${version}: $*" >> '${this.logFile}'`,
    ].join("\n");
    fs.writeFileSync(path.join(stage, top, "meem"), script + "\n", { mode: 0o755 });
    this.archiveName = `${top}.tar.xz`;
    const out = path.join(this.dir, this.archiveName);
    execFileSync("tar", ["-cJf", out, "-C", stage, top]);
    this.archive = fs.readFileSync(out);
    this.digest = crypto.createHash("sha256").update(this.archive).digest("hex");
    this.tag = `v${version}`;
  }

  async start(): Promise<void> {
    this.server = http.createServer((req, res) => {
      const base = this.url;
      if (req.url === "/releases/latest") {
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            tag_name: this.tag,
            assets: [
              { name: this.archiveName, browser_download_url: `${base}/dl/${this.archiveName}`, size: this.archive.length },
              { name: `${this.archiveName}.sha256`, browser_download_url: `${base}/dl/${this.archiveName}.sha256`, size: 100 },
            ],
          })
        );
      } else if (req.url === `/dl/${this.archiveName}`) {
        res.setHeader("content-length", String(this.archive.length));
        res.end(this.archive);
      } else if (req.url === `/dl/${this.archiveName}.sha256`) {
        res.end(`${this.digest}  ${this.archiveName}\n`);
      } else {
        res.statusCode = 404;
        res.end();
      }
    });
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    const addr = this.server.address() as { port: number };
    this.url = `http://127.0.0.1:${addr.port}`;
  }

  stop(): void {
    this.server?.close();
  }
}

describe("extension", function () {
  this.timeout(120000);
  let api: MeemApi;
  let tmp: string;
  let fake: FakeReleases;

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "meem-ext-test-"));
    fake = new FakeReleases(tmp, path.join(tmp, "calls.log"));
    await fake.start();
    process.env.MEEM_VSCODE_RELEASES_API = `${fake.url}/releases/latest`;
    const ext = vscode.extensions.getExtension<MeemApi>(EXTENSION_ID);
    assert.ok(ext, "extension is present");
    api = await ext.activate();
  });

  after(() => {
    fake.stop();
    delete process.env.MEEM_VSCODE_RELEASES_API;
  });

  it("opens .me files as the meem language", async () => {
    const file = path.join(tmp, "hello.me");
    fs.writeFileSync(file, 'print("hello")\n');
    const doc = await vscode.workspace.openTextDocument(file);
    assert.strictEqual(doc.languageId, "meem");
  });

  it("registers its commands", async () => {
    const all = await vscode.commands.getCommands(true);
    for (const c of ["meem.run", "meem.build", "meem.installCompiler", "meem.showCompilerVersion"]) {
      assert.ok(all.includes(c), c);
    }
  });

  it("toggles // comments with the language configuration", async () => {
    const file = path.join(tmp, "comment.me");
    fs.writeFileSync(file, "x = 1\n");
    const editor = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file));
    editor.selection = new vscode.Selection(0, 0, 0, 0);
    await vscode.commands.executeCommand("editor.action.commentLine");
    assert.strictEqual(editor.document.lineAt(0).text, "// x = 1");
    await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
  });

  it("indents after a line that ends with ':'", async () => {
    const file = path.join(tmp, "indent.me");
    fs.writeFileSync(file, "func main():");
    const editor = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file));
    const end = editor.document.lineAt(0).range.end;
    editor.selection = new vscode.Selection(end, end);
    await vscode.commands.executeCommand("type", { text: "\n" });
    assert.strictEqual(editor.document.lineAt(1).text, " ".repeat(Number(editor.options.tabSize)));
    await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
  });

  it("refuses an archive whose sha256 does not match, and installs nothing", async () => {
    fake.build("0.19.9");
    const good = fake.digest;
    fake.digest = "0".repeat(64);
    const result = await api.compilers.install();
    assert.strictEqual(result, undefined);
    assert.strictEqual(api.compilers.installed(), undefined);
    fake.digest = good;
  });

  it("first run installs the latest release into global storage", async () => {
    // The real first run is skipped in tests (MEEM_VSCODE_SKIP_FIRST_RUN); call it directly.
    await api.compilers.firstRun();
    const state = api.compilers.installed();
    assert.ok(state, "installed.json written");
    assert.strictEqual(state.version, "0.19.9");
    assert.ok(fs.existsSync(state.executable));
    const compiler = await vscode.commands.executeCommand<{ path: string; source: string }>("meem.showCompilerVersion");
    assert.strictEqual(compiler?.source, "installed");
  });

  it("▶ saves the file and runs `meem file.me` for a compiler before 0.20", async () => {
    const file = path.join(tmp, "my program.me");
    fs.writeFileSync(file, "");
    const editor = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file));
    await editor.edit((e) => e.insert(new vscode.Position(0, 0), 'print("unsaved edit")\n'));
    assert.ok(editor.document.isDirty);
    await vscode.commands.executeCommand("meem.run");
    assert.ok(!editor.document.isDirty, "the run command saved the file");
    assert.strictEqual(fs.readFileSync(file, "utf8"), 'print("unsaved edit")\n');
    const log = await waitFor("the fake compiler to be called", () => readIfExists(fake.logFile));
    assert.strictEqual(log.trim(), "0.19.9: my program.me");
    assert.match(api.lastCommandLine() ?? "", / 'my program\.me'$/);
  });

  it("Install/Update replaces it with 0.20.0, which runs `meem run file.me`", async () => {
    fs.rmSync(fake.logFile, { force: true });
    const oldDir = api.compilers.installed()!.dir;
    fake.build("0.20.0");
    await vscode.commands.executeCommand("meem.installCompiler");
    assert.strictEqual(api.compilers.installed()?.version, "0.20.0");
    assert.ok(!fs.existsSync(oldDir), "the older version was removed");

    const file = path.join(tmp, "run.me");
    fs.writeFileSync(file, 'print("hi")\n');
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file));
    await vscode.commands.executeCommand("meem.run");
    const log = await waitFor("the fake compiler to be called", () => readIfExists(fake.logFile));
    assert.strictEqual(log.trim(), "0.20.0: run run.me");
  });

  it("the build command runs `meem build file.me`", async () => {
    fs.rmSync(fake.logFile, { force: true });
    await vscode.commands.executeCommand("meem.build", vscode.Uri.file(path.join(tmp, "run.me")));
    const log = await waitFor("the fake compiler to be called", () => readIfExists(fake.logFile));
    assert.strictEqual(log.trim(), "0.20.0: build run.me");
  });

  it("the meem.path setting takes precedence", async () => {
    const own = path.join(tmp, "own-meem");
    fs.writeFileSync(own, `#!/bin/sh\necho '{"version": "0.18.1"}'\n`, { mode: 0o755 });
    const config = vscode.workspace.getConfiguration("meem");
    await config.update("path", own, vscode.ConfigurationTarget.Global);
    try {
      const compiler = await api.compilers.resolve();
      assert.strictEqual(compiler?.path, own);
      assert.strictEqual(compiler?.source, "setting");
      assert.strictEqual(compiler?.version?.raw, "0.18.1");
    } finally {
      await config.update("path", undefined, vscode.ConfigurationTarget.Global);
    }
  });
});
