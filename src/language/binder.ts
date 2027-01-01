// Gives every name in a file its meaning, and every expression its type as far
// as it can be told. Nothing here fails: what is not understood has no meaning
// and no type, and the callers say so instead of guessing.
import { Body, Cursor, FileDecls, parseType, Sym, typeFrom } from "./declarations";
import type { BuiltinSignature } from "./info";
import { Line, Token } from "./lexer";
import type { Project } from "./project";
import { BOOL, CHAR, ERROR, F64, I64, isVoid, named, NameType, show, STR, strip, substitute, Type, unify, fits } from "./types";

export interface Value {
  type?: Type;
  /** The function, struct, enum, member, module or builtin the expression names. */
  sym?: Sym;
  /** Explicit type arguments: `box[i64]`. */
  typeArgs?: Type[];
  /** `q` in `q.sort()`, which is `sort(q)`. */
  receiver?: Value;
}

export interface Ref {
  sym: Sym;
  start: number;
  end: number;
  /** The type at this place, with type parameters filled in. */
  type?: Type;
}

export interface Binding {
  decls: FileDecls;
  /** By the start offset of the name. */
  refs: Map<number, Ref>;
  /** Names that could not be given a meaning. */
  unresolved: Token[];
  /** What stands before each `.`, by the offset of the dot. */
  receivers: Map<number, Value>;
  /** The types of the arguments of each call, by the offset of its `(`. */
  calls: Map<number, (Type | undefined)[]>;
  /** What each call returns, by the offset of its `(`. */
  returns: Map<number, Type | undefined>;
  /** Parameters, variables and type parameters. */
  locals: Sym[];
}

/** Reserved words and contextual ones that never start an operand. */
const OPERATOR_WORDS = new Set(["and", "or", "in", "as", "iferr"]);

const LEVELS: string[][] = [
  ["or"],
  ["and"],
  ["not"], // before its operand: `not a == b` is `not (a == b)`
  ["==", "!=", "<", ">", "<=", ">="],
  ["|"],
  ["^"],
  ["&"],
  ["<<", ">>"],
  ["+", "-"],
  ["*", "/", "%"],
];

/** What a call that may fail gives when it does not: `(i64, error?)` is an `i64` after `try` and before `iferr:`. */
export function succeeded(type: Type | undefined): Type | undefined {
  const isError = (t: Type | undefined) => t?.k === "optional" && t.of.k === "name" && t.of.name === "error";
  if (type?.k !== "tuple" || !isError(type.items[type.items.length - 1])) {
    return isError(type) ? undefined : type;
  }
  const items = type.items.slice(0, -1);
  return items.length > 1 ? { k: "tuple", names: type.names.slice(0, -1), items } : items[0];
}

const list = (t: Type): Type => named("list", [t]);

export function bind(project: Project, decls: FileDecls): Binding {
  return new Binder(project, decls).run();
}

class Binder {
  private readonly out: Binding;
  /** Names of the function being read; the last scope is the innermost. */
  private scopes: { names: Map<string, Sym>; indent: number; end: number }[] = [];
  private body: Body | undefined;
  private readonly words: Set<string>;

  constructor(private readonly project: Project, private readonly decls: FileDecls) {
    this.out = { decls, refs: new Map(), unresolved: [], receivers: new Map(), calls: new Map(), returns: new Map(), locals: [] };
    this.words = new Set(project.info.keywords.map((k) => k.word));
  }

  /** `from` and `with` are ordinary names from 0.23 on. */
  private isOperator(word: string): boolean {
    return OPERATOR_WORDS.has(word) || ((word === "from" || word === "with") && this.words.has(word));
  }

