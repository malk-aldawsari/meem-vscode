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
    await until("the latest release to be installed", async () => {
      await vscode.commands.executeCommand("notification.acceptPrimaryAction");
      return (JSON.parse(fs.readFileSync(list, "utf8")) as { version: string }[]).some((e) => `v${e.version}` === latest.tag_name);
    }, 50000);
  });
});
