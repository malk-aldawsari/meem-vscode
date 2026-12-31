// The compiler's `--check --json` and `--symbols --json` output (docs/handbook/tools of the
// compiler). No vscode import, so it can be unit-tested directly.
import { execFile } from "child_process";
import * as path from "path";
import { SymbolsResult } from "./language/answer";

export interface CheckRelated {
  kind: string;
  file: string;
  path: string | null;
  line: number;
  column: number;
}

export interface CheckDiagnostic {
  id: string | null;
  file: string;
  path: string | null;
  severity: "error" | "warning";
  phase: string;
  message: string;
  /** 1-based; 0 when there is no position. Columns and lengths count code points. */
  line: number;
  column: number;
  length: number;
  hint: string | null;
  notes: string[];
  related: CheckRelated[];
  source_line: string | null;
}

export interface CheckResult {
  version: number;
  ok: boolean;
  path: string | null;
  diagnostics: CheckDiagnostic[];
  files: { file: string; path: string; standard: boolean; main: boolean }[];
  /** Before contract 4, empty when the file has errors. */
  imports: { target: string; quoted: boolean; path: string | null }[];
}

export interface Overlay {
  /** The file whose content is replaced. */
  path: string;
  /** The file that holds the content to use instead. */
  content: string;
}

export interface CheckOptions {
  /** Content to use for the checked file itself: `--overlay` covers imported files only. */
  text?: string;
  overlays?: Overlay[];
  signal?: AbortSignal;
}

/** Runs a question about a file, and returns the JSON the compiler prints. */
function ask<T>(compiler: string, question: string[], file: string, options: CheckOptions, valid: (answer: Partial<T>) => boolean): Promise<T> {
  const { text, overlays = [], signal } = options;
  const args = [...question, "--json", ...(text === undefined ? [] : ["--stdin"]), file];
  for (const o of overlays) {
    args.push("--overlay", `${o.path}=${o.content}`);
  }
  return new Promise((resolve, reject) => {
    const child = execFile(
      compiler,
      args,
      { cwd: path.dirname(file), timeout: 60000, maxBuffer: 64 * 1024 * 1024, signal },
      (err, stdout, stderr) => {
        // Exit code 2 means "errors were found"; the JSON is complete then too.
        try {
          const result = JSON.parse(stdout) as Partial<T>;
          if (valid(result)) {
            resolve(result as T);
            return;
          }
        } catch {
          // fall through to the error
        }
        reject(err && !stderr ? err : new Error(stderr.trim() || `${question.join(" ")} printed no JSON`));
      }
    );
    if (text !== undefined) {
      child.stdin?.on("error", () => undefined); // it exited early; the callback says why
      child.stdin?.end(text);
    }
  });
}

/** `library`: only for a compiler with the feature `check-library`. */
export async function runCheck(compiler: string, file: string, options: CheckOptions & { library?: boolean } = {}): Promise<CheckResult> {
  const question = options.library ? ["--check", "--library"] : ["--check"];
  const result = await ask<CheckResult>(compiler, question, file, options, (r) => Array.isArray(r.diagnostics));
  return { ...result, files: result.files ?? [], imports: result.imports ?? [] };
}

/** Only for a compiler with the feature `symbols`. */
export function runSymbols(compiler: string, file: string, options: CheckOptions = {}): Promise<SymbolsResult> {
  return ask<SymbolsResult>(compiler, ["--symbols"], file, options, (r) => Array.isArray(r.symbols));
}

/** Lets a few tasks run at a time; the others wait their turn. */
export class Limiter {
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly max: number) {}

  /** `first`: before those that already wait. */
  async run<T>(task: () => Promise<T>, first = false): Promise<T> {
    if (this.active >= this.max) {
      // The finished task hands over its place.
      await new Promise<void>((resolve) => (first ? this.waiting.unshift(resolve) : this.waiting.push(resolve)));
    } else {
      this.active++;
    }
    try {
      return await task();
    } finally {
      const next = this.waiting.shift();
      if (next) {
        next();
      } else {
        this.active--;
      }
    }
  }
}

/**
 * Whether a file is a library: it defines something and has no `func main`.
 * An empty file, or one with only statements, is a program that lacks its main.
 */
export function isLibrary(source: string): boolean {
  return /^(?:private\s+|pub\s+)?(?:danger\s+)?(?:func|struct|cstruct|enum|errors|const|extern)\b/m.test(source) && !/^(?:pub\s+)?func\s+main\b/m.test(source);
}

const NO_MAIN = "E0583";

/** For a compiler before 0.20.3, which has no `--check --library`. */
export function dropNoMainForLibrary(diagnostics: CheckDiagnostic[], source: string): CheckDiagnostic[] {
  return isLibrary(source) ? diagnostics.filter((d) => d.id !== NO_MAIN) : diagnostics;
}
