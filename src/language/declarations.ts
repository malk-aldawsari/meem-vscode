// What a file declares: imports, functions, structs, enums, errors, constants.
import type { BuiltinSignature } from "./info";
import { lex, Lexed, Line, rowOf, Token } from "./lexer";
import { Type, VOID } from "./types";

export type SymbolKind =
  | "function"
  | "struct"
  | "enum"
  | "constant"
  | "error"
  | "field"
  | "member"
  | "payload"
  | "parameter"
  | "variable"
  | "typeParameter"
  | "module"
  | "builtin";

export interface Param {
  name: string;
  type?: Type;
  /** Written `&T`: the function changes it for its caller. */
  ref: boolean;
  /** Written `take T`: the function takes the value over from its caller. */
  take?: boolean;
}

export interface Sym {
  kind: SymbolKind;
  name: string;
  file: string;
  start: number;
  end: number;
  doc: string[];
  /** `private` before it: the form before 0.23. */
  isPrivate?: boolean;
  /** `pub` before it: from 0.23 on, only this is seen by the files that import it. */
  isPublic?: boolean;
  type?: Type;
  /** function */
  params?: Param[];
  ret?: Type;
  extern?: boolean;
  typeParams?: string[];
  /** struct: fields; enum: members; member: payload */
  children?: Sym[];
  parent?: Sym;
  /** Where the name can be used: a function, or one `case`. Absent for top-level names. */
  scope?: { start: number; end: number };
  /** constant: the value; field: the default; as written */
  value?: string;
  valueTokens?: Token[];
  /** module: the file it resolves to */
  target?: string;
  /** builtin: one for each form */
  signatures?: BuiltinSignature[];
}

export interface ImportDecl {
  target: string;
  quoted: boolean;
  /** The qualified name in this file: what follows `as`, or the module's own name. */
  name: string;
  targetStart: number;
  targetEnd: number;
  /** The place of the alias, when there is one. */
  aliasStart?: number;
}

export interface Body {
  symbol: Sym;
  typeParams: Sym[];
  params: Sym[];
  lines: Line[];
  /** The whole function: from its first token to the start of the next declaration. */
  start: number;
  end: number;
  indent: number;
}

export interface FileDecls {
  path: string;
  lexed: Lexed;
  imports: ImportDecl[];
  symbols: Sym[];
  bodies: Body[];
  /** Types written in declarations, with the type parameters in scope there. */
  types: { type: Type; typeParams: Sym[] }[];
  /** Expressions outside functions (constants, defaults, enum values). */
  values: { tokens: Token[]; typeParams: Sym[] }[];
}

/** A position in a list of tokens. */
export class Cursor {
  i = 0;
  constructor(readonly tokens: Token[]) {}
  peek(ahead = 0): Token | undefined {
    return this.tokens[this.i + ahead];
  }
  next(): Token | undefined {
    return this.tokens[this.i++];
  }
  is(text: string, ahead = 0): boolean {
    const t = this.tokens[this.i + ahead];
    return !!t && t.text === text && t.kind !== "string" && t.kind !== "char";
  }
  take(text: string): Token | undefined {
    return this.is(text) ? this.next() : undefined;
  }
  isName(ahead = 0): boolean {
    return this.tokens[this.i + ahead]?.kind === "ident";
  }
  takeName(): Token | undefined {
    return this.isName() ? this.next() : undefined;
  }
  get done(): boolean {
    return this.i >= this.tokens.length;
  }
}

/** A type as the compiler writes it in its answers. */
export function typeFrom(text: string | null): Type | undefined {
  return text ? parseType(new Cursor(lex(text).lines[0]?.tokens ?? []), "") : undefined;
}

/** `take` before the type of a parameter; anywhere else it is a name, and a type may have it: `take take`. */
export function takesOver(c: Cursor): boolean {
  return c.is("take") && (c.isName(1) || c.is("(", 1) || c.is("&", 1));
}

export function parseType(c: Cursor, file: string): Type | undefined {
  c.take("&");
  let type = parseTypeBase(c, file);
  if (type && c.take("?")) {
    type = { k: "optional", of: type };
  }
  return type;
}

