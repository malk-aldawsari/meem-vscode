// The questions an editor asks: what can be written here, what is this name,
// where is it defined. No vscode import.
import { Answer, ListedSymbol, Place } from "./answer";
import { accepts, fieldsOf, parameterOf, Ref, Value } from "./binder";
import { Param, Sym } from "./declarations";
import { alwaysQualified, BuiltinSignature } from "./info";
import { insideOpaque, Line, rowOf, Token } from "./lexer";
import { Project } from "./project";
import { fits, show, strip, Type } from "./types";

/** The role that `--list-keywords` gives to `take`. */
const TAKE = "take_modifier";

export type ItemKind = Sym["kind"] | "keyword" | "type";

export interface Item {
  label: string;
  kind: ItemKind;
  detail?: string;
  doc?: string;
  /** Lower comes first. */
  rank: number;
  /** Completing it should open a bracket. */
  call?: boolean;
}

/** `type`: at the place asked about; a string when the compiler said it. */
export function describe(sym: Sym, type?: Type | string): string {
  const typed = (t: Type | string | undefined) => (t ? ` ${typeof t === "string" ? t : show(t)}` : "");
  switch (sym.kind) {
    case "function":
      return `${before(sym)}${sym.extern ? "extern " : ""}func ${signature(sym)}`;
    case "struct":
      return [`struct ${generic(sym)}:`, ...sym.children!.map((f) => `    ${f.name}${typed(f.type)}${f.value ? ` = ${f.value}` : ""}`)].join("\n");
    case "enum":
      return [`enum ${generic(sym)}:`, ...sym.children!.map((m) => `    ${member(m)}`)].join("\n");
    case "member":
      return `${sym.parent!.name}.${member(sym)}`;
    case "constant":
      return `const ${sym.name}${typed(type ?? sym.type)}${sym.value ? ` = ${sym.value}` : ""}`;
    case "error":
      return `error.${sym.name}`;
    case "field":
      return `${sym.parent!.name}.${sym.name}${typed(type ?? sym.type)}`;
    case "module":
      return `module ${sym.name}`;
    case "builtin":
      return sym.signatures!.map((s) => s.label).join("\n") || sym.name;
    case "typeParameter":
      return `${sym.name} (type parameter)`;
    default:
      return `${sym.name}${typed(type ?? sym.type)}`;
  }
}

function generic(sym: Sym): string {
  return sym.name + (sym.typeParams?.length ? `[${sym.typeParams.join(", ")}]` : "");
}

const before = (sym: Sym) => (sym.isPublic ? "pub " : sym.isPrivate ? "private " : "");

function member(m: Sym): string {
  return m.name + (m.params ? `(${m.params.map(param).join(", ")})` : "") + (m.value ? ` = ${m.value}` : "");
}

function param(p: Param): string {
  return `${p.name}${p.type ? ` ${p.ref ? "&" : p.take ? "take " : ""}${show(p.type)}` : ""}`;
}

function returnType(sym: Sym): string {
  const r = sym.ret ? show(sym.ret) : "void";
  return r === "void" ? "" : ` ${r}`;
}

function signature(sym: Sym): string {
  return `${generic(sym)}(${sym.params!.map(param).join(", ")})${returnType(sym)}`;
}

const docText = (sym: Sym) => sym.doc.join("  \n") || undefined;

/** The logical line at an offset, and how many of its tokens begin before it. */
function lineAt(lines: Line[], offset: number): { line: Line; count: number } | undefined {
  let line: Line | undefined;
  for (const l of lines) {
    if (l.start >= offset) {
      break;
    }
    line = l;
  }
  return line && { line, count: line.tokens.filter((t) => t.start < offset).length };
}

// ---------------------------------------------------------------- completion

