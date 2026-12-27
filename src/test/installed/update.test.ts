import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { execFileSync } from "child_process";
import { activate, sleep, until } from "../helpers";
import type { MeemApi } from "../../extension";

const server = process.env.MEEM_TEST_SERVER!;
const extensions = process.env.MEEM_TEST_EXTENSIONS!;
const shots = process.env.MEEM_SCREENSHOT_DIR;
const list = path.join(extensions, "extensions.json");
const HOUR = 60 * 60 * 1000;

const set = (query = "") => fetch(`${server}/set?${query}`);
const requests = async () => (await (await fetch(`${server}/requests`)).json()) as string[];
const listed = (): string[] =>
  (JSON.parse(fs.readFileSync(list, "utf8")) as { identifier: { id: string }; version: string }[])
    .filter((e) => e.identifier.id === "meemlang.meem")
    .map((e) => e.version);
/** Presses the first button of the notification on the screen. */
const press = () => vscode.commands.executeCommand("notification.acceptPrimaryAction");
const dismiss = () => vscode.commands.executeCommand("notifications.clearAll");
const shot = async (name: string) => {
  if (shots) {
    await sleep(1000);
    fs.mkdirSync(shots, { recursive: true });
    execFileSync("import", ["-window", "root", path.join(shots, name)]);
  }
};

describe("the extension's own update, installed from a .vsix", () => {
  let api: MeemApi;
  let own: string;
  let day = Date.now();
  /** A check on a later day. It ends only when the notification does. */
  const nextDay = () => api.updater.check((day += 25 * HOUR));

  before(async () => {
    api = await activate();
    own = vscode.extensions.getExtension("meemlang.meem")!.packageJSON.version;
  });

  it("is seen as installed from a file", () => {
    assert.strictEqual(vscode.extensions.getExtension("meemlang.meem")!.extensionPath.startsWith(extensions), true);
    assert.strictEqual(api.updater.fromFile(), true);
  });

  it("looks for a release when it starts, and downloads nothing by itself", async () => {
    await until("the check", async () => (await requests()).length > 0);
    await shot("update-offer.png");
    await sleep(1500);
    assert.deepStrictEqual(await requests(), ["/latest"]);
    assert.deepStrictEqual(listed(), [own]);
    await dismiss();
    await sleep(300);
    assert.deepStrictEqual(await requests(), ["/latest"], "closing the notification installs nothing");
  });

  it("does not look again within a day, and does the day after", async () => {
    await set("tag=v0.0.1");
    await api.updater.check(day + 23 * HOUR);
    assert.deepStrictEqual(await requests(), []);
    await nextDay();
    assert.deepStrictEqual(await requests(), ["/latest"]);
  });

  it("offers nothing when the release is this version or an older one", async () => {
    for (const tag of [`v${own}`, "v0.0.1"]) {
      await set(`tag=${tag}`);
      await nextDay(); // an offer would keep it waiting
      assert.deepStrictEqual(await requests(), ["/latest"]);
    }
  });

  it("does nothing when meem.checkForUpdates is off", async () => {
    await set();
    const config = vscode.workspace.getConfiguration("meem");
    await config.update("checkForUpdates", false, vscode.ConfigurationTarget.Global);
    try {
      await nextDay();
      assert.deepStrictEqual(await requests(), []);
    } finally {
      await config.update("checkForUpdates", undefined, vscode.ConfigurationTarget.Global);
    }
  });

  it("does nothing when it was installed from a store", async () => {
    await set();
    const before = fs.readFileSync(list, "utf8");
    const entries = JSON.parse(before);
    for (const e of entries) {
      e.metadata = { ...e.metadata, source: "gallery", id: "x", publisherId: "y" };
    }
    fs.writeFileSync(list, JSON.stringify(entries));
    try {
      assert.strictEqual(api.updater.fromFile(), false);
      await nextDay();
      assert.deepStrictEqual(await requests(), []);
    } finally {
      fs.writeFileSync(list, before);
    }
  });

  it("refuses a file whose sha256 does not match", async () => {
    await set("bad=1");
    const check = nextDay();
    await until("the download after Update is pressed", async () => {
      await press();
      return (await requests()).includes("/dl/meem.vsix");
    });
    await check;
    await shot("update-refused.png");
    assert.deepStrictEqual(listed(), [own]);
    await dismiss();
  });

  it("installs the new version when Update is pressed, and offers to reload", async () => {
    await set();
    void nextDay();
    await until("the download after Update is pressed", async () => {
      await press();
      return (await requests()).includes("/dl/meem.vsix");
    });
    await until("the new version to be installed", () => listed().includes("9.9.9"));
    await shot("update-reload.png");
    const storage = path.join(extensions, "..", "user", "User", "globalStorage", "meemlang.meem");
    // The editor lists the new version a moment before its command ends.
    await until("the downloaded file to be removed", () => !fs.readdirSync(storage).some((f) => f.startsWith(".update-")));
  });
});
