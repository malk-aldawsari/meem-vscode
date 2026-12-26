// Asks the compiler whether a rename keeps the program as it was: each touched
// file is checked as it is and as it would be, and new problems refuse it.
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { CheckResult, isLibrary, Overlay, runCheck } from "./check";

export interface Change {
  file: string;
  before: string;
  after: string;
}

const MAX_CHECKED = 40;

function problems(r: CheckResult): Map<string, number> {
  const count = new Map<string, number>();
  for (const d of r.diagnostics) {
    const key = `${d.path}|${d.id}`;
    count.set(key, (count.get(key) ?? 0) + 1);
  }
  return count;
}

/**
 * The first new problem, or undefined when there is none.
 * `programs`: unchanged files that import a changed one. `unsaved`: files edited but not saved.
 */
export async function newProblem(
  compiler: string,
  changes: Change[],
  programs: Change[] = [],
  unsaved: { file: string; text: string }[] = [],
  canCheckLibrary = false
): Promise<string | undefined> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meem-rename-"));
  try {
    let n = 0;
    const overlay = (file: string, text: string): Overlay => {
      const content = path.join(dir, `${n++}.me`);
      fs.writeFileSync(content, text);
      return { path: file, content };
    };
    const others = unsaved.filter((u) => !changes.some((c) => c.file === u.file)).map((u) => overlay(u.file, u.text));
    const before = [...others, ...changes.map((c) => overlay(c.file, c.before))];
    const after = [...others, ...changes.map((c) => overlay(c.file, c.after))];
    const queue = [...changes, ...programs].slice(0, MAX_CHECKED);
    let found: string | undefined;
    const work = async () => {
      for (let c = queue.shift(); c && !found; c = queue.shift()) {
        const library = canCheckLibrary && isLibrary(c.before);
        const [a, b] = [
          await runCheck(compiler, c.file, { text: c.before, overlays: before, library }),
          await runCheck(compiler, c.file, { text: c.after, overlays: after, library }),
        ];
        const known = problems(a);
        for (const d of b.diagnostics) {
          const key = `${d.path}|${d.id}`;
          const left = known.get(key) ?? 0;
          if (left === 0) {
            found = `${path.basename(d.path ?? c.file)}:${d.line}: ${d.message}`;
            break;
          }
          known.set(key, left - 1);
        }
      }
    };
    await Promise.all([work(), work()]);
    return found;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
