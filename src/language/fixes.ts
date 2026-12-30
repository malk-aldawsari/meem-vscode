// What to write instead, where the compiler's message says it: `copy(a)` where a
// list moved (E0627, E0636), and `dynlist` or `dynmap` where a list or a map that
// the program changes is made (E0610, E0611). No vscode import.
import type { CheckDiagnostic } from "../check";
import { Cursor, parseType } from "./declarations";
import { Lexed, Line, rowOf, Token } from "./lexer";
import type { Project } from "./project";
import { show, Type } from "./types";

/** Offsets in the text that was checked. */
export interface Replacement {
  start: number;
  end: number;
  text: string;
}

export interface Fix {
  title: string;
  edits: Replacement[];
}

/** More than one when the message leaves a choice; none when it is not certain what to write. */
export function fixesFor(project: Project, file: string, d: CheckDiagnostic): Fix[] {
  const lexed = project.decls(file)?.lexed;
  if (!lexed) {
    return [];
  }
  // Columns count characters, and offsets count UTF-16 units.
  const row = d.line - 1;
  const from = lexed.rowStarts[row] ?? lexed.text.length;
  const at = from + [...lexed.text.slice(from, lexed.rowStarts[row + 1])].slice(0, d.column - 1).join("").length;
  switch (d.id) {
    case "E0627":
    case "E0636":
      return copies(project, lexed, d, at);
    case "E0610":
    case "E0611":
      return dynamic(project, file, d, at);
    default:
      return [];
  }
}

// ------------------------------------------------------------------ copy(a)

function copies(project: Project, lexed: Lexed, d: CheckDiagnostic, at: number): Fix[] {
  const m = /on line (\d+)\b.*\bwrite copy\((\w+)\)/.exec(d.message);
  if (!m) {
    return [];
  }
  const [row, name] = [Number(m[1]) - 1, m[2]];
  const found: Token[] = [];
  for (const { tokens } of lexed.lines) {
    tokens.forEach((t, i) => {
      if (t.kind === "ident" && t.text === name && rowOf(lexed, t.start) === row && mayMove(project, tokens, i)) {
        found.push(t);
      }
    });
  }
  // On one line, the use that the message is about comes after the move.
  const moved = d.id === "E0627" ? found.filter((t) => t.start !== at) : found;
  return moved.map((t, i) => ({
    title: `Write copy(${name}) on line ${row + 1}${moved.length > 1 ? ` (${i + 1} of ${moved.length})` : ""}`,
    edits: [{ start: t.start, end: t.end, text: `copy(${name})` }],
  }));
}

/** Whether a name in a line can be where its value moves: not where it is read, called or given a value. */
function mayMove(project: Project, tokens: Token[], i: number): boolean {
  const next = tokens[i + 1]?.text;
  const prev = tokens[i - 1];
  if (prev?.text === "." || prev?.text === "&" || next === "." || next === "[" || next === "(" || next === "=") {
    return false;
  }
  let depth = 0;
  for (let k = i - 1; k >= 0; k--) {
    const { text, kind } = tokens[k];
    if (kind !== "op") {
      continue;
    }
    if (")]}".includes(text)) {
      depth++;
    } else if ("([{".includes(text) && depth-- === 0) {
      const callee = tokens[k - 1];
      const builtin = text === "(" && callee?.kind === "ident" && tokens[k - 2]?.text !== "." && project.builtin(callee.text);
      // A built-in only reads what it is given, except for what goes into a list.
      return !builtin || ["append", "insert"].includes(callee.text);
    }
  }
  return true;
}

// ------------------------------------------------------------------ dynlist

function dynamic(project: Project, file: string, d: CheckDiagnostic, at: number): Fix[] {
  const m = /^'(\w+)' is a (list|map), and/.exec(d.message);
  const b = project.binding(file);
  // The compiler points at the name, or for `q[0] = 5` at its bracket.
  const line = b && [...b.decls.lexed.lines].reverse().find((l) => l.start <= at);
  const used = line?.tokens.filter((t) => t.kind === "ident" && t.text === m?.[1] && t.start <= at).pop();
  const sym = used && b!.refs.get(used.start)?.sym;
  const body = sym && b!.decls.bodies.find((f) => f.start <= sym.start && sym.start < f.end);
  if (!m || !b || !sym || !body) {
    return [];
  }
  const [, name, kind] = m;
  const { text } = b.decls.lexed;
  if (sym.kind === "parameter") {
    const p = body.symbol.params?.find((q) => q.name === name);
    const word = p?.ref && typeWord(p.type, kind);
    return word ? [{ title: `Make '${name}' a dyn${kind}: ${name} &dyn${show(p.type!)}`, edits: [{ ...word, text: `dyn${kind}` }] }] : [];
  }
  if (sym.kind !== "variable" || sym.type?.k === "optional") {
    return [];
  }
  const edits: Replacement[] = [];
  let title = "";
  for (const l of body.lines) {
    for (const i of givenAt(l, (t) => b.refs.get(t.start)?.sym === sym)) {
      const made = i.plain && remade(text, file, l, i.index, kind);
      if (!made) {
        return []; // a loop's item, or one of several results: it is not made here
      }
      edits.push(...made.edits);
      title ||= made.title;
    }
  }
  return edits.length ? [{ title: `Make '${name}' a dyn${kind}: ${title}`, edits }] : [];
}

