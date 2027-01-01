// What to write instead, where the compiler's message says it: `copy(a)` where a
// list moved (E0627, E0636), and `dynlist` or `dynmap` where a list or a map that
// the program changes is made (E0610, E0611); `try` or `iferr:` at a call that may
// fail (E0670); `pub` before a name that another file uses (E0656, E0661, E0666);
// a `&` that a built-in does not take (E0658); and `copy(q[a:b])` where a part of
// a list is kept (E0699). No vscode import.
import type { CheckDiagnostic } from "../check";
import { Binding, succeeded } from "./binder";
import { Cursor, parseType } from "./declarations";
import { Lexed, Line, rowOf, Token } from "./lexer";
import { showsOnlyPub } from "./info";
import type { Project } from "./project";
import { isVoid, show, Type } from "./types";

/** Offsets in the text that was checked. */
export interface Replacement {
  start: number;
  end: number;
  text: string;
  /** Another file than the one with the error. */
  file?: string;
}

export interface Fix {
  title: string;
  edits: Replacement[];
}

/** More than one when the message leaves a choice; none when it is not certain what to write. */
export function fixesFor(project: Project, file: string, said: CheckDiagnostic): Fix[] {
  const d = plain(said);
  const lexed = project.decls(file)?.lexed;
  if (!lexed) {
    return [];
  }
  const at = offsetOf(lexed, d);
  switch (d.id) {
    case "E0627":
    case "E0636":
      return copies(project, lexed, d, at);
    case "E0610":
    case "E0611":
      return dynamic(project, file, d, at);
    case "E0670":
      return handled(project, file, at);
    case "E0656":
    case "E0661":
    case "E0666":
      return shown(project, file, d);
    case "E0658":
      return lexed.text[at] === "&" ? [{ title: "Remove the '&'", edits: [{ start: at, end: at + 1, text: "" }] }] : [];
    case "E0699":
      return kept(lexed, at);
    default:
      return [];
  }
}

// Columns count characters, and offsets count UTF-16 units.
function offsetOf(lexed: Lexed, d: CheckDiagnostic): number {
  const row = d.line - 1;
  const from = lexed.rowStarts[row] ?? lexed.text.length;
  return from + [...lexed.text.slice(from, lexed.rowStarts[row + 1])].slice(0, d.column - 1).join("").length;
}

/** In a function that nothing calls, the compiler puts every error under one number, after a few words. */
function plain(d: CheckDiagnostic): CheckDiagnostic {
  const message = d.message.replace(/^\(in a function that was never called\) /, "");
  if (message === d.message) {
    return d;
  }
  const id = / may fail: write 'try' before it/.test(message)
    ? "E0670"
    : / takes what it changes with no '&'/.test(message)
      ? "E0658"
      : /^'\w+' is a list, and/.test(message)
        ? "E0610"
        : /^'\w+' is a map, and/.test(message)
          ? "E0611"
          : / fails returns its error alone/.test(message)
            ? "E0675"
            : / is read in its place, and is not kept/.test(message)
              ? "E0699"
              : d.id;
  return { ...d, id, message };
}

// ------------------------------------------------------------ try and iferr:

interface FallibleCall {
  b: Binding;
  line: Line;
  /** The tokens of the line around the call. */
  before: Token[];
  call: Token[];
  /** The names that get what it returns; undefined when it is not given to names alone. */
  names?: Token[];
  /** How many values it gives, and their types; undefined when that is not known. */
  values?: (Type | undefined)[];
}

