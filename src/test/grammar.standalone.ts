// Runs the grammar tests with plain mocha, without VS Code.
import * as path from "path";
import Mocha from "mocha";

const mocha = new Mocha({ ui: "bdd", color: true });
mocha.addFile(path.join(__dirname, "suite", "grammar.test.js"));
mocha.addFile(path.join(__dirname, "suite", "commandLine.test.js"));
mocha.run((failures) => process.exit(failures ? 1 : 0));