export function complete(project: Project, file: string, offset: number): Item[] {
  const b = project.binding(file);
  if (!b) {
    return [];
  }
  const { lexed } = b.decls;
  if (insideOpaque(lexed, offset)) {
    return [];
  }
  const at = lineAt(lexed.lines, offset);
  const sameRow = at && rowOf(lexed, offset) === rowOf(lexed, at.line.tokens[Math.max(0, at.count - 1)].start);
  const before = at ? at.line.tokens.slice(0, at.count) : [];
  const last = before[before.length - 1];
  const prefix = last && last.end >= offset ? last : undefined;
  if (prefix && (prefix.kind === "number" || prefix.kind === "float")) {
    return [];
  }
  const typed = prefix?.kind === "ident" ? before.slice(0, -1) : before;
  const prev = typed[typed.length - 1];
  if (prev?.text === "." && prev.kind === "op") {
    // In a type only a module stands before a dot: `units &collections.`
    const name = typed[typed.length - 2];
    const named = name?.kind === "ident" && typed[typed.length - 3]?.text !== "." && (b.refs.get(name.start)?.sym.kind ?? "module") === "module";
    const module = named ? project.module(file, name.text) : undefined;
    return afterDot(project, file, module ? { sym: module } : b.receivers.get(prev.start));
  }
  if (sameRow && typed[0]?.text === "import") {
    return typed.length === 1 ? project.importable(file).map((label) => ({ label, kind: "module", rank: 0 })) : [];
  }
  if (sameRow && prev?.kind === "ident" && ["func", "struct", "cstruct", "enum", "const", "as"].includes(prev.text)) {
    return []; // a new name
  }
  return names(project, file, offset, sameRow && afterParameter(typed));
}

/** Whether what follows is the type of a parameter: `func add(units &dynlist[Unit], unit |`. */
function afterParameter(tokens: Token[]): boolean {
  const func = tokens.findIndex((t) => t.text === "func");
  if (func < 0 || !tokens.slice(0, func).every((t) => ["pub", "private", "danger", "extern"].includes(t.text) || t.kind === "string")) {
    return false;
  }
  let depth = 0;
  for (const t of tokens) {
    depth += t.kind !== "op" ? 0 : "([{".includes(t.text) ? 1 : ")]}".includes(t.text) ? -1 : 0;
  }
  const before = tokens[tokens.length - 2];
  return depth === 1 && tokens[tokens.length - 1].kind === "ident" && before.kind === "op" && (before.text === "(" || before.text === ",");
}

function afterDot(project: Project, file: string, v: Value | undefined): Item[] {
  if (!v) {
    return [];
  }
  if (v.sym?.kind === "module") {
    return v.sym.target ? project.exports(v.sym.target).map((s) => item(s, 0)) : [];
  }
  if (v.sym?.kind === "enum") {
    return v.sym.children!.map((m) => item(m, 0));
  }
  const type = strip(v.type);
  if (!type || v.sym) {
    return [];
  }
  if (type.k === "name" && type.name === "error" && !type.file) {
    const seen = new Set<string>();
    return project.errorsOf(file).filter((e) => !seen.has(e.name) && seen.add(e.name)).map((e) => item(e, 0));
  }
  const fields = fieldsOf(project, type).map(
    (f): Item => ({ label: f.name, kind: "field", detail: f.type && show(f.type), doc: f.sym && docText(f.sym), rank: 0 })
  );
  return [...fields, ...callableOn(project, file, type)];
}

/** `value.fn(...)` is `fn(value, ...)`: what takes such a value first. */
function callableOn(project: Project, file: string, type: Type): Item[] {
  if (type.k !== "name") {
    return [];
  }
  const own = visible(project, file).filter((s) => {
    const first = s.kind === "function" ? strip(s.params![0]?.type) : undefined;
    return (
      first?.k === "name" &&
      (s.typeParams?.includes(first.name) ||
        (fits(first.name, type.name) && (type.file ? project.typeSymbol(first) === project.typeSymbol(type) : !project.typeSymbol(first))))
    );
  });
  const builtins = project.info.builtins.filter((f) =>
    f.signatures.some((s) => s.params[0]?.kind === "value" && !s.params[0].ref && fits(/^\w+/.exec(s.params[0].type)?.[0] ?? "", type.name))
  );
  return [...own.map((s) => item(s, 1)), ...builtins.map((f) => item(project.builtin(f.name)!, 2))];
}

function item(sym: Sym, rank: number): Item {
  const call = sym.kind === "function" || sym.kind === "builtin" || (sym.kind === "member" && !!sym.params);
  let detail: string | undefined;
  switch (sym.kind) {
    case "function":
      detail = signature(sym);
      break;
    case "member":
      detail = `${sym.parent!.name}.${member(sym)}`;
      break;
    case "builtin":
      detail = sym.signatures![0]?.label;
      break;
    case "struct":
    case "enum":
      detail = `${sym.kind} ${generic(sym)}`;
      break;
    case "error":
      break;
    default:
      detail = sym.type && show(sym.type);
  }
  return { label: sym.name, kind: sym.kind, detail, doc: docText(sym), rank, call };
}

