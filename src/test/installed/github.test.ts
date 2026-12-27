import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { activate, until } from "../helpers";

const list = path.join(process.env.MEEM_TEST_EXTENSIONS!, "extensions.json");

describe("an old copy, updated from GitHub", () => {
  it("installs the latest release when Update is pressed", async () => {
    const api = await activate();
    assert.strictEqual(vscode.extensions.getExtension("meemlang.meem")!.packageJSON.version, "0.0.1");
    assert.strictEqual(api.updater.fromFile(), true);
    const latest = (await (await fetch("https://api.github.com/repos/Malk-Aldawsari/meem-vscode/releases/latest")).json()) as { tag_name: string };
    const storage = path.join(path.dirname(list), "..", "user", "User", "globalStorage", "meemlang.meem");
    const downloading = () => fs.existsSync(storage) && fs.readdirSync(storage).some((f) => f.startsWith(".update-"));
    const installed = () => (JSON.parse(fs.readFileSync(list, "utf8")) as { version: string }[]).some((e) => `v${e.version}` === latest.tag_name);
    // One press, and time to see what it did: the button of the progress notification that follows is "Cancel".
    const began = () => downloading() || installed();
    for (let i = 0; i < 8 && !began(); i++) {
      await vscode.commands.executeCommand("notification.acceptPrimaryAction");
      await until("the download", began, 2500).catch(() => undefined); // the offer was not there yet
    }
    assert.ok(began(), "the download began after Update was pressed");
    await until("the latest release to be installed", installed, 30000);
  });
});
