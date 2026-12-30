import * as fs from "fs";
import * as path from "path";
import Mocha from "mocha";

export async function run(): Promise<void> {
  const mocha = new Mocha({ ui: "bdd", color: true, timeout: 120000, grep: process.env.MEEM_TEST_GREP });
  const only = process.env.MEEM_TEST_ONLY; // parts of test file names, with commas
  for (const f of fs.readdirSync(__dirname).filter((f) => f.endsWith(".test.js") && (!only || only.split(",").some((o) => f.includes(o)))).sort()) {
    mocha.addFile(path.join(__dirname, f));
  }
  await new Promise<void>((resolve, reject) => {
    mocha.run((failures) => (failures ? reject(new Error(`${failures} tests failed`)) : resolve()));
  });
}