/** The call at `at`, when a line does nothing but it: only there `try` and `iferr:` can stand. */
function fallibleCall(project: Project, file: string, at: number): FallibleCall | undefined {
  const b = project.binding(file);
  const line = b && [...b.decls.lexed.lines].reverse().find((l) => l.start <= at);
  const { tokens } = line ?? { tokens: [] };
  const name = tokens.findIndex((t) => t.start === at && t.kind === "ident");
  if (!b || !line || name < 0) {
    return undefined;
  }
  // f(1)   m.f(1)   f[i64](1)   q[0].f(1): from the first name to the last bracket.
  let open = name + 1;
  if (tokens[open]?.text === "[") {
    open += closing(tokens.slice(open)) + 1;
  }
  if (tokens[open]?.text !== "(" || open + closing(tokens.slice(open)) !== tokens.length - 1) {
    return undefined;
  }
  let from = 0;
  let depth = 0;
  tokens.slice(0, name).forEach((t, i) => {
    depth += t.kind !== "op" ? 0 : "([{".includes(t.text) ? 1 : ")]}".includes(t.text) ? -1 : 0;
    if (depth === 0 && ((t.kind === "op" && t.text === "=") || (i === 0 && t.text === "return"))) {
      from = i + 1;
    }
  });
  const chain = tokens.slice(from, name);
  let inside = 0;
  const whole = chain.every((t, i) => {
    const was = inside;
    inside += t.kind !== "op" ? 0 : "([{".includes(t.text) ? 1 : ")]}".includes(t.text) ? -1 : 0;
    // Outside brackets only names and dots, and never two names side by side: `if f()`.
    return was > 0 || (t.kind === "ident" ? chain[i - 1]?.kind !== "ident" : ".([)]".includes(t.text));
  });
  if (!whole || inside !== 0 || (chain.length && chain[chain.length - 1].text !== ".")) {
    return undefined;
  }
  const before = tokens.slice(0, from);
  const returns = b.returns.get(tokens[open].start);
  const good = succeeded(returns);
  const values = !returns ? undefined : !good ? [] : good.k === "tuple" && (good === returns || (returns.k === "tuple" && returns.items.length > 2)) ? good.items : [good];
  return { b, line, before, call: tokens.slice(from), names: namesOf(before, file), values };
}

/** `a, b =`, `a =`, `a i64 =`, and nothing at all. */
function namesOf(before: Token[], file: string): Token[] | undefined {
  if (!before.length) {
    return [];
  }
  const left = before.slice(0, -1);
  if (before[before.length - 1].text !== "=" || left[0]?.kind !== "ident") {
    return undefined;
  }
  if (left.every((t, i) => (i % 2 ? t.text === "," : t.kind === "ident")) && left.length % 2) {
    return left.filter((_, i) => i % 2 === 0);
  }
  const c = new Cursor(left);
  c.i = 1;
  return parseType(c, file) && c.done ? [left[0]] : undefined;
}

/** `value, err = f()`: the error had a name of its own before 0.23. */
function namesTheError({ names, values }: FallibleCall): boolean {
  const last = names?.[names.length - 1]?.text ?? "";
  if (names?.length === 1 && last === "_") {
    return false; // `_ = f()` drops the error on purpose
  }
  return !!names?.length && (values ? names.length > values.length : names.length > 1 && /^err(or)?$/.test(last));
}

function handled(project: Project, file: string, at: number): Fix[] {
  const found = fallibleCall(project, file, at);
  if (!found || namesTheError(found)) {
    return []; // `meem migrate` rewrites it with the lines that follow
  }
  const { b, line, before, call, names, values } = found;
  const body = b.decls.bodies.find((f) => f.start <= at && at < f.end);
  if (!body) {
    return [];
  }
  const { text } = b.decls.lexed;
  const [first, last] = [call[0], call[call.length - 1]];
  const ret = body.symbol.ret;
  const fallible = !!ret && !isVoid(ret) && succeeded(ret) !== ret;
  const fixes: Fix[] = [];
  if (fallible) {
    fixes.push({ title: "Write 'try': pass the error to the caller", edits: [{ start: first.start, end: first.start, text: "try " }] });
  }
  const errTaken = b.locals.some((l) => l.name === "err" && l.scope && l.scope.start <= at && at < l.scope.end);
  const startsLine = text.slice(0, line.start).split("\n").pop()!.trim() === "" && line.tokens[0] === (before[0] ?? first);
  if (!names || errTaken || !startsLine) {
    return fixes;
  }
  const given = names.filter((n) => n.text !== "_");
  let block: string[] | undefined;
  if (fallible) {
    block = ["return err"];
  } else if (!given.length) {
    block = ["print(err)"];
  } else if (!ret || isVoid(ret)) {
    block = ["print(err)", "return"];
  } else {
    // It has a value to return: the names get one, and the function goes on.
    const zeros = names.map((n, i) => (n.text === "_" ? "" : `${n.text} = ${zero(values?.[i]) ?? "?"}`)).filter((z) => z);
    block = zeros.some((z) => z.endsWith("?")) ? undefined : ["print(err)", ...zeros];
  }
  if (block) {
    const indent = text.slice(0, line.start).split("\n").pop()!;
    const unit = indent.includes("\t") ? "\t" : "    ";
    const nl = text.indexOf("\n", last.end);
    const end = nl < 0 ? text.length : text[nl - 1] === "\r" ? nl - 1 : nl;
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    const under = block.map((l) => `${eol}${indent}${unit}${l}`).join("");
    fixes.push({
      title: "Write 'iferr:': handle the error here",
      edits:
        end === last.end
          ? [{ start: end, end, text: ` iferr:${under}` }]
          : [{ start: last.end, end: last.end, text: " iferr:" }, { start: end, end, text: under }],
    });
  }
  return fixes;
}

