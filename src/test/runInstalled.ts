// Tests of the extension as a user has it: packed into a .vsix, installed with
// the editor's own command, and updated from a (local) release server.
import * as crypto from "crypto";
import * as fs from "fs";
import * as http from "http";
import * as os from "os";
import * as path from "path";
import { execFileSync, spawnSync } from "child_process";
import { downloadAndUnzipVSCode, resolveCliPathFromVSCodeExecutablePath, runTests } from "@vscode/test-electron";

const root = path.resolve(__dirname, "../../");
const NEWER = "9.9.9";

/** Packs the extension, as another version when one is given. */
function pack(dir: string, version?: string): string {
  const stage = fs.mkdtempSync(path.join(dir, "stage-"));
  for (const f of fs.readdirSync(root)) {
    if (!["node_modules", "src", "test-output"].includes(f) && !f.startsWith(".vscode-test") && f !== ".git" && !f.endsWith(".vsix")) {
      fs.cpSync(path.join(root, f), path.join(stage, f), { recursive: true });
    }
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(stage, "package.json"), "utf8"));
  manifest.version = version ?? manifest.version;
  delete manifest.scripts; // it is compiled already
  fs.writeFileSync(path.join(stage, "package.json"), JSON.stringify(manifest));
  const out = path.join(dir, `meem-${manifest.version}.vsix`);
  const vsce = path.join(root, "node_modules", "@vscode", "vsce", "vsce");
  execFileSync(process.execPath, [vsce, "package", "--no-dependencies", "--out", out], { cwd: stage, stdio: "pipe" });
  return out;
}

/** GET /set?tag=v1.2.3&bad=1 changes what is served; GET /requests lists what was asked for since the last /set. */
async function serve(vsix: string): Promise<{ url: string; close: () => void }> {
  const content = fs.readFileSync(vsix);
  const digest = crypto.createHash("sha256").update(content).digest("hex");
  let url = "";
  let tag = `v${NEWER}`;
  let bad = false;
  let requests: string[] = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? "/", url);
    if (u.pathname === "/set") {
      tag = u.searchParams.get("tag") ?? `v${NEWER}`;
      bad = u.searchParams.has("bad");
      requests = [];
      res.end();
    } else if (u.pathname === "/requests") {
      res.end(JSON.stringify(requests));
    } else {
      requests.push(u.pathname);
      if (u.pathname === "/latest") {
        const asset = (name: string) => ({ name, browser_download_url: `${url}/dl/${name}`, size: content.length });
        res.end(JSON.stringify({ tag_name: tag, assets: [asset("meem.vsix"), asset("meem.vsix.sha256")] }));
      } else if (u.pathname === "/dl/meem.vsix") {
        res.end(content);
      } else if (u.pathname === "/dl/meem.vsix.sha256") {
        res.end(`${bad ? "0".repeat(64) : digest}  meem.vsix\n`);
      } else {
        res.statusCode = 404;
        res.end();
      }
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { url, close: () => server.close() };
}

/** Puts a compiler where an earlier version of the extension installed it. */
function seedCompiler(dir: string, from: string): void {
  const version = JSON.parse(execFileSync(path.join(from, "meem"), ["--version", "--json"], { encoding: "utf8" })).version as string;
  const root = path.join(dir, "user", "User", "globalStorage", "meemlang.meem", "compiler");
  fs.rmSync(root, { recursive: true, force: true });
  const executable = path.join(root, version, path.basename(from), "meem");
  fs.cpSync(from, path.dirname(executable), { recursive: true, verbatimSymlinks: true });
  fs.writeFileSync(path.join(root, "installed.json"), JSON.stringify({ version, dir: path.join(root, version), executable }));
}

async function main(): Promise<void> {
  // MEEM_TEST_GITHUB=1: an old copy is updated from the latest release on GitHub.
  const github = process.env.MEEM_TEST_GITHUB === "1";
  // MEEM_TEST_UPGRADE_FROM=/a/meem-0.19.2-linux-x86_64:/another: the extension starts with this
  // compiler installed, and updates it from GitHub by itself.
  const upgrades = (process.env.MEEM_TEST_UPGRADE_FROM ?? "").split(":").filter(Boolean);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meem-installed-"));
  let server: { url: string; close: () => void } | undefined;
  try {
    const editor = process.env.MEEM_TEST_EDITOR ?? (await downloadAndUnzipVSCode(process.env.VSCODE_TEST_VERSION || "stable"));
    const cli = process.env.MEEM_TEST_EDITOR
      ? path.join(path.dirname(editor), "bin", path.basename(editor))
      : resolveCliPathFromVSCodeExecutablePath(editor);
    const places = [`--user-data-dir=${path.join(dir, "user")}`, `--extensions-dir=${path.join(dir, "extensions")}`];
    const install = spawnSync(cli, [...places, "--install-extension", pack(dir, github ? "0.0.1" : undefined)], { encoding: "utf8" });
    if (install.status !== 0) {
      throw new Error(`could not install the extension: ${install.stdout}${install.stderr}`);
    }
    server = await serve(pack(dir, NEWER));

    // The tests need an extension under development; this one does nothing.
    const host = path.join(dir, "host");
    fs.mkdirSync(host);
    fs.writeFileSync(path.join(host, "package.json"), JSON.stringify({ name: "host", publisher: "test", version: "0.0.1", engines: { vscode: "^1.85.0" } }));
    const workspace = path.join(dir, "workspace");
    fs.mkdirSync(workspace);

    const phases = upgrades.length ? upgrades.map((from) => ({ phase: "compiler", from })) : (github ? ["github"] : ["update", "updated"]).map((phase) => ({ phase, from: "" }));
    for (const { phase, from } of phases) {
      if (from) {
        seedCompiler(dir, from);
      }
      await runTests({
        vscodeExecutablePath: editor,
        extensionDevelopmentPath: host,
        extensionTestsPath: path.resolve(__dirname, "./installed/index"),
        launchArgs: [
          workspace,
          ...places,
          "--disable-workspace-trust",
          "--skip-welcome",
          "--skip-release-notes",
          "--no-sandbox",
          "--disable-gpu",
          "--disable-dev-shm-usage",
        ],
        extensionTestsEnv: {
          ...(from ? {} : { MEEM_VSCODE_SKIP_FIRST_RUN: "1" }),
          ...(github ? {} : { MEEM_VSCODE_SELF_RELEASES_API: `${server.url}/latest` }),
          MEEM_TEST_SERVER: server.url,
          MEEM_TEST_PHASE: phase,
          MEEM_TEST_EXTENSIONS: path.join(dir, "extensions"),
        },
      });
    }
  } catch (err) {
    console.error("tests of the installed extension failed:", err);
    process.exitCode = 1;
  } finally {
    server?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

void main();
