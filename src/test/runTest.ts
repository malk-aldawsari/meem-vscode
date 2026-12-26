import * as path from "path";
import * as os from "os";
import * as fs from "fs";
import { runTests } from "@vscode/test-electron";

async function main(): Promise<void> {
  const extensionDevelopmentPath = path.resolve(__dirname, "../../");
  const extensionTestsPath = path.resolve(__dirname, "./suite/index");
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "meem-vscode-user-"));
  const workspace = path.join(userDataDir, "workspace");
  fs.mkdirSync(workspace);
  const version = process.env.VSCODE_TEST_VERSION || "stable";
  try {
    // MEEM_TEST_EDITOR: another build of the editor (VSCodium) instead of a downloaded VS Code.
    const editor = process.env.MEEM_TEST_EDITOR;
    await runTests({
      ...(editor ? { vscodeExecutablePath: editor } : { version }),
      extensionDevelopmentPath,
      extensionTestsPath,
      launchArgs: [
        workspace,
        "--disable-extensions",
        "--disable-workspace-trust",
        "--skip-welcome",
        "--skip-release-notes",
        "--no-sandbox",
        "--disable-gpu",
        "--disable-dev-shm-usage", // /dev/shm is 64 MB in a container
        `--user-data-dir=${userDataDir}`,
        `--extensions-dir=${path.join(userDataDir, "extensions")}`,
      ],
      extensionTestsEnv: { MEEM_VSCODE_SKIP_FIRST_RUN: "1" },
    });
  } catch (err) {
    console.error("tests failed:", err);
    process.exit(1);
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

void main();
