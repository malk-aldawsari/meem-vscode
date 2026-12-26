// The compiler's `--symbols --json` answer about one program (tools contract 4):
// every name in it, where it is defined, every use, and its type.
import { SymbolKind, Sym } from "./declarations";
import { Project } from "./project";

export interface ListedPlace {
  file: string;
  path: string;
  line: number;
  column: number;
  length: number;
}

export interface ListedSymbol {
  id: number;
  name: string;
  kind: string;
  type: string | null;
  signature: string | null;
  container: string | null;
  doc: string[];
  definition: (ListedPlace & { standard: boolean }) | null;
  references: (ListedPlace & { role: string })[];
}

export interface SymbolsResult {
  ok: boolean;
  path: string;
  symbols: ListedSymbol[];
}

export interface Place {
  file: string;
  start: number;
  end: number;
}

const KINDS: Record<string, SymbolKind> = {
  extern: "function",
  enum_member: "member",
  type_parameter: "typeParameter",
};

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

export class Answer {
  private readonly names: { start: number; end: number; symbol: ListedSymbol }[] = [];

  /** `realPath`: two spellings of one file must compare equal. */
  constructor(
    private readonly project: Project,
    readonly file: string,
    readonly result: SymbolsResult,
    private readonly realPath: (file: string) => string
  ) {
    // 0.20.3 counts the call in `copy = copy(x)` as a use of the variable, but a list
    // cannot be called: it is the built-in. Without this a rename would change it too.
    for (const s of result.symbols) {
      if ((s.kind === "variable" || s.kind === "parameter") && s.type && !s.type.includes("func(") && project.builtin(s.name)) {
        s.references = s.references.filter((r) => r.role !== "call");
      }
    }
    const here = realPath(file);
    for (const symbol of result.symbols) {
      for (const at of [symbol.definition, ...symbol.references]) {
        const place = at && realPath(at.path) === here ? this.place(at, file, symbol.name) : undefined;
        if (place) {
          this.names.push({ ...place, symbol });
        }
      }
    }
  }

  /** Undefined when the name is not written there, as for `import "folder/lib"`. */
  private place(at: ListedPlace, file: string, name: string): Place | undefined {
    const lexed = this.project.decls(file)?.lexed;
    const row = lexed?.rowStarts[at.line - 1];
    if (!lexed || row === undefined) {
      return undefined;
    }
    const line = lexed.text.slice(row, lexed.rowStarts[at.line]);
    const start = row + utf16Offset(line, at.column);
    const end = row + utf16Offset(line, at.column + at.length);
    return lexed.text.slice(start, end) === name ? { file, start, end } : undefined;
  }

  at(offset: number): { start: number; end: number; symbol: ListedSymbol } | undefined {
    const near = this.names.filter((n) => n.start <= offset && offset <= n.end);
    return near.find((n) => n.start === offset) ?? near[0];
  }

  /** The editor's own spelling of a path the compiler gave. */
  private spelled(path: string, files: Iterable<string>): string {
    const real = this.realPath(path);
    for (const f of files) {
      if (f === path || this.realPath(f) === real) {
        return f;
      }
    }
    return path;
  }

  definition(symbol: ListedSymbol): Place | undefined {
    const at = symbol.definition;
    return at ? this.place(at, this.spelled(at.path, this.project.closure(this.file)), symbol.name) : undefined;
  }

  /** The definition and every use, except in the standard library. */
  everywhere(symbol: ListedSymbol): Place[] {
    const files = this.project.closure(this.file);
    return [symbol.definition, ...symbol.references].flatMap((at) => (at && this.place(at, this.spelled(at.path, files), symbol.name)) || []);
  }

  /** The symbol that is defined at a place. */
  definedAt(place: Place, name: string): ListedSymbol | undefined {
    const real = this.realPath(place.file);
    return this.result.symbols.find((s) => {
      if (s.name !== name || !s.definition || this.realPath(s.definition.path) !== real) {
        return false;
      }
      return this.definition(s)?.start === place.start;
    });
  }

  /** What the extension's own reading of the file knows about the symbol, or else what the compiler said. */
  sym(symbol: ListedSymbol): Sym {
    const kind = KINDS[symbol.kind] ?? (symbol.kind as SymbolKind);
    if (kind === "builtin") {
      const builtin = this.project.builtin(symbol.name);
      if (builtin) {
        return builtin;
      }
    }
    const at = this.definition(symbol);
    if (!at && kind === "error") {
      const standard = this.project.errors.find((e) => e.name === symbol.name);
      if (standard) {
        return standard;
      }
    }
    const own = at && this.project.binding(at.file)?.refs.get(at.start)?.sym;
    if (own && own.name === symbol.name && own.start === at.start) {
      return own;
    }
    const sym: Sym = { kind, name: symbol.name, file: at?.file ?? "", start: at?.start ?? -1, end: at?.end ?? -1, doc: symbol.doc };
    if (at && ["variable", "parameter", "typeParameter"].includes(kind)) {
      sym.scope = { start: 0, end: Infinity };
    }
    return sym;
  }
}
