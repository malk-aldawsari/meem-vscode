import * as fs from "fs";
import * as path from "path";
import * as vsctm from "vscode-textmate";
import * as oniguruma from "vscode-oniguruma";

const root = path.resolve(__dirname, "../..");
let registry: Promise<vsctm.IGrammar> | undefined;

export function loadGrammar(): Promise<vsctm.IGrammar> {
  if (!registry) {
    const wasm = fs.readFileSync(require.resolve("vscode-oniguruma/release/onig.wasm"));
    const onigLib = oniguruma.loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer).then(() => ({
      createOnigScanner: (sources: string[]) => new oniguruma.OnigScanner(sources),
      createOnigString: (s: string) => new oniguruma.OnigString(s),
    }));
    const reg = new vsctm.Registry({
      onigLib,
      loadGrammar: async (scopeName) => {
        if (scopeName !== "source.meem") {
          return null;
        }
        const file = path.join(root, "syntaxes", "meem.tmLanguage.json");
        return vsctm.parseRawGrammar(fs.readFileSync(file, "utf8"), file);
      },
    });
    registry = reg.loadGrammar("source.meem").then((g) => {
      if (!g) {
        throw new Error("grammar not found");
      }
      return g;
    });
  }
  return registry;
}

export interface Tok {
  text: string;
  scopes: string[];
}

export async function tokenize(source: string): Promise<Tok[][]> {
  const grammar = await loadGrammar();
  let state = vsctm.INITIAL;
  const out: Tok[][] = [];
  for (const line of source.split("\n")) {
    const r = grammar.tokenizeLine(line, state);
    out.push(r.tokens.map((t) => ({ text: line.slice(t.startIndex, t.endIndex), scopes: t.scopes })));
    state = r.ruleStack;
  }
  return out;
}

/** The innermost scope of the first token whose text is exactly `text`. */
export function scopeOf(lines: Tok[][], text: string): string | undefined {
  for (const line of lines) {
    for (const t of line) {
      if (t.text === text) {
        return t.scopes[t.scopes.length - 1];
      }
    }
  }
  return undefined;
}