/** Its own top-level names, and those of the modules it imports. */
function visible(project: Project, file: string): Sym[] {
  const decls = project.decls(file);
  const out = new Map<string, Sym>();
  for (const s of decls?.symbols ?? []) {
    if (s.kind !== "error") {
      out.set(s.name, s);
    }
  }
  for (const i of decls?.imports ?? []) {
    const target = project.importedFile(file, i);
    for (const s of target ? project.exports(target) : []) {
      if (!out.has(s.name)) {
        out.set(s.name, s);
      }
    }
  }
  return [...out.values()];
}

/** `parameter`: where its type is written, which is the only place where `take` is a word of the language. */
function names(project: Project, file: string, offset: number, parameter = false): Item[] {
  const b = project.binding(file)!;
  const { lexed, imports, bodies } = b.decls;
  const items = new Map<string, Item>();
  const add = (i: Item) => {
    if (!items.has(i.label)) {
      items.set(i.label, i);
    }
  };
  const rowText = lexed.text.slice(lexed.rowStarts[rowOf(lexed, offset)], offset);
  const body = bodies.find((f) => f.start <= offset && offset <= f.end);
  // Column 0 below a function is outside it.
  if (body && (/^\s/.test(rowText) || rowOf(lexed, offset) === rowOf(lexed, body.start))) {
    for (const l of b.locals) {
      if (l.start < offset && l.end !== offset && l.scope && l.scope.start <= offset && offset <= l.scope.end) {
        add(item(l, 0));
      }
    }
  }
  for (const i of imports) {
    add({ label: i.name, kind: "module", rank: 1 });
  }
  const own = new Set(b.decls.symbols);
  const qualified = alwaysQualified(project.info);
  for (const s of qualified ? own : visible(project, file)) {
    if (s.kind !== "error" && (s.end !== offset || s.file !== file)) {
      add(item(s, own.has(s) ? 1 : 3));
    }
  }
  for (const i of qualified ? imports : []) {
    const target = project.importedFile(file, i);
    for (const s of target ? project.exports(target) : []) {
      const found = item(s, 3);
      add({ ...found, label: `${i.name}.${found.label}` });
    }
  }
  for (const k of project.info.constants) {
    add({ label: k.word, kind: "constant", detail: k.type, doc: k.description, rank: 2 });
  }
  add({ label: "error", kind: "keyword", doc: "An error value: `error.Name`", rank: 2 });
  for (const k of project.info.keywords) {
    if (k.word !== "_" && (k.role !== TAKE || parameter)) {
      add({ label: k.word, kind: "keyword", doc: k.description, rank: 2 });
    }
  }
  for (const t of project.info.types) {
    add({ label: t.word, kind: "type", doc: t.description, rank: 2 });
  }
  for (const f of project.info.builtins) {
    add(item(project.builtin(f.name)!, 2));
  }
  return [...items.values()];
}

// ------------------------------------------------------------ signature help

export interface Signature {
  label: string;
  /** Offsets in the label. */
  params: [number, number][];
  doc?: string;
  variadic?: boolean;
}

export interface SignatureHelp {
  signatures: Signature[];
  active: number;
  activeParam: number;
}

function build(head: string, params: string[], tail: string, doc?: string): Signature {
  let label = `${head}(`;
  const spans: [number, number][] = [];
  params.forEach((p, i) => {
    label += i ? ", " : "";
    spans.push([label.length, label.length + p.length]);
    label += p;
  });
  return { label: `${label})${tail}`, params: spans, doc };
}

function builtinSignature(s: BuiltinSignature, doc?: string): Signature {
  const params: [number, number][] = [];
  let from = s.label.indexOf("(") + 1;
  for (const p of s.params) {
    const text = p.kind === "type" ? p.type : `${p.name} ${p.ref ? "&" : ""}${p.type}`;
    const start = s.label.indexOf(text, from);
    if (start >= 0) {
      from = start + text.length;
      params.push([start, from]);
    }
  }
  return { label: s.label, params, doc, variadic: s.params.some((p) => p.variadic) };
}

