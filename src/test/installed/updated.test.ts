import * as assert from "assert";
import * as vscode from "vscode";
import { activate } from "../helpers";

describe("after the update and a restart", () => {
  it("the new version runs, and can update itself in turn", async () => {
    const api = await activate();
    assert.strictEqual(vscode.extensions.getExtension("meemlang.meem")!.packageJSON.version, "9.9.9");
    assert.strictEqual(api.updater.fromFile(), true);
  });
});