function typeWord(type: Type | undefined, kind: string): { start: number; end: number } | undefined {
  return type?.k === "name" && type.name === kind && type.start !== undefined ? { start: type.start, end: type.start + kind.length } : undefined;
}

/** Where a line gives the variable a value; `plain`: with `name = value` or `name type = value`. */
function givenAt(line: Line, isIt: (t: Token) => boolean): { index: number; plain: boolean }[] {
  const { tokens } = line;
  const out: { index: number; plain: boolean }[] = [];
  let depth = 0;
  tokens.forEach((t, index) => {
    if (t.kind === "op" && "([{".includes(t.text)) {
      depth++;
    } else if (t.kind === "op" && ")]}".includes(t.text)) {
      depth--;
    } else if (depth === 0 && t.kind === "ident" && isIt(t)) {
      const starts = index === 0 || tokens[index - 1].text === ":";
      const c = new Cursor(tokens);
      c.i = index + 1;
      if (starts && (c.is("=") || (c.isName() && parseType(c, "") && c.is("=")))) {
        out.push({ index, plain: true });
      } else if (tokens[0].text === "loop" ? index < tokens.findIndex((k) => k.text === "in") : severalNames(tokens, index)) {
        out.push({ index, plain: false });
      }
    }
  });
  return out;
}

/** `a` or `b` in `a, b = f()`. */
function severalNames(tokens: Token[], index: number): boolean {
  const equals = tokens.findIndex((t) => t.text === "=" && t.kind === "op");
  return index < equals && tokens.slice(0, equals).every((t, i) => (i % 2 ? t.text === "," : t.kind === "ident"));
}

/** The edits that make the value of `name = value` one that changes, and how the line then reads. */
function remade(text: string, file: string, line: Line, index: number, kind: string): Fix | undefined {
  const c = new Cursor(line.tokens);
  const name = c.tokens[index];
  c.i = index + 1;
  const type = c.is("=") ? undefined : parseType(c, file);
  c.take("=");
  const value = c.tokens.slice(c.i);
  const [first, last] = [value[0], value[value.length - 1]];
  if (!first) {
    return undefined;
  }
  const word = typeWord(type, kind);
  if (type && !word) {
    return undefined;
  }
  const edits: Replacement[] = [];
  const literal = first.kind === "op" && first.text === (kind === "list" ? "[" : "{") && closing(value) === value.length - 1;
  if (literal && value.length === 2) {
    if (!type) {
      return undefined; // its item type is not written, which is an error of its own
    }
    edits.push({ start: name.end, end: last.end, text: ` = dyn${show(type)}()` });
  } else {
    if (word) {
      edits.push({ ...word, text: `dyn${kind}` });
    }
    if (literal) {
      edits.push({ start: first.start, end: first.end, text: `dyn${kind}(` }, { start: last.start, end: last.end, text: ")" });
    } else if (first.text !== `dyn${kind}`) {
      edits.push({ start: first.start, end: first.start, text: "copy(" }, { start: last.end, end: last.end, text: ")" });
    }
  }
  const start = name.start;
  let after = text.slice(start, last.end);
  for (const e of [...edits].reverse()) {
    after = after.slice(0, e.start - start) + e.text + after.slice(e.end - start);
  }
  const row = after.replace(/\s+/g, " ");
  return { title: row.length > 60 ? `${row.slice(0, 57)}...` : row, edits };
}

/** The index of the bracket that closes the first token. */
function closing(tokens: Token[]): number {
  let depth = 0;
  return tokens.findIndex((t) => {
    depth += t.kind !== "op" ? 0 : "([{".includes(t.text) ? 1 : ")]}".includes(t.text) ? -1 : 0;
    return depth === 0;
  });
}

// --------------------------------------------------------------- older syntax

/** The release that changed what this error is about, when the error shows that the file was written before it. */
export function writtenBefore(d: CheckDiagnostic, fixes: Fix[]): number | undefined {
  // "'!' became 'not' in 0.22", "'global' was removed in 0.20.0", "… needs an allocator since 0.20.0"
  const said = /(?:\bbecame\b.* in|\bremoved in|\bsince) 0\.(\d+)/.exec(d.message);
  if (said) {
    return Number(said[1]);
  }
  // `sqrt(2)` without its module, and `free` of what is freed by itself.
  if (d.id === "E0634" || d.id === "E0612") {
    return 22;
  }
  // A list that is empty, or lent, only to be filled: before 0.22 it was made so.
  const filled = fixes.some((f) => f.edits.some((e) => /^ = dyn/.test(e.text)) || /: \w+ &dyn/.test(f.title));
  return filled ? 22 : undefined;
}