  run(): Binding {
    for (const i of this.decls.imports) {
      const m = this.project.module(this.decls.path, i.name);
      if (m) {
        this.ref({ start: i.targetStart, end: i.targetEnd }, m);
        if (i.aliasStart !== undefined) {
          this.ref({ start: i.aliasStart, end: i.aliasStart + i.name.length }, m);
        }
      }
    }
    for (const s of this.decls.symbols) {
      for (const d of [s, ...(s.children ?? []), ...(s.children ?? []).flatMap((c) => c.children ?? [])]) {
        this.ref(d, d, d.type);
      }
    }
    for (const t of this.decls.types) {
      this.enter(t.typeParams, 0, Infinity);
      this.useType(t.type);
      this.scopes.pop();
    }
    for (const v of this.decls.values) {
      this.enter(v.typeParams, 0, Infinity);
      this.expression(new Cursor(v.tokens));
      this.scopes.pop();
    }
    for (const b of this.decls.bodies) {
      this.body = b;
      this.scopes = [];
      this.enter([...b.typeParams, ...b.params], -1, b.end);
      for (const s of [...b.typeParams, ...b.params]) {
        this.out.locals.push(s);
        this.ref(s, s, s.type);
      }
      b.lines.forEach((l, i) => this.statement(l, b.lines, i));
      this.scopes = [];
      this.body = undefined;
    }
    return this.out;
  }

  private enter(syms: Sym[], indent: number, end: number): void {
    this.scopes.push({ names: new Map(syms.map((s) => [s.name, s])), indent, end });
  }

  private ref(at: { start: number; end: number }, sym: Sym, type?: Type): void {
    this.out.refs.set(at.start, { sym, start: at.start, end: at.end, type });
  }

