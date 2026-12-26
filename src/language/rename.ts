// Renaming across a project. It refuses rather than guess: every use must be
// understood, and the new name must not meet another meaning on the way.
import { Binding } from "./binder";
import { Sym } from "./declarations";
import { Token } from "./lexer";
import { Project } from "./project";
import { Place, refAt } from "./query";

/** `related`: every file where the name can be seen. */
export type RenameResult = { places: Place[]; related: string[] } | { error: string };

const same = (a: Sym, b: Sym) => a.file === b.file && a.start === b.start && a.kind === b.kind;

export function renameTarget(project: Project, file: string, offset: number): Place | { error: string } {
  const ref = refAt(project, file, offset);
  if (!ref) {
    return { error: "There is no name here that can be renamed." };
  }
  const { sym } = ref;
  if (sym.kind === "builtin") {
    return { error: `'${sym.name}' is built into the language.` };
  }
  if (sym.start < 0) {
    return { error: `'${sym.name}' is a standard error.` };
  }
  if (sym.kind === "module") {
    const alias = project.decls(sym.file)?.imports.find((i) => i.aliasStart === sym.start);
    if (!alias) {
      return { error: `'${sym.name}' is named after its file. Rename the file, or give it a name here with 'as'.` };
    }
    if (ref.start === alias.targetStart) {
      return { error: "This is the module's file name. Rename the name after 'as' instead." };
    }
  }
  if (project.isStandard(sym.file)) {
    return { error: `'${sym.name}' belongs to the standard library.` };
  }
  return { file, start: ref.start, end: ref.end };
}

/** `files`: every file of the project. */
export function rename(project: Project, files: string[], file: string, offset: number, newName: string): RenameResult {
  const target = renameTarget(project, file, offset);
  if ("error" in target) {
    return target;
  }
  const { sym } = refAt(project, file, offset)!;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(newName) || newName === "_") {
    return { error: `'${newName}' is not a name: names are letters, digits and '_' (ASCII), and do not start with a digit.` };
  }
  if (["true", "false", "nil"].includes(newName) || project.info.keywords.some((k) => k.word === newName && !k.contextual)) {
    return { error: `'${newName}' is a reserved word.` };
  }
  if (newName === sym.name) {
    return { places: [], related: [] };
  }

  const local = !!sym.scope;
  // The files where the name can appear: those that reach its file through imports.
  const related = local || sym.kind === "module" || sym.isPrivate ? [sym.file] : reaching(project, [...new Set([...files, file, sym.file])], sym);
  const places: Place[] = [];
  for (const f of related) {
    const b = project.binding(f);
    if (!b) {
      continue;
    }
    const where = local ? enclosing(b, sym) : { start: 0, end: Infinity };
    const inside = (at: { start: number }) => where.start <= at.start && at.start < where.end;
    const uses = [...b.refs.values()].filter((r) => same(r.sym, sym) && text(b, r) === sym.name);

    const unknown = b.unresolved.find((t) => t.text === sym.name && inside(t));
    if (unknown) {
      return { error: `'${sym.name}' at ${place(b, f, unknown)} could not be understood, so it is not certain whether it is the same name. Nothing was renamed.` };
    }
    if (uses.length || local) {
      const clash = clashing(b, sym, newName, inside);
      if (clash) {
        return { error: `'${newName}' is already used at ${place(b, f, clash)}. Nothing was renamed.` };
      }
    }
    places.push(...uses.map((r) => ({ file: f, start: r.start, end: r.end })));
  }

  const siblings = sym.parent?.children ?? [];
  if (siblings.some((s) => s.name === newName)) {
    return { error: `'${sym.parent!.name}' already has '${newName}'.` };
  }
  if (sym.kind === "error" && project.errors.some((e) => e.name === newName)) {
    return { error: `'${newName}' is a standard error.` };
  }
  if (local && sym.kind !== "typeParameter" && project.top(sym.file, newName)) {
    return { error: `'${newName}' is already the name of something this file can see.` };
  }
  return { places, related };
}

function text(b: Binding, at: { start: number; end: number }): string {
  return b.decls.lexed.text.slice(at.start, at.end);
}

function place(b: Binding, file: string, at: { start: number }): string {
  const row = b.decls.lexed.text.slice(0, at.start).split("\n").length;
  return `${file.split(/[\\/]/).pop()}:${row}`;
}

function reaching(project: Project, files: string[], sym: Sym): string[] {
  return files.filter((f) => !project.isStandard(f) && project.closure(f).has(sym.file));
}

/** A variable of one `case` must not meet the rest of its function either. */
function enclosing(b: Binding, sym: Sym): { start: number; end: number } {
  return b.decls.bodies.find((f) => f.start <= sym.start && sym.start < f.end) ?? sym.scope!;
}

/** A use of `newName` that a rename would run into. */
function clashing(b: Binding, sym: Sym, newName: string, inside: (at: { start: number }) => boolean): { start: number } | undefined {
  // Fields and members live behind a dot, apart from other names.
  if (sym.kind === "field" || sym.kind === "member" || sym.kind === "payload") {
    return undefined;
  }
  const behindDot = (kind: string) => kind === "field" || kind === "member" || kind === "payload" || kind === "error";
  const tokens: Token[] = b.decls.lexed.lines.flatMap((l) =>
    l.tokens.filter((t) => t.kind === "ident" && t.text === newName && inside(t))
  );
  return tokens.find((t) => {
    const ref = b.refs.get(t.start);
    return sym.kind === "error" ? ref?.sym.kind === "error" : !ref || !behindDot(ref.sym.kind);
  });
}