export function signatureHelp(project: Project, file: string, offset: number): SignatureHelp | undefined {
  const b = project.binding(file);
  const at = b && lineAt(b.decls.lexed.lines, offset);
  if (!b || !at || insideOpaque(b.decls.lexed, offset) === "comment") {
    return undefined;
  }
  const open: { index: number; commas: number }[] = [];
  const { tokens } = at.line;
  for (let i = 0; i < at.count; i++) {
    const t = tokens[i];
    if (t.kind !== "op") {
      continue;
    }
    if (t.text === "(" || t.text === "[" || t.text === "{") {
      open.push({ index: i, commas: 0 });
    } else if (t.text === ")" || t.text === "]" || t.text === "}") {
      open.pop();
    } else if (t.text === "," && open.length) {
      open[open.length - 1].commas++;
    }
  }
  for (let k = open.length - 1; k >= 0; k--) {
    const { index, commas } = open[k];
    if (tokens[index].text !== "(") {
      continue;
    }
    let n = index - 1;
    if (tokens[n]?.text === "]") {
      // explicit type arguments: box[i64](
      for (let depth = 0; n >= 0; n--) {
        depth += tokens[n].text === "]" ? 1 : tokens[n].text === "[" ? -1 : 0;
        if (depth === 0) {
          n--;
          break;
        }
      }
    }
    const name = tokens[n];
    const ref = name?.kind === "ident" ? b.refs.get(name.start) : undefined;
    if (!ref || ref.sym.start === name.start) {
      continue; // a plain bracket, or the definition itself
    }
    const signatures = signaturesOf(ref);
    if (!signatures.length) {
      continue;
    }
    const dot = tokens[n - 1]?.text === "." ? b.receivers.get(tokens[n - 1].start) : undefined;
    const viaValue = dot && !dot.sym && (ref.sym.kind === "function" || ref.sym.kind === "builtin");
    let activeParam = commas + (viaValue ? 1 : 0);
    const named = namedArgument(tokens, index, at.count);
    if (named && ref.sym.children) {
      const i = ref.sym.children.findIndex((f) => f.name === named);
      activeParam = i >= 0 ? i : activeParam;
    }
    const args = b.calls.get(tokens[index].start) ?? [];
    const fits = (s: Signature, i: number) =>
      (s.params.length > activeParam || !!s.variadic) && (ref.sym.kind !== "builtin" || accepts(ref.sym.signatures![i], args));
    let active = signatures.findIndex(fits);
    if (active < 0) {
      active = signatures.findIndex((s) => s.params.length > activeParam);
    }
    if (active < 0) {
      active = signatures.length - 1;
    }
    if (ref.sym.kind === "builtin") {
      activeParam = parameterOf(ref.sym.signatures![active], activeParam);
    }
    return { signatures, active, activeParam };
  }
  return undefined;
}

/** `y` in `point(x = 1, y = |`. */
function namedArgument(tokens: Token[], open: number, count: number): string | undefined {
  let start = open + 1;
  let depth = 0;
  for (let i = open + 1; i < count; i++) {
    const { text, kind } = tokens[i];
    if (kind !== "op") {
      continue;
    }
    depth += "([{".includes(text) ? 1 : ")]}".includes(text) ? -1 : 0;
    if (text === "," && depth === 0) {
      start = i + 1;
    }
  }
  return start + 1 < count && tokens[start].kind === "ident" && tokens[start + 1].text === "=" ? tokens[start].text : undefined;
}

function signaturesOf(ref: Ref): Signature[] {
  const { sym } = ref;
  const doc = docText(sym);
  switch (sym.kind) {
    case "function":
      return [build(generic(sym), sym.params!.map(param), returnType(sym), doc)];
    case "struct":
      return [
        build(generic(sym), sym.children!.map((f) => `${f.name}${f.type ? ` ${show(f.type)}` : ""}${f.value ? ` = ${f.value}` : ""}`), "", doc),
      ];
    case "member":
      return sym.params ? [build(`${sym.parent!.name}.${sym.name}`, sym.params.map(param), "", doc)] : [];
    case "enum":
      return [build(sym.name, ["number i64"], ` (${sym.name}, error?)`, doc)];
    case "builtin":
      return sym.signatures!.map((s) => builtinSignature(s, doc));
    default: {
      const t = strip(ref.type ?? sym.type);
      return t?.k === "func" ? [build(sym.name, t.params.map(show), show(t.ret) === "void" ? "" : ` ${show(t.ret)}`, doc)] : [];
    }
  }
}

// ---------------------------------------------------------- hover, definition

export interface Hover {
  code: string;
  doc?: string;
  start: number;
  end: number;
}