  private local(name: string): Sym | undefined {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const s = this.scopes[i].names.get(name);
      if (s) {
        return s;
      }
    }
    return undefined;
  }

  private useType(type: Type): void {
    switch (type.k) {
      case "name": {
        type.args.forEach((a) => this.useType(a));
        if (type.start === undefined) {
          return;
        }
        const at = { start: type.start, end: type.start + type.name.length };
        if (type.qualifier && type.qualifierStart !== undefined) {
          const m = this.project.module(this.decls.path, type.qualifier);
          const q = { start: type.qualifierStart, end: type.qualifierStart + type.qualifier.length };
          if (m) {
            this.ref(q, m);
          } else {
            this.unresolved(type.qualifier, q);
          }
        }
        const tp = type.qualifier ? undefined : this.local(type.name);
        const sym = tp?.kind === "typeParameter" ? tp : this.project.typeSymbol(type);
        if (sym) {
          this.ref(at, sym);
        } else if (!this.isTypeWord(type.name)) {
          this.unresolved(type.name, at);
        }
        return;
      }
      case "optional":
        return this.useType(type.of);
      case "tuple":
        return type.items.forEach((t) => this.useType(t));
      case "func":
        type.params.forEach((t) => this.useType(t));
        return this.useType(type.ret);
      case "size":
        return;
    }
  }

  private isTypeWord(word: string): boolean {
    return word === "byte" || [...this.project.info.types, ...(this.project.info.extern_types ?? [])].some((t) => t.word === word);
  }

  private unresolved(text: string, at: { start: number; end: number }): void {
    this.out.unresolved.push({ kind: "ident", text, start: at.start, end: at.end });
  }

  /** An assignment to a name: the variable it already is, or a new one. */
  private assign(t: Token, type: Type | undefined): void {
    if (t.text === "_") {
      return;
    }
    const known = this.local(t.text);
    if (known) {
      known.type ??= type;
      this.ref(t, known, known.type);
      return;
    }
    const b = this.body;
    if (!b) {
      return;
    }
    const sym: Sym = {
      kind: "variable",
      name: t.text,
      file: this.decls.path,
      start: t.start,
      end: t.end,
      doc: [],
      type,
      scope: { start: b.start, end: b.end },
    };
    this.scopes[0].names.set(t.text, sym);
    this.out.locals.push(sym);
    this.ref(t, sym, type);
  }

  private statement(line: Line, lines: Line[], index: number): void {
    while (this.scopes.length > 1 && line.indent <= this.scopes[this.scopes.length - 1].indent) {
      this.scopes.pop();
    }
    const c = new Cursor(line.tokens);
    this.simple(c, line, lines, index);
    // Whatever is left was not understood, but its names still count.
    while (!c.done) {
      const before = c.i;
      this.expression(c);
      if (c.i === before) {
        c.next();
      }
    }
  }

  private simple(c: Cursor, line: Line, lines: Line[], index: number): void {
    const word = c.isName() ? c.peek()!.text : "";
    switch (word) {
      case "if":
      case "elif":
      case "match":
        c.next();
        this.expression(c);
        c.take(":");
        break;
      case "else":
      case "danger":
        c.next();
        c.take(":");
        break;
      case "stop":
      case "skip":
        c.next();
        return;
      case "return":
        c.next();
        while (!c.done) {
          const before = c.i;
          this.expression(c);
          if (!c.take(",") || c.i === before) {
            break;
          }
        }
        return;
      case "closure":
        c.next();
        return this.simple(c, line, lines, index);
      case "loop":
        c.next();
        this.loop(c);
        c.take(":");
        break;
      case "case":
        c.next();
        this.casePattern(c, line, lines, index);
        c.take(":");
        break;
      case "const": {
        c.next();
        const name = c.takeName();
        if (name) {
          this.declaration(name, c);
        }
        return;
      }
      default:
        this.assignment(c);
        if (!c.is("iferr") || !c.is(":", 1)) {
          return;
        }
        this.errorBlock(c, line, lines, index);
        break;
    }
    if (!c.done) {
      this.simple(c, line, lines, index);
    }
  }

  private loop(c: Cursor): void {
    const start = c.i;
    const names: Token[] = [];
    const parens = !!c.take("(");
    while (c.isName()) {
      names.push(c.next()!);
      if (!c.take(",")) {
        break;
      }
    }
    if (parens) {
      c.take(")");
    }
    if (!names.length || !c.take("in")) {
      c.i = start;
      if (!c.done && !c.is(":")) {
        this.expression(c);
      }
      return;
    }
    const over = this.expression(c);
    const map = strip(over.type);
    if (names.length === 2 && map?.k === "name" && fits("map", map.name) && this.project.info.features.includes("map-loop-value")) {
      names.forEach((n, i) => this.assign(n, map.args[i])); // the key and its value
      return;
    }
    if (names.length === 2 && map?.k === "name" && (fits("list", map.name) || map.name === "array") && this.project.info.features.includes("list-loop-place")) {
      names.forEach((n, i) => this.assign(n, i ? map.args[0] : I64)); // the place of an item and the item
      return;
    }
    const item = this.itemType(over);
    if (names.length === 1) {
      this.assign(names[0], item);
    } else {
      names.forEach((n, i) => this.assign(n, item?.k === "tuple" ? item.items[i] : undefined));
    }
  }

  private itemType(v: Value): Type | undefined {
    if (v.sym?.kind === "enum") {
      return this.selfType(v.sym);
    }
    const t = strip(v.type);
    if (t?.k !== "name") {
      return undefined;
    }
    return t.name === "str" ? CHAR : ["list", "dynlist", "array", "slice", "map", "dynmap", "range"].includes(t.name) ? t.args[0] : undefined;
  }

  /** `f() iferr:`: the error is in `err`, in the block under it. */
  private errorBlock(c: Cursor, line: Line, lines: Line[], index: number): void {
    const word = c.next()!;
    c.take(":");
    const next = lines.slice(index + 1).find((l) => l.indent <= line.indent);
    const err: Sym = {
      kind: "variable",
      name: "err",
      file: this.decls.path,
      start: word.start, // it is written nowhere else
      end: word.end,
      doc: [],
      type: named("error"),
      scope: { start: word.end, end: next?.start ?? this.body?.end ?? Infinity },
    };
    this.enter([err], line.indent, err.scope!.end);
    this.out.locals.push(err);
  }

  private casePattern(c: Cursor, line: Line, lines: Line[], index: number): void {
    let end = this.body?.end ?? Infinity;
    for (let n = index + 1; n < lines.length; n++) {
      if (lines[n].indent <= line.indent) {
        end = lines[n].start;
        break;
      }
    }
    this.enter([], line.indent, end);
    do {
      if (c.take("_")) {
        continue;
      }
      // `case shape.circle(radius)`: the names in the brackets are new, and
      // live in this case only.
      const v = this.postfix(c, true);
      if (v.sym?.kind === "member" && c.take("(")) {
        for (let i = 0; !c.done && !c.is(")"); i++) {
          const t = c.takeName();
          if (t && t.text !== "_") {
            const payload = v.sym.children?.[i];
            const map = this.typeMap(v.sym.parent!, v.type);
            const sym: Sym = {
              kind: "variable",
              name: t.text,
              file: this.decls.path,
              start: t.start,
              end: t.end,
              doc: [],
              type: payload?.type && substitute(payload.type, map),
              scope: { start: line.start, end },
            };
            this.scopes[this.scopes.length - 1].names.set(t.text, sym);
            this.out.locals.push(sym);
            this.ref(t, sym, sym.type);
          }
          if (!c.take(",")) {
            break;
          }
        }
        c.take(")");
      } else if (!c.is("or") && !c.is(":")) {
        this.binary(c, 1, v);
      }
    } while (c.take("or"));
  }

  private assignment(c: Cursor): void {
    // a, err = f()     _ = f()
    let i = c.i;
    while (c.tokens[i]?.kind === "ident" && c.tokens[i + 1]?.text === ",") {
      i += 2;
    }
    if ((i > c.i || c.is("_")) && c.tokens[i]?.kind === "ident" && c.tokens[i + 1]?.text === "=") {
      const names: Token[] = [];
      while (c.isName()) {
        names.push(c.next()!);
        c.take(",");
      }
      c.take("=");
      const t = this.given(c);
      if (names.length > 1) {
        names.forEach((n, k) => this.assign(n, t?.k === "tuple" ? t.items[k] : undefined));
      }
      return;
    }
    // x i64 = 1     x (q i64, r i64) = f()
    // x (i64, str) = f()
    const tuple = c.isName() && c.is("(", 1) && ((c.isName(2) && !c.is("not", 2) && (c.isName(3) || (c.is("(", 3) && c.isName(4) && c.isName(5)))) || this.typedAhead(c));
    const first = c.peek();
    if (first?.kind === "ident" && first.text !== "unchecked" && !this.tries(c) && ((tuple && !this.isOperator(c.peek(3)!.text)) || (c.isName(1) && !this.isOperator(c.peek(1)!.text)))) {
      c.next();
      return this.declaration(first, c);
    }
    if (first?.kind === "ident" && c.is("=", 1)) {
      c.next();
      c.next();
      return this.assign(first, this.given(c));
    }
    this.expression(c);
    const op = c.peek();
    if (op?.kind === "op" && /^[-+*/%]?=$/.test(op.text)) {
      c.next();
      this.expression(c);
    }
  }

  /** Whether what follows the name is a type and then `=`. */
  private typedAhead(c: Cursor): boolean {
    const ahead = new Cursor(c.tokens);
    ahead.i = c.i + 1;
    if (ahead.is("(")) {
      // The `=` comes after its bracket: in `append(q, f(Unit(x, home = me)))` it is inside.
      let depth = 0;
      const close = c.tokens.findIndex((t, i) => i >= ahead.i && (depth += t.kind !== "op" ? 0 : "([{".includes(t.text) ? 1 : ")]}".includes(t.text) ? -1 : 0) === 0);
      const next = c.tokens[close + 1]?.text;
      if (close < 0 || (next !== "=" && next !== "?")) {
        return false;
      }
    }
    const type = parseType(ahead, "");
    // `deref(p) = 1` is a call: a tuple has two items or more.
    return !!type && !(type.k === "tuple" && type.items.length < 2) && ahead.is("=");
  }

  /** After the name: `[type] = value`. */
  private declaration(name: Token, c: Cursor): void {
    const type = c.is("=") ? undefined : parseType(c, this.decls.path);
    if (type) {
      this.useType(type);
    }
    const value = c.take("=") ? this.given(c) : undefined;
    this.assign(name, type ?? value);
  }

  /** `try` before a call, and not a name of the program. */
  private tries(c: Cursor): boolean {
    return c.is("try") && c.isName(1) && this.words.has("try") && !this.local("try");
  }

  /** What the names on the left of a `=` get. */
  private given(c: Cursor): Type | undefined {
    const { type } = this.expression(c);
    return c.is("iferr") ? succeeded(type) : type;
  }

  private expression(c: Cursor): Value {
    if (this.tries(c)) {
      c.next();
      return { type: succeeded(this.binary(c, 0).type) };
    }
    const v = this.binary(c, 0);
    if (!this.words.has("from")) {
      return v;
    }
    // `error.Name from cause with "detail", value`
    if (c.take("from")) {
      this.binary(c, 0);
    }
    if (c.take("with")) {
      do {
        this.binary(c, 0);
      } while (c.take(","));
    }
    return v;
  }

  private binary(c: Cursor, level: number, first?: Value): Value {
    if (level === LEVELS.length) {
      return first ?? this.unary(c);
    }
    if (LEVELS[level][0] === "not" && !first && c.is("not") && !this.local("not")) {
      c.next();
      this.binary(c, level);
      return { type: BOOL };
    }
    let left = this.binary(c, level + 1, first);
    while (LEVELS[level].some((op) => c.is(op))) {
      c.next();
      const right = this.binary(c, level + 1);
      left = { type: level <= 3 ? BOOL : left.type ?? right.type };
    }
    return left;
  }

  private unary(c: Cursor): Value {
    if (c.take("!")) {
      this.unary(c);
      return { type: BOOL };
    }
    if (c.is("-") || c.is("~") || c.is("&") || (c.is("unchecked") && c.isName(1))) {
      c.next();
      return { type: this.unary(c).type };
    }
    return this.postfix(c);
  }

  private primary(c: Cursor): Value {
    const t = c.peek();
    if (!t) {
      return {};
    }
    switch (t.kind) {
      case "number":
        c.next();
        return { type: I64 };
      case "float":
        c.next();
        return { type: F64 };
      case "string":
        c.next();
        return { type: STR };
      case "char":
        c.next();
        return { type: CHAR };
      case "op":
        return this.bracketed(c);
      case "ident":
        return this.name(c);
    }
  }

  private bracketed(c: Cursor): Value {
    if (c.take("(")) {
      const items: Value[] = [];
      while (!c.done && !c.is(")")) {
        const before = c.i;
        items.push(this.expression(c));
        if (!c.take(",") || c.i === before) {
          break;
        }
      }
      c.take(")");
      if (items.length === 1) {
        return items[0];
      }
      return items.length && items.every((v) => v.type)
        ? { type: { k: "tuple", names: items.map(() => ""), items: items.map((v) => v.type!) } }
        : {};
    }
    if (c.take("[")) {
      let item: Type | undefined;
      while (!c.done && !c.is("]")) {
        const before = c.i;
        const v = this.expression(c);
        item ??= v.type;
        if (!c.take(",") || c.i === before) {
          break;
        }
      }
      c.take("]");
      return { type: item && list(item) };
    }
    if (c.take("{")) {
      let key: Type | undefined;
      let value: Type | undefined;
      while (!c.done && !c.is("}")) {
        const before = c.i;
        const k = this.expression(c);
        key ??= k.type;
        if (c.take(":")) {
          const v = this.expression(c);
          value ??= v.type;
        }
        if (!c.take(",") || c.i === before) {
          break;
        }
      }
      c.take("}");
      return { type: key && value && named("map", [key, value]) };
    }
    return {};
  }

  private name(c: Cursor): Value {
    const t = c.next()!;
    if (t.text === "true" || t.text === "false") {
      return { type: BOOL };
    }
    if (t.text === "nil") {
      return {};
    }
    let local = this.local(t.text);
    if (local && c.is("(") && strip(local.type)?.k !== "func" && this.callable(t.text)) {
      local = undefined; // `copy = copy(team)`: a variable does not hide the function it is named after
    }
    if (local) {
      this.ref(t, local, local.type);
      return local.kind === "typeParameter" ? {} : { type: local.type };
    }
    if (t.text === "error" && c.is(".")) {
      const dot = c.next()!;
      this.out.receivers.set(dot.start, { type: named("error") });
      const name = c.takeName();
      if (name) {
        const sym = this.project.errorsOf(this.decls.path).find((e) => e.name === name.text);
        if (sym) {
          this.ref(name, sym);
        } else {
          this.unresolved(name.text, name);
        }
        if (c.is("(")) {
          this.bracketed(c); // its text
        }
      }
      return { type: ERROR };
    }
    const top = this.project.top(this.decls.path, t.text);
    const mod = this.project.module(this.decls.path, t.text);
    // A module's name counts only before a dot: `random.seed` and `random()`.
    const sym = (c.is(".") ? mod ?? top : top ?? mod) ?? this.project.builtin(t.text);
    if (!sym) {
      const constant = this.project.info.constants.find((k) => k.word === t.text);
      if (constant) {
        return { type: named(constant.type) };
      }
      if ((t.text === "dynlist" || t.text === "dynmap") && (c.is("(") || c.is("["))) {
        return this.dynamic(c, t.text);
      }
      const keyword = this.project.info.keywords.some((k) => k.word === t.text && !k.contextual);
      if (!keyword && !this.isTypeWord(t.text)) {
        this.unresolved(t.text, t);
      }
      return {};
    }
    const v = this.valueOf(sym);
    this.ref(t, sym, v.type);
    return v;
  }

  /** After `dynlist` or `dynmap`: `(1, 2)`, `("a": 1)`, or `[str]()`. */
  private dynamic(c: Cursor, name: string): Value {
    const args: Type[] = [];
    if (c.take("[")) {
      for (let t = parseType(c, this.decls.path); t; t = c.take(",") && parseType(c, this.decls.path)) {
        this.useType(t);
        args.push(t);
      }
      c.take("]");
    }
    if (c.take("(")) {
      while (!c.done && !c.is(")")) {
        const before = c.i;
        const given = [this.expression(c).type, ...(c.take(":") ? [this.expression(c).type] : [])];
        if (!args.length && given.every((t) => t)) {
          args.push(...(given as Type[]));
        }
        if (!c.take(",") || c.i === before) {
          break;
        }
      }
      c.take(")");
    }
    return { type: args.length === (name === "dynmap" ? 2 : 1) ? named(name, args) : undefined };
  }

  private callable(name: string, method = false): Sym | undefined {
    const top = this.project[method ? "method" : "top"](this.decls.path, name);
    return top?.kind === "function" ? top : this.project.builtin(name);
  }

  private valueOf(sym: Sym): Value {
    switch (sym.kind) {
      case "constant":
        return { type: this.constantType(sym) };
      case "function":
        return { sym, type: sym.typeParams?.length ? undefined : { k: "func", params: sym.params!.map((p) => p.type ?? named("?")), ret: sym.ret! } };
      default:
        return { sym };
    }
  }

  private static readonly inferring = new Set<Sym>();

  private constantType(sym: Sym): Type | undefined {
    if (!sym.type && sym.valueTokens?.length && !Binder.inferring.has(sym)) {
      Binder.inferring.add(sym);
      try {
        const decls = this.project.decls(sym.file);
        sym.type = decls && new Binder(this.project, decls).expression(new Cursor(sym.valueTokens)).type;
      } finally {
        Binder.inferring.delete(sym);
      }
    }
    return sym.type;
  }

  /** `Point`, or `Box[T]` with its own type parameters. */
  private selfType(sym: Sym, args?: Type[]): NameType {
    return named(sym.name, args ?? (sym.typeParams ?? []).map((p) => named(p)), sym.file);
  }

  private typeMap(sym: Sym, type: Type | undefined): Map<string, Type> {
    const map = new Map<string, Type>();
    const t = strip(type);
    if (t?.k === "name") {
      sym.typeParams?.forEach((p, i) => {
        const a = t.args[i];
        if (a && !(a.k === "name" && a.name === p)) {
          map.set(p, a);
        }
      });
    }
    return map;
  }

  /** `stopAtPayload`: leave the `(` of `case shape.circle(` to the caller. */
  private postfix(c: Cursor, stopAtPayload = false): Value {
    let v = this.primary(c);
    for (;;) {
      if (c.is(".")) {
        const dot = c.next()!;
        this.out.receivers.set(dot.start, v);
        const name = c.takeName();
        if (!name) {
          return {};
        }
        v = this.member(v, name, c.is("("));
      } else if (c.is("[")) {
        v = this.index(c, v);
      } else if (c.is("(") && !(stopAtPayload && v.sym?.kind === "member")) {
        const open = c.peek()!.start;
        v = this.call(c, v);
        this.out.returns.set(open, v.type);
      } else {
        return v;
      }
    }
  }

  private member(v: Value, name: Token, called: boolean): Value {
    if (v.sym?.kind === "module") {
      const found = v.sym.target ? this.project.exports(v.sym.target).find((s) => s.name === name.text) : undefined;
      if (found) {
        const value = this.valueOf(found);
        this.ref(name, found, value.type);
        return value;
      }
    } else if (v.sym?.kind === "enum") {
      const found = v.sym.children!.find((m) => m.name === name.text);
      if (found) {
        const type = this.selfType(v.sym, v.typeArgs);
        this.ref(name, found, type);
        return { sym: found, type };
      }
    } else {
      const found = fieldsOf(this.project, v.type).find((f) => f.name === name.text);
      if (found) {
        if (found.sym) {
          this.ref(name, found.sym, found.type);
        }
        return { type: found.type };
      }
      // `q.sort()` is `sort(q)`.
      const f = called ? this.callable(name.text, true) : undefined;
      if (f) {
        this.ref(name, f);
        return { sym: f, receiver: v };
      }
    }
    this.unresolved(name.text, name);
    return {};
  }

  private index(c: Cursor, v: Value): Value {
    if (v.sym?.typeParams?.length && (v.sym.kind === "struct" || v.sym.kind === "enum" || v.sym.kind === "function")) {
      c.next();
      const args: Type[] = [];
      while (!c.done && !c.is("]")) {
        const t = parseType(c, this.decls.path);
        if (!t) {
          break;
        }
        this.useType(t);
        args.push(t);
        if (!c.take(",")) {
          break;
        }
      }
      c.take("]");
      return { ...v, typeArgs: args };
    }
    c.next();
    const place = c.peek();
    if (!c.is("]") && !c.is(":")) {
      this.expression(c);
    }
    const t = strip(v.type);
    if (c.take(":")) {
      // `q[a:b]`, `q[a:]`, `q[:b]`: a part, which is read as a list.
      if (!c.is("]")) {
        this.expression(c);
      }
      c.take("]");
      return { type: t?.k === "name" && ["list", "dynlist", "array"].includes(t.name) && t.args[0] ? list(t.args[0]) : undefined };
    }
    c.take("]");
    if (t?.k === "tuple") {
      return { type: place?.kind === "number" ? t.items[Number(place.text)] : undefined };
    }
    if (t?.k !== "name") {
      return {};
    }
    return { type: t.name === "str" ? CHAR : fits("map", t.name) ? t.args[1] : ["list", "dynlist", "array", "slice", "pointer"].includes(t.name) ? t.args[0] : undefined };
  }

  private call(c: Cursor, callee: Value): Value {
    const open = c.next()!;
    const sym = callee.sym;
    const typeArgs = sym?.kind === "builtin" ? this.project.info.builtins.find((b) => b.name === sym.name)?.type_args ?? [] : [];
    const fields = sym?.kind === "struct" || sym?.kind === "member" ? sym.children : undefined;
    const args: { value: Value; name?: string; written?: Type }[] = callee.receiver ? [{ value: callee.receiver }] : [];
    while (!c.done && !c.is(")")) {
      const before = c.i;
      let argName: string | undefined;
      if (c.isName() && c.is("=", 1)) {
        const t = c.next()!;
        c.next();
        argName = t.text;
        const field = fields?.find((f) => f.name === t.text);
        if (field) {
          this.ref(t, field, field.type);
        } else {
          this.unresolved(t.text, t);
        }
      }
      if (typeArgs.includes(args.length)) {
        const written = parseType(c, this.decls.path);
        if (written) {
          this.useType(written);
        }
        args.push({ value: {}, written });
      } else {
        args.push({ value: this.expression(c), name: argName });
      }
      if (!c.take(",") || c.i === before) {
        break;
      }
    }
    c.take(")");
    this.out.calls.set(open.start, args.map((a) => a.written ?? a.value.type));

    if (!sym) {
      const f = strip(callee.type);
      return { type: f?.k === "func" ? f.ret : undefined };
    }
    if (sym.kind === "builtin") {
      return { type: builtinType(sym, args.map((a) => a.written ?? a.value.type)) };
    }
    const owner = sym.kind === "member" ? sym.parent! : sym;
    const params = owner.typeParams ?? [];
    const map = new Map<string, Type>();
    params.forEach((p, i) => callee.typeArgs?.[i] && map.set(p, callee.typeArgs[i]));
    const wanted = (sym.kind === "function" ? sym.params : sym.children)?.map((p) => ({ name: p.name, type: p.type })) ?? [];
    args.forEach((a, i) => {
      const p = a.name ? wanted.find((w) => w.name === a.name) : wanted[i];
      if (p?.type) {
        unify(p.type, a.value.type, params, map);
      }
    });
    if (sym.kind === "function") {
      return { type: isVoid(sym.ret!) ? undefined : substitute(sym.ret!, map) };
    }
    if (sym.kind === "enum") {
      // `Color(1)`: the member with that number, or an error.
      return { type: { k: "tuple", names: ["", ""], items: [this.selfType(sym), ERROR] } };
    }
    if (sym.kind === "struct" || sym.kind === "member") {
      const explicit = sym.kind === "member" ? strip(callee.type) : undefined;
      if (explicit?.k === "name") {
        explicit.args.forEach((a, i) => !(a.k === "name" && a.name === params[i]) && map.set(params[i], a));
      }
      return { type: this.selfType(owner, params.map((p) => map.get(p) ?? named(p))) };
    }
    return {};
  }

}