function zero(type: Type | undefined): string | undefined {
  if (type?.k === "optional") {
    return "nil";
  }
  if (type?.k !== "name" || type.qualifier || type.args.length) {
    return undefined;
  }
  return /^([iu]\d+|byte)$/.test(type.name) ? "0" : /^f\d+$/.test(type.name) ? "0.0" : { bool: "false", str: '""' }[type.name];
}

// ---------------------------------------------------------------------- pub

/** `pub` before a definition, in the file that has it. */
function shown(project: Project, file: string, d: CheckDiagnostic): Fix[] {
  let at: { file: string; row: number } | undefined;
  let what = "";
  if (d.id === "E0661") {
    const name = /^the error '(\w+)'/.exec(d.message)?.[1];
    for (const i of project.decls(file)?.imports ?? []) {
      const target = project.importedFile(file, i);
      const lexed = target && project.decls(target)?.symbols.find((s) => s.kind === "error" && s.name === name && !s.isPublic) && project.decls(target)?.lexed;
      const line = lexed && [...lexed.lines].reverse().find((l) => l.indent === 0 && l.tokens[0].text === "errors" && l.start < project.decls(target!)!.symbols.find((s) => s.kind === "error" && s.name === name)!.start);
      if (line) {
        at = { file: target!, row: rowOf(lexed!, line.start) };
        what = "errors:";
        break;
      }
    }
  } else {
    const r = d.related.find((k) => k.kind === "definition" && k.path);
    what = `'${/names the type '(\w+)'/.exec(d.message)?.[1] ?? /^'(\w+)'/.exec(d.message)?.[1]}'`;
    at = r && { file: r.path!, row: r.line - 1 };
  }
  const lexed = at && !project.isStandard(at.file) ? project.decls(at.file)?.lexed : undefined;
  const line = lexed?.lines.find((l) => rowOf(lexed, l.start) === at!.row);
  if (!line || !["func", "extern", "danger", "struct", "cstruct", "enum", "const", "errors"].includes(line.tokens[0].text)) {
    return [];
  }
  const where = at!.file === file ? "" : ` in ${at!.file.split(/[\\/]/).pop()}`;
  return [{ title: `Write 'pub' before ${what}${where}`, edits: [{ start: line.start, end: line.start, text: "pub ", file: at!.file }] }];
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

/** `a = q[1:]`: a part is read where it is, and a copy of it is a list to keep. `at` is its bracket. */
function kept(lexed: Lexed, at: number): Fix[] {
  const line = [...lexed.lines].reverse().find((l) => l.start <= at);
  const { tokens } = line ?? { tokens: [] };
  const open = tokens.findIndex((t) => t.start === at && t.text === "[");
  const close = open < 0 ? -1 : open + closing(tokens.slice(open));
  // Back to the first name: q   r.items   all[0]   deref(p).items
  let first = open - 1;
  for (; first >= 0; first--) {
    const t = tokens[first];
    if (t.kind === "op" && "])".includes(t.text)) {
      let depth = 1;
      while (depth && --first >= 0) {
        depth += tokens[first].kind !== "op" ? 0 : ")]}".includes(tokens[first].text) ? 1 : "([{".includes(tokens[first].text) ? -1 : 0;
      }
    } else if (t.kind === "ident") {
      if (tokens[first - 1]?.text !== ".") {
        break;
      }
      first--; // the dot
    } else {
      return [];
    }
  }
  if (first < 0 || close <= open || tokens[close + 1]?.text === ".") {
    return [];
  }
  if ([tokens[first - 1]?.text, tokens[close + 1]?.text].some((t) => /^([=!]=|[<>]=?)$/.test(t ?? ""))) {
    return []; // lists are not compared, and so neither are their copies
  }
  // What changes the list it is given would change the copy, which nobody sees.
  if (tokens[first - 1]?.text === "(" && ["append", "insert", "remove", "sort", "sort_by", "reverse", "swap", "reserve", "free"].includes(tokens[first - 2]?.text)) {
    return [];
  }
  const [start, end] = [tokens[first].start, tokens[close].end];
  const part = lexed.text.slice(start, end).replace(/\s+/g, " ");
  return [
    {
      title: `Write copy(${part.length > 40 ? `${part.slice(0, 37)}...` : part})`,
      edits: [{ start, end: start, text: "copy(" }, { start: end, end, text: ")" }],
    },
  ];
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
    const alone = body.symbol.params?.filter((q) => q.type === p?.type).length === 1; // not `a, b &list[i64]`
    const word = p?.ref && alone && typeWord(p.type, kind);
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

function oldCall(project: Project, file: string, d: CheckDiagnostic): boolean {
  const lexed = project.decls(file)?.lexed;
  const call = lexed && fallibleCall(project, file, offsetOf(lexed, d));
  return !!call && namesTheError(call);
}

/** The release that changed what this error is about, when the error shows that the file was written before it. */
export function writtenBefore(project: Project, file: string, given: CheckDiagnostic, fixes: Fix[]): number | undefined {
  const d = plain(given);
  if (/^'(try|iferr)' was removed/.test(d.message)) {
    return undefined; // removed in 0.19 and back in 0.23: the file is newer than this compiler
  }
  // "'!' became 'not' in 0.22", "'global' was removed in 0.20.0", "… needs an allocator since 0.20.0"
  const said = /(?:\bbecame\b.* in|\bremoved in|\bsince) 0\.(\d+)/.exec(d.message);
  if (said) {
    return Number(said[1]);
  }
  // `return 0, err`, and `value, err = f()`.
  if (d.id === "E0675" || (d.id === "E0670" && !fixes.length && oldCall(project, file, d))) {
    return 23;
  }
  // `sqrt(2)` without its module, and `free` of what is freed by itself.
  if (d.id === "E0634" || d.id === "E0612") {
    return 22;
  }
  // A list that is empty, or lent, only to be filled: before 0.22 it was made so.
  const filled = fixes.some((f) => f.edits.some((e) => /^ = dyn/.test(e.text)) || /: \w+ &dyn/.test(f.title));
  return filled ? 22 : undefined;
}

/**
 * Whether a file with errors takes an error from a call as one more value, or gives `nil` for
 * no error: the forms before 0.23. The compiler may stop at another error, such as a name
 * with no `pub`, before it says so.
 */
export function hasOldErrors(project: Project, file: string): boolean {
  const decls = project.decls(file);
  const lexed = decls?.lexed;
  if (!lexed || !showsOnlyPub(project.info)) {
    return false;
  }
  return lexed.lines.some(({ tokens, start }) => {
    const last = tokens[tokens.length - 1];
    if (tokens[0].text === "return") {
      const ret = decls!.bodies.find((b) => b.start <= start && start < b.end)?.symbol.ret;
      const values = succeeded(ret);
      if (last.text !== "nil" || tokens[tokens.length - 2].text !== "," || !ret || values === ret) {
        return false;
      }
      let depth = 0;
      const given = tokens.filter((t) => {
        depth += t.kind !== "op" ? 0 : "([{".includes(t.text) ? 1 : ")]}".includes(t.text) ? -1 : 0;
        return depth === 0 && t.text === ",";
      }).length + 1;
      return given === (ret.k === "tuple" ? ret.items.length : 1); // `nil` stands where the error is
    }
    if (last.text !== ")" || !tokens.some((t) => t.text === "=" && t.kind === "op")) {
      return false;
    }
    // The bracket that the last one closes, and the name before it.
    let depth = 0;
    let i = tokens.length - 1;
    for (; i >= 0; i--) {
      depth += tokens[i].kind !== "op" ? 0 : ")]}".includes(tokens[i].text) ? 1 : "([{".includes(tokens[i].text) ? -1 : 0;
      if (depth === 0) {
        break;
      }
    }
    const call = tokens[i - 1]?.kind === "ident" ? fallibleCall(project, file, tokens[i - 1].start) : undefined;
    return !!call && namesTheError(call);
  });
}