export function refAt(project: Project, file: string, offset: number): Ref | undefined {
  const b = project.binding(file);
  for (const r of b?.refs.values() ?? []) {
    if (r.start <= offset && offset <= r.end) {
      // `a.b`: between two names the one that starts here wins.
      return b!.refs.get(offset) ?? r;
    }
  }
  return undefined;
}

/** A name in the editor. `listed` is there when the compiler told what it is. */
export interface Named {
  sym: Sym;
  start: number;
  end: number;
  type?: Type | string;
  listed?: ListedSymbol;
}

/** What the compiler says of a name; and what this extension makes of it where the compiler has no answer, as in a function with a syntax error. */
export function nameAt(project: Project, file: string, offset: number, answer?: Answer): Named | undefined {
  const told = answer?.at(offset);
  const own = refAt(project, file, offset);
  if (!told || (told.symbol.kind === "module" && own?.sym.kind === "module")) {
    return own;
  }
  if (own && told.symbol.kind === "variable" && !told.symbol.definition) {
    return { ...own, type: told.symbol.type ?? own.type }; // `err` in the block of an `iferr`
  }
  const { symbol, start, end } = told;
  const sym = answer!.sym(symbol);
  // For a field of `Box[T]` the compiler gives `T`; the place itself may say more.
  const generic = symbol.kind === "field" && !!sym.parent?.typeParams?.length;
  // It writes `Handle[struct Unit]` for a struct as an argument, which no program does.
  const type = (generic && own?.type) || (symbol.type?.replace(/(?<=[[(,] ?)(?:struct|enum) (?=[\p{L}_])/gu, "") ?? own?.type);
  return { sym, start, end, type, listed: symbol };
}

function codeOf({ sym, type, listed }: Named): string {
  if (sym.kind === "function" && listed?.signature) {
    return `${before(sym)}${listed.kind === "extern" ? "extern " : ""}${listed.signature}`;
  }
  // Only the compiler knows it: the fields of a tuple, for one.
  const inside = listed?.container ? `${listed.container}.` : "";
  if (sym.kind === "field" && !sym.parent) {
    return `${inside}${sym.name}${type ? ` ${typeof type === "string" ? type : show(type)}` : ""}`;
  }
  if (sym.kind === "member" && !sym.parent) {
    return `${inside}${listed?.signature ?? sym.name}`;
  }
  if ((sym.kind === "struct" || sym.kind === "enum") && !sym.children) {
    return `${sym.kind} ${sym.name}`;
  }
  return describe(sym, type);
}

export function hover(project: Project, file: string, offset: number, answer?: Answer): Hover | undefined {
  const b = project.binding(file);
  if (!b) {
    return undefined;
  }
  const found = nameAt(project, file, offset, answer);
  if (found) {
    const { sym, start, end, listed } = found;
    const doc = sym.kind === "module" && sym.target ? moduleDoc(project, sym.target) : listed?.doc.join("  \n") || docText(sym);
    return { code: codeOf(found), doc, start, end };
  }
  const at = lineAt(b.decls.lexed.lines, offset + 1);
  const t = at?.line.tokens.find((k) => k.kind === "ident" && k.start <= offset && offset <= k.end);
  if (!t || at?.line.tokens[at.line.tokens.indexOf(t) - 1]?.text === ".") {
    return undefined;
  }
  const { info } = project;
  const word =
    (t.text !== "take" || afterParameter(at!.line.tokens.slice(0, at!.line.tokens.indexOf(t)))) &&
    (info.types.find((w) => w.word === t.text && w.description) ?? info.constants.find((w) => w.word === t.text) ?? info.keywords.find((w) => w.word === t.text));
  return word ? { code: word.word, doc: word.description, start: t.start, end: t.end } : undefined;
}

/** The names a module offers: the most useful thing to say about it. */
function moduleDoc(project: Project, target: string): string | undefined {
  const names = project.exports(target).map((s) => `\`${s.name}\``);
  return names.length ? names.join(", ") : undefined;
}

export function definition(project: Project, file: string, offset: number, answer?: Answer): Place | undefined {
  const sym = nameAt(project, file, offset, answer)?.sym;
  if (!sym) {
    return undefined;
  }
  if (sym.kind === "module") {
    return sym.target && !project.isStub(sym.target) ? { file: sym.target, start: 0, end: 0 } : undefined;
  }
  return sym.start >= 0 && !project.isStub(sym.file) ? { file: sym.file, start: sym.start, end: sym.end } : undefined;
}