/** Which parameter the argument with this index is for: one that repeats takes all that follow. */
export function parameterOf(s: BuiltinSignature, index: number): number {
  const repeats = s.params.findIndex((p) => p.variadic);
  return repeats >= 0 && index > repeats ? repeats : index;
}

/** Whether a form of a built-in can take these arguments, as far as their types are known. */
export function accepts(s: BuiltinSignature, args: (Type | undefined)[]): boolean {
  const generic = s.type_params.map((t) => t.name);
  return args.every((a, i) => {
    const wanted = typeFrom(s.params[parameterOf(s, i)]?.type ?? null);
    const actual = a?.k === "optional" ? a.of : a;
    if (!wanted || !actual || (wanted.k === "name" && generic.includes(wanted.name))) {
      return true;
    }
    return wanted.k === actual.k && (wanted.k !== "name" || actual.k !== "name" || fits(wanted.name, actual.name));
  });
}

function builtinType(sym: Sym, args: (Type | undefined)[]): Type | undefined {
  if (sym.name === "range") {
    return named("range", [I64]); // only `loop` takes it, so it has no type of its own
  }
  const s = sym.signatures!.find((f) => accepts(f, args));
  const returns = typeFrom(s?.returns ?? null);
  if (!s || !returns) {
    return undefined;
  }
  const generic = s.type_params.map((t) => t.name);
  const map = new Map<string, Type>();
  s.params.forEach((p, i) => unify(typeFrom(p.type)!, args[i], generic, map));
  // `T` that no argument tells is not a type.
  const known = (t: Type): boolean =>
    t.k === "name"
      ? (t.args.length > 0 || !generic.includes(t.name) || map.has(t.name)) && t.args.every(known)
      : t.k === "optional"
        ? known(t.of)
        : t.k !== "tuple" || t.items.every(known);
  return known(returns) ? substitute(returns, map) : undefined;
}

export interface FieldInfo {
  name: string;
  type?: Type;
  sym?: Sym;
}

/** What can follow `value.`: a struct's fields (through a pointer, too), or a tuple's names. */
export function fieldsOf(project: Project, type: Type | undefined): FieldInfo[] {
  let t = strip(type);
  if (t?.k === "name" && t.name === "pointer") {
    t = strip(t.args[0]);
  }
  if (t?.k === "tuple") {
    return t.names.flatMap((name, i) => (name ? [{ name, type: (t as { items: Type[] }).items[i] }] : []));
  }
  const sym = project.typeSymbol(t);
  if (sym?.kind !== "struct" || t?.k !== "name") {
    return [];
  }
  const map = new Map<string, Type>();
  sym.typeParams?.forEach((p, i) => t!.k === "name" && t!.args[i] && map.set(p, t!.args[i]));
  return sym.children!.map((f) => ({ name: f.name, sym: f, type: f.type && substitute(f.type, map) }));
}

export { show };
