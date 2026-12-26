// A tolerant tokenizer for Meem: it never fails, so it works on code that is
// still being typed. The rules follow the compiler's lexer (names are ASCII,
// `//` and nested `/* */` comments, brackets join lines).

export type TokenKind = "ident" | "number" | "float" | "string" | "char" | "op";

export interface Token {
  kind: TokenKind;
  text: string;
  start: number;
  end: number;
}

/** A logical line: brackets that are open at the end of a line continue it. */
export interface Line {
  indent: number;
  tokens: Token[];
  /** Physical line (0-based) of the first token. */
  row: number;
  start: number;
}

export interface Lexed {
  text: string;
  lines: Line[];
  /** Start and end offsets of comments and strings, in order. */
  opaque: { start: number; end: number; kind: "comment" | "string" }[];
  /** `///` lines by physical line number. */
  docs: Map<number, string>;
  rowStarts: number[];
}

const OPERATORS = ["<<", ">>", "==", "!=", "<=", ">=", "+=", "-=", "*=", "/=", "%="];
const TAB_WIDTH = 4;

export function lex(text: string): Lexed {
  const rowStarts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) {
    rowStarts.push(i + 1);
  }
  const lines: Line[] = [];
  const opaque: Lexed["opaque"] = [];
  const docs = new Map<number, string>();
  let current: Line | undefined;
  let depth = 0;
  let row = 0;
  let i = 0;
  let atRowStart = true;
  let indent = 0;

  const push = (kind: TokenKind, start: number, end: number) => {
    const t: Token = { kind, text: text.slice(start, end), start, end };
    if (atRowStart) {
      atRowStart = false;
      // An unclosed bracket (usual while typing) must not swallow the rest of
      // the file: a row that is not indented deeper starts a new line.
      const closes = kind === "op" && (t.text === ")" || t.text === "]" || t.text === "}");
      if (!current || depth === 0 || (indent <= current.indent && !closes)) {
        depth = 0;
        current = { indent, tokens: [], row, start };
        lines.push(current);
      }
    }
    current!.tokens.push(t);
    if (kind === "op") {
      if (t.text === "(" || t.text === "[" || t.text === "{") {
        depth++;
      } else if (t.text === ")" || t.text === "]" || t.text === "}") {
        depth = Math.max(0, depth - 1);
      }
    }
  };

  while (i < text.length) {
    const ch = text[i];
    if (ch === "\n") {
      i++;
      row++;
      atRowStart = true;
      indent = 0;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      if (atRowStart) {
        indent = ch === "\t" ? indent + TAB_WIDTH - (indent % TAB_WIDTH) : ch === " " ? indent + 1 : indent;
      }
      i++;
      continue;
    }
    if (text.startsWith("//", i) || (i === 0 && text.startsWith("#!"))) {
      const nl = text.indexOf("\n", i);
      const end = nl < 0 ? text.length : nl;
      opaque.push({ start: i, end, kind: "comment" });
      if (atRowStart && text.startsWith("///", i)) {
        docs.set(row, text.slice(i + 3, end).replace(/^ /, "").trimEnd());
      }
      i = end;
      continue;
    }
    if (text.startsWith("/*", i)) {
      const start = i;
      let open = 1;
      i += 2;
      while (i < text.length && open > 0) {
        if (text.startsWith("/*", i)) {
          open++;
          i += 2;
        } else if (text.startsWith("*/", i)) {
          open--;
          i += 2;
        } else {
          if (text[i] === "\n") {
            row++;
          }
          i++;
        }
      }
      opaque.push({ start, end: i, kind: "comment" });
      continue;
    }
    if (ch === '"' || ch === "'") {
      const start = i++;
      while (i < text.length && text[i] !== ch && text[i] !== "\n") {
        i += text[i] === "\\" && text[i + 1] !== "\n" ? 2 : 1;
      }
      if (text[i] === ch) {
        i++;
      }
      i = Math.min(i, text.length);
      opaque.push({ start, end: i, kind: "string" });
      push(ch === '"' ? "string" : "char", start, i);
      continue;
    }
    const rest = text.slice(i, i + 64);
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest);
    if (name) {
      let end = i + name[0].length;
      while (end < text.length && /[A-Za-z0-9_]/.test(text[end])) {
        end++;
      }
      push("ident", i, end);
      i = end;
      continue;
    }
    if (/^\d/.test(rest)) {
      const long = /^(?:0[xX][0-9a-fA-F]*|0[bB][01]*|\d+(?:\.(?!\.)\d*)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i, i + 400))![0];
      push(/^0[xXbB]/.test(long) || /^\d+$/.test(long) ? "number" : "float", i, i + long.length);
      i += long.length;
      continue;
    }
    const op = OPERATORS.find((o) => text.startsWith(o, i)) ?? ch;
    push("op", i, i + op.length);
    i += op.length;
  }
  return { text, lines, opaque, docs, rowStarts };
}

export function rowOf(lexed: Lexed, offset: number): number {
  let lo = 0;
  let hi = lexed.rowStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lexed.rowStarts[mid] <= offset) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo;
}

/** Is the offset inside a comment or a string? (At the end of a `//` comment counts as inside.) */
export function insideOpaque(lexed: Lexed, offset: number): "comment" | "string" | undefined {
  for (const o of lexed.opaque) {
    if (o.start >= offset) {
      return undefined;
    }
    if (offset < o.end) {
      return o.kind;
    }
    if (offset === o.end) {
      const s = lexed.text.slice(o.start, o.end);
      if (o.kind === "comment" ? !s.startsWith("/*") : s.length < 2 || !s.endsWith(s[0])) {
        return o.kind;
      }
    }
  }
  return undefined;
}