function parseTypeBase(c: Cursor, file: string): Type | undefined {
  if (c.take("(")) {
    const names: string[] = [];
    const items: Type[] = [];
    while (!c.done && !c.is(")")) {
      // `(quotient i64, rest i64)`, and `(i64, error?)` in a return type.
      const named = c.isName() && (c.isName(1) || c.is("(", 1)) && !c.is("func");
      names.push(named ? c.next()!.text : "");
      const t = parseType(c, file);
      if (!t) {
        break;
      }
      items.push(t);
      if (!c.take(",")) {
        break;
      }
    }
    c.take(")");
    return { k: "tuple", names, items };
  }
  if (c.is("func") && c.is("(", 1)) {
    c.next();
    c.next();
    const params: Type[] = [];
    while (!c.done && !c.is(")")) {
      const t = parseType(c, file);
      if (!t) {
        break;
      }
      params.push(t);
      if (!c.take(",")) {
        break;
      }
    }
    c.take(")");
    return { k: "func", params, ret: parseType(c, file) ?? VOID };
  }
  if (c.peek()?.kind === "number") {
    return { k: "size", value: c.next()!.text };
  }
  let name = c.takeName();
  if (!name) {
    return undefined;
  }
  let qualifier: Token | undefined;
  if (c.is(".") && c.isName(1)) {
    c.next();
    qualifier = name;
    name = c.next()!;
  }
  const args: Type[] = [];
  if (c.take("[")) {
    while (!c.done && !c.is("]")) {
      const t = parseType(c, file);
      if (!t) {
        break;
      }
      args.push(t);
      if (!c.take(",")) {
        break;
      }
    }
    c.take("]");
  }
  return { k: "name", name: name.text, qualifier: qualifier?.text, args, file, start: name.start, qualifierStart: qualifier?.start };
}

