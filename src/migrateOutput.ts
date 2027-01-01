// What `meem migrate` prints, which has no JSON form. No vscode import.

export interface Place {
  file: string;
  /** 1-based; undefined when the tool does not know it. */
  line?: number;
  message: string;
}

export interface MigrateOutput {
  /** The version it takes the program to be written for. */
  source?: string;
  /** What it says about a version that it only guessed. */
  notes: string[];
  /** The files that it changed, or would change. */
  changed: string[];
  /** What it cannot rewrite: then nothing was written. Lines are those of the original. */
  left: Place[];
  /** What to look at afterwards. Lines are those of the new text. */
  look: Place[];
}

export function parseMigrate(stdout: string): MigrateOutput {
  const out: MigrateOutput = { notes: [], changed: [], left: [], look: [] };
  let open: Place | undefined;
  let byHand = false;
  for (const line of stdout.split(/\r?\n/)) {
    let m: RegExpExecArray | null;
    if ((m = /^written for ([\d.]+)(?: or [\d.]+)?/.exec(line))) {
      out.source = m[1];
      // For a program in this syntax already (from 0.25 on), errors follow with no heading.
      byHand = line.includes("nothing to rewrite");
    } else if ((m = /^note: (.*)/.exec(line))) {
      out.notes.push(m[1]);
    } else if (line.startsWith("nothing was written:")) {
      byHand = true;
    } else if ((m = /^look at (.+?\.me)(?:, line (\d+))?: (.*)/.exec(line))) {
      out.look.push({ file: m[1], line: m[2] ? Number(m[2]) : undefined, message: m[3] });
    } else if (open && /^ {2}\S/.test(line)) {
      open.message += (open.message ? "\n" : "") + line.trim();
    } else if (byHand && (m = /^(.+?\.me)(?::(\d+))?: /.exec(line))) {
      open = { file: m[1], line: m[2] ? Number(m[2]) : undefined, message: "" };
      out.left.push(open);
    } else if ((m = /^(.+?\.me): (?:would change|changed; )/.exec(line))) {
      out.changed.push(m[1]);
    }
  }
  return out;
}
