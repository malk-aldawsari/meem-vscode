import * as assert from "assert";
import {
  buildArgs,
  commandLine,
  installedFromFile,
  isSupportedPlatform,
  parseChecksum,
  parseVersion,
  pickAssets,
  runArgs,
  shellQuote,
} from "../../commandLine";

describe("where the extension was installed from", () => {
  const list = (metadata: object, identifier: object = {}) =>
    JSON.stringify([
      { identifier: { id: "other.meem" }, relativeLocation: "other.meem-1.0.0", metadata: { source: "gallery" } },
      { identifier: { id: "meemlang.meem", ...identifier }, relativeLocation: "meemlang.meem-0.4.1", metadata },
    ]);
  const ask = (text: string, folder = "meemlang.meem-0.4.1") => installedFromFile(text, "meemlang.meem", folder);

  it("a .vsix file, in current editors and in 1.85", () => {
    assert.strictEqual(ask(list({ installedTimestamp: 1, pinned: true, source: "vsix" })), true);
    assert.strictEqual(ask(list({ installedTimestamp: 1 })), true);
  });
  it("a store, in current editors and in 1.85", () => {
    assert.strictEqual(ask(list({ source: "gallery", id: "x", publisherId: "y" })), false);
    assert.strictEqual(ask(list({ id: "x", publisherId: "y" }, { uuid: "x" })), false);
  });
  it("not known: not listed, another folder, no metadata, or a broken list", () => {
    assert.strictEqual(ask("[]"), undefined);
    assert.strictEqual(ask(list({ source: "vsix" }), "meemlang.meem-0.4.0"), undefined);
    assert.strictEqual(ask(JSON.stringify([{ identifier: { id: "meemlang.meem" }, relativeLocation: "meemlang.meem-0.4.1" }])), undefined);
    assert.strictEqual(ask("{"), undefined);
  });
});

describe("command line", () => {
  it("0.19.x runs `meem file.me`", () => {
    assert.deepStrictEqual(runArgs(parseVersion("0.19.2"), "a.me"), ["a.me"]);
  });
  it("0.20.0 and later run `meem run file.me`", () => {
    assert.deepStrictEqual(runArgs(parseVersion("0.20.0"), "a.me"), ["run", "a.me"]);
    assert.deepStrictEqual(runArgs(parseVersion("0.20.0+abc.dirty"), "a.me"), ["run", "a.me"]);
    assert.deepStrictEqual(runArgs(parseVersion("1.0.0"), "a.me"), ["run", "a.me"]);
  });
  it("build is `meem build file.me`", () => {
    assert.deepStrictEqual(buildArgs("a.me"), ["build", "a.me"]);
  });
  it("quotes paths with spaces, quotes and Arabic letters", () => {
    assert.strictEqual(shellQuote("/opt/meem/meem", "linux"), "/opt/meem/meem");
    assert.strictEqual(shellQuote("my file.me", "linux"), "'my file.me'");
    assert.strictEqual(shellQuote("it's.me", "linux"), "'it'\\''s.me'");
    assert.strictEqual(shellQuote("برنامج.me", "linux"), "'برنامج.me'");
    assert.strictEqual(commandLine("/a b/meem", ["run", "x.me"], "linux"), "'/a b/meem' run x.me");
    assert.strictEqual(commandLine("C:\\m\\meem.exe", ["x.me"], "win32"), "& 'C:\\m\\meem.exe' 'x.me'");
  });
  it("picks the linux-x86_64 archive and its checksum", () => {
    const assets = [
      { name: "meem-0.19.2-windows-x86_64.zip" },
      { name: "meem-0.19.2-linux-x86_64.tar.xz.sha256" },
      { name: "meem-0.19.2-linux-x86_64.tar.xz" },
    ];
    const { archive, checksum } = pickAssets(assets);
    assert.strictEqual(archive?.name, "meem-0.19.2-linux-x86_64.tar.xz");
    assert.strictEqual(checksum?.name, "meem-0.19.2-linux-x86_64.tar.xz.sha256");
  });
  it("reads a sha256sum line", () => {
    const d = "36e2ea40b940ae5c5bb459f137bfd9731af38faa2122db0d6e483b84ea410098";
    assert.strictEqual(parseChecksum(`${d.toUpperCase()}  meem.tar.xz\n`), d);
    assert.strictEqual(parseChecksum("nothing here"), undefined);
  });
  it("only Linux x86_64 is supported", () => {
    assert.ok(isSupportedPlatform("linux", "x64"));
    assert.ok(!isSupportedPlatform("linux", "arm64"));
    assert.ok(!isSupportedPlatform("darwin", "x64"));
    assert.ok(!isSupportedPlatform("win32", "x64"));
  });
});