export function parseFile(path: string, text: string): FileDecls {
  const lexed = lex(text);
  const out: FileDecls = { path, lexed, imports: [], symbols: [], bodies: [], types: [], values: [] };
  const { lines } = lexed;

  const docAbove = (offset: number): string[] => {
    const doc: string[] = [];
    for (let row = rowOf(lexed, offset) - 1; row >= 0 && lexed.docs.has(row); row--) {
      doc.unshift(lexed.docs.get(row)!);
    }
    return doc;
  };
  const symbol = (kind: SymbolKind, t: Token, line: Line, more: Partial<Sym> = {}): Sym => ({
    kind,
    name: t.text,
    file: path,
    start: t.start,
    end: t.end,
    doc: docAbove(line.start),
    ...more,
  });
  const typeParams = (c: Cursor, line: Line): Sym[] => {
    const list: Sym[] = [];
    if (c.take("[")) {
      while (c.isName()) {
        list.push(symbol("typeParameter", c.next()!, line, { doc: [] }));
        if (!c.take(",")) {
          break;
        }
      }
      c.take("]");
    }
    return list;
  };
  const useType = (c: Cursor, tps: Sym[]): Type | undefined => {
    const type = parseType(c, path);
    if (type) {
      out.types.push({ type, typeParams: tps });
    }
    return type;
  };
  const rest = (c: Cursor): Token[] => c.tokens.slice(c.i);
  const written = (tokens: Token[]): string | undefined =>
    tokens.length ? text.slice(tokens[0].start, tokens[tokens.length - 1].end) : undefined;
  const structs = new Set<Line>();
  /** The lines indented under line n. */
  const block = (n: number): Line[] => {
    let e = n + 1;
    while (e < lines.length && lines[e].indent > lines[n].indent) {
      e++;
    }
    return lines.slice(n + 1, e);
  };
  const params = (c: Cursor, line: Line, tps: Sym[], kind: "parameter" | "payload"): { list: Param[]; syms: Sym[] } => {
    const list: Param[] = [];
    const syms: Sym[] = [];
    while (c.isName()) {
      // `folder, prefix str`: names with no type of their own take the next one.
      const names = [c.next()!];
      while (c.is(",") && c.isName(1)) {
        c.next();
        names.push(c.next()!);
        if (!c.is(",")) {
          break;
        }
      }
      const take = kind === "parameter" && takesOver(c);
      if (take) {
        c.next();
      }
      const ref = c.is("&");
      const type = useType(c, tps);
      for (const name of names) {
        list.push({ name: name.text, type, ref, take });
        syms.push(symbol(kind, name, line, { type, doc: [] }));
      }
      if (!c.take(",")) {
        break;
      }
    }
    c.take(")");
    return { list, syms };
  };

  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    const c = new Cursor(line.tokens);
    // A struct may be written inside a function; its name is still the file's.
    const struct = c.is("struct") || (c.is("pub") && c.is("struct", 1)) || (c.is("cstruct") && c.isName(1));
    if (line.indent > 0 && !struct) {
      continue;
    }
    if (c.take("import")) {
      const t = c.next();
      if (!t || (t.kind !== "ident" && t.kind !== "string")) {
        continue;
      }
      const quoted = t.kind === "string";
      const target = quoted ? t.text.replace(/^"|"$/g, "").replace(/\\\\/g, "/") : t.text;
      const alias = c.take("as") ? c.takeName() : undefined;
      out.imports.push({
        target,
        quoted,
        name: alias?.text ?? target.split("/").pop()!.replace(/\.me$/, ""),
        targetStart: t.start,
        targetEnd: t.end,
        aliasStart: alias?.start,
      });
      continue;
    }
    const isPrivate = !!c.take("private");
    const isPublic = !!c.take("pub");
    const danger = c.is("danger") && c.is("func", 1) ? c.next() : undefined;
    void danger;
    const extern = c.take("extern");
    if (extern && c.peek()?.kind === "string") {
      c.next();
    }
    if (c.take("func")) {
      // `func <(a grade, b grade) bool:` defines an operator, which has no name to look up.
      const name = c.takeName() ?? (c.is("(", 1) ? c.next() : undefined);
      if (!name) {
        continue;
      }
      const sym = symbol("function", name, line, { isPrivate, isPublic, extern: !!extern });
      const tps = typeParams(c, line);
      sym.typeParams = tps.map((t) => t.name);
      c.take("(");
      const p = params(c, line, tps, "parameter");
      sym.params = p.list;
      sym.ret = c.done || c.is(":") || c.is("as") ? VOID : useType(c, tps) ?? VOID;
      if (name.kind === "ident") {
        out.symbols.push(sym);
      }
      const inner = extern ? [] : block(n);
      const last = inner[inner.length - 1] ?? line;
      const next = lines[n + inner.length + 1];
      const end = next ? next.start : text.length;
      const scope = { start: line.start, end };
      for (const s of [...p.syms, ...tps]) {
        s.scope = scope;
      }
      c.take(":");
      const sameLine = rest(c);
      out.bodies.push({
        symbol: sym,
        typeParams: tps,
        params: p.syms,
        lines: sameLine.length && !extern ? [{ ...line, tokens: sameLine }, ...inner] : inner,
        ...scope,
        indent: last === line ? line.indent : inner[0].indent,
      });
      continue;
    }
    if (c.is("struct") || (c.is("cstruct") && c.isName(1))) {
      c.next();
      if (c.is("packed") && c.isName(1)) {
        c.next();
      }
      const name = c.takeName();
      if (!name) {
        continue;
      }
      const sym = symbol("struct", name, line, { isPrivate, isPublic, children: [] });
      const tps = typeParams(c, line);
      sym.typeParams = tps.map((t) => t.name);
      const inner = block(n);
      [line, ...inner].forEach((l) => structs.add(l));
      const end = lines[n + inner.length + 1]?.start ?? text.length;
      tps.forEach((t) => (t.scope = { start: line.start, end }));
      for (const l of inner) {
        const f = new Cursor(l.tokens);
        const fieldName = f.takeName();
        if (fieldName) {
          const type = useType(f, tps);
          const value = f.take("=") ? rest(f) : [];
          out.values.push({ tokens: value, typeParams: tps });
          sym.children!.push(symbol("field", fieldName, l, { type, parent: sym, value: written(value) }));
        }
      }
      out.symbols.push(sym);
      continue;
    }
    if (c.take("enum")) {
      const name = c.takeName();
      if (!name) {
        continue;
      }
      const sym = symbol("enum", name, line, { isPrivate, isPublic, children: [] });
      const tps = typeParams(c, line);
      sym.typeParams = tps.map((t) => t.name);
      const inner = block(n);
      const end = lines[n + inner.length + 1]?.start ?? text.length;
      tps.forEach((t) => (t.scope = { start: line.start, end }));
      for (const l of inner) {
        const m = new Cursor(l.tokens);
        const memberName = m.takeName();
        if (memberName) {
          const member = symbol("member", memberName, l, { parent: sym });
          if (m.take("(")) {
            const p = params(m, l, tps, "payload");
            member.params = p.list;
            member.children = p.syms.map((s) => ({ ...s, parent: member }));
          }
          const value = m.take("=") ? rest(m) : [];
          out.values.push({ tokens: value, typeParams: [] });
          member.value = written(value);
          sym.children!.push(member);
        }
      }
      out.symbols.push(sym);
      continue;
    }
    if (c.is("errors") && c.is(":", 1)) {
      for (const l of block(n)) {
        if (l.tokens[0].kind === "ident") {
          out.symbols.push(symbol("error", l.tokens[0], l, { isPublic }));
        }
      }
      continue;
    }
    if (c.take("const")) {
      const name = c.takeName();
      if (name) {
        const type = c.is("=") ? undefined : useType(c, []);
        const value = c.take("=") ? rest(c) : [];
        out.values.push({ tokens: value, typeParams: [] });
        out.symbols.push(symbol("constant", name, line, { isPrivate, isPublic, type, value: written(value), valueTokens: value }));
      }
    }
  }
  for (const b of out.bodies) {
    b.lines = b.lines.filter((l) => !structs.has(l));
  }
  return out;
}
