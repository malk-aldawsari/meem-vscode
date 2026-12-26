// The compiler's `--check --json` output (docs/tools-contract.md of the
// compiler). No vscode import, so it can be unit-tested directly.
import { execFile } from "child_process";
import * as path from "path";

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

export function runCheck(compiler: string, file: string, options: CheckOptions = {}): Promise<CheckResult> {
  const { text, overlays = [], signal } = options;
  const args = ["--check", "--json", ...(text === undefined ? [] : ["--stdin"]), file];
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
          const result = JSON.parse(stdout) as CheckResult;
          if (Array.isArray(result.diagnostics)) {
            resolve({ ...result, files: result.files ?? [] });
            return;
          }
        } catch {
          // fall through to the error
        }
        reject(err && !stderr ? err : new Error(stderr.trim() || "the compiler's check printed no JSON"));
      }
    );
    if (text !== undefined) {
      child.stdin?.on("error", () => undefined); // it exited early; the callback says why
      child.stdin?.end(text);
    }
  });
}

/** A column counted in code points (1-based) as a UTF-16 offset (0-based). */
export function utf16Offset(line: string, column: number): number {
  let offset = 0;
  let seen = 1;
  for (const ch of line) {
    if (seen >= column) {
      break;
    }
    offset += ch.length;
    seen++;
  }
  return offset;
}

/** Lets a few tasks run at a time; the others wait their turn. */
export class Limiter {
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly max: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) {
      await new Promise<void>((resolve) => this.waiting.push(resolve)); // the finished task hands over its place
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

const NO_MAIN = "E0583";

/**
 * `--check` treats the file it is given as a program, so a library (a file of
 * definitions meant to be imported) is reported as having no `func main()`.
 * That is not an error in a library, so it is dropped when the file defines
 * something.
 */
export function dropNoMainForLibrary(diagnostics: CheckDiagnostic[], source: string): CheckDiagnostic[] {
  const definesSomething = /^(?:private\s+)?(?:danger\s+)?(?:func|struct|cstruct|enum|errors|const|extern)\b/m.test(source);
  return definesSomething ? diagnostics.filter((d) => d.id !== NO_MAIN) : diagnostics;
}
