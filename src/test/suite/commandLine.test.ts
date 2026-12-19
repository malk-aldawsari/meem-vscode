import * as assert from "assert";
import {
  buildArgs,
  commandLine,
  isSupportedPlatform,
  parseChecksum,
  parseVersion,
  pickAssets,
  runArgs,
  shellQuote,
} from "../../commandLine";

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
