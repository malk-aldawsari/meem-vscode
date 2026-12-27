#!/usr/bin/env node
// Builds the four files of a GitHub release: meem-<version>.vsix, and the same
// file as meem.vsix, whose name never changes, so that
// https://github.com/Malk-Aldawsari/meem-vscode/releases/latest/download/meem.vsix
// is always the latest release. Each has its .sha256. The extension's own
// updates read meem.vsix and meem.vsix.sha256.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const versioned = `meem-${version}.vsix`;
const fixed = "meem.vsix";

execFileSync(process.execPath, [join(root, "node_modules", "@vscode", "vsce", "vsce"), "package", "--out", versioned], { cwd: root, stdio: "inherit" });
copyFileSync(join(root, versioned), join(root, fixed));
const digest = createHash("sha256").update(readFileSync(join(root, versioned))).digest("hex");
for (const name of [versioned, fixed]) {
  writeFileSync(join(root, `${name}.sha256`), `${digest}  ${name}\n`); // `sha256sum -c` reads it
}
console.log(`${digest}  ${versioned}, ${fixed}`);
