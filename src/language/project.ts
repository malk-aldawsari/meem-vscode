// The files of a project and how their names reach each other.
import * as path from "path";
import { Binding, bind } from "./binder";
import { FileDecls, ImportDecl, parseFile, Sym } from "./declarations";
import { alwaysQualified, Builtin, LanguageInfo, showsOnlyPub, stubSource } from "./info";
import { NameType, Type } from "./types";

export interface Host {
  /** The current content (unsaved edits included), or undefined when there is no such file. */
  read(file: string): { text: string; version: string } | undefined;
  /** The names in a folder, for completing imports. */
  list?(folder: string): string[];
}

export interface ProjectOptions {
  /** Where the compiler keeps the standard library, when there is a compiler. */
  stdlib?: Record<string, string>;
  /** Folders whose `libraries/` is searched, besides the folders above a file. */
  roots?: string[];
  /** The MEEM_PATH folders. */
  meemPath?: string[];
}

/** The path of a standard module that is known only from the compiler's description. */
const STUB = "meem-stdlib:";

export class Project {
  private readonly parsed = new Map<string, { version: string; decls: FileDecls }>();
  private readonly bindings = new Map<string, Binding>();
  private readonly builtins = new Map<string, Sym>();
  readonly errors: Sym[];

  constructor(private readonly host: Host, readonly info: LanguageInfo, readonly options: ProjectOptions = {}) {
    for (const b of info.builtins) {
      this.builtins.set(b.name, builtinSymbol(b));
    }
    this.errors = info.standard_errors.map((e) => ({ kind: "error", name: e.name, file: "", start: -1, end: -1, doc: [`A standard error: ${e.description}.`] }));
  }

  /** Call when any file may have changed: what was derived from several files is dropped. */
  changed(): void {
    this.bindings.clear();
  }

  isStub(file: string): boolean {
    return file.startsWith(STUB);
  }

  isStandard(file: string): boolean {
    return this.isStub(file) || Object.values(this.options.stdlib ?? {}).includes(file);
  }

  decls(file: string): FileDecls | undefined {
    if (this.isStub(file)) {
      const cached = this.parsed.get(file);
      if (cached) {
        return cached.decls;
      }
      const listed = this.info.modules[file.slice(STUB.length)];
      if (!listed) {
        return undefined;
      }
      const decls = parseFile(file, stubSource(listed));
      this.parsed.set(file, { version: "", decls });
      return decls;
    }
    const content = this.host.read(file);
    if (!content) {
      this.parsed.delete(file);
      return undefined;
    }
    const cached = this.parsed.get(file);
    if (cached?.version === content.version) {
      return cached.decls;
    }
    const decls = parseFile(file, content.text);
    this.parsed.set(file, { version: content.version, decls });
    return decls;
  }

  binding(file: string): Binding | undefined {
    let b = this.bindings.get(file);
    if (!b) {
      const decls = this.decls(file);
      if (!decls) {
        return undefined;
      }
      b = bind(this, decls);
      this.bindings.set(file, b);
    }
    return b;
  }

  /** The file an import reaches: the compiler's search order. */
  resolveImport(from: string, target: string, quoted: boolean): string | undefined {
    const dir = path.dirname(from);
    if (quoted) {
      const file = path.resolve(dir, target.endsWith(".me") ? target : `${target}.me`);
      return this.host.read(file) ? file : undefined;
    }
    const standard = this.options.stdlib?.[target] ?? (this.info.modules[target] ? STUB + target : undefined);
    // Before 0.24 a standard module came before a file with its name; the standard modules still see only each other.
    if (standard && (!this.info.features.includes("own-file-first") || this.isStandard(from))) {
      return standard;
    }
    const candidates = [path.join(dir, `${target}.me`), path.join(dir, "libraries", `${target}.me`)];
    // `libraries/` sits beside the main file, which is unknown from inside a
    // library: look in the folders above, too.
    for (const root of this.options.roots ?? []) {
      if (dir === root || dir.startsWith(root + path.sep)) {
        for (let d = dir; d.length >= root.length; d = path.dirname(d)) {
          candidates.push(path.join(d, "libraries", `${target}.me`));
        }
      }
    }
    candidates.push(...(this.options.meemPath ?? []).map((d) => path.join(d, `${target}.me`)));
    return candidates.find((c) => !(standard && c === from) && this.host.read(c)) ?? standard;
  }

  /** Modules an `import` in a file can name. */
  importable(from: string): string[] {
    const here = path.basename(from);
    const dir = path.dirname(from);
    const near = [dir, path.join(dir, "libraries"), ...(this.options.meemPath ?? [])].flatMap((d) =>
      (this.host.list?.(d) ?? []).filter((f) => f.endsWith(".me") && !(d === dir && f === here)).map((f) => f.slice(0, -3))
    );
    return [...new Set([...Object.keys(this.info.modules), ...near.filter((n) => /^[A-Za-z_]\w*$/.test(n))])];
  }

  importedFile(from: string, i: ImportDecl): string | undefined {
    return this.resolveImport(from, i.target, i.quoted);
  }

  /** Everything a file reaches through imports, itself included. */
  closure(file: string): Set<string> {
    const seen = new Set<string>();
    const visit = (f: string) => {
      if (seen.has(f)) {
        return;
      }
      seen.add(f);
      for (const i of this.decls(f)?.imports ?? []) {
        const target = this.importedFile(f, i);
        if (target) {
          visit(target);
        }
      }
    };
    visit(file);
    return seen;
  }

  /** A module's public names. */
  exports(file: string): Sym[] {
    return (this.decls(file)?.symbols ?? []).filter((s) => s.kind !== "error" && this.shown(s));
  }

  /** Whether the files that import its file see a top-level name. */
  private shown(s: Sym): boolean {
    // The compiler lists only what a standard module shows.
    return this.isStub(s.file) || (showsOnlyPub(this.info) ? !!s.isPublic : !s.isPrivate);
  }

  module(file: string, name: string): Sym | undefined {
    const i = this.decls(file)?.imports.find((m) => m.name === name);
    if (!i) {
      return undefined;
    }
    const start = i.aliasStart ?? i.targetStart;
    return {
      kind: "module",
      name,
      file,
      start,
      end: i.aliasStart === undefined ? i.targetEnd : start + name.length,
      doc: [],
      target: this.importedFile(file, i),
    };
  }

  /** A top-level name that a file can write as it is: its own, and before 0.22 what it imports directly. */
  top(file: string, name: string): Sym | undefined {
    const own = this.decls(file)?.symbols.find((s) => s.name === name && s.kind !== "error");
    return own ?? (alwaysQualified(this.info) ? undefined : this.importedTop(file, name));
  }

  /** What `name` is in `value.name()`: imported functions are called so without their module, too. */
  method(file: string, name: string): Sym | undefined {
    return this.top(file, name) ?? this.importedTop(file, name);
  }

  private importedTop(file: string, name: string): Sym | undefined {
    for (const i of this.decls(file)?.imports ?? []) {
      const target = this.importedFile(file, i);
      const found = target && this.exports(target).find((s) => s.name === name);
      if (found) {
        return found;
      }
    }
    return undefined;
  }

  builtin(name: string): Sym | undefined {
    return this.builtins.get(name);
  }

  /** The errors a file can name: its own, those that what it imports shows, and the standard ones. Before 0.23 they were program-wide. */
  errorsOf(file: string): Sym[] {
    const out: Sym[] = [];
    if (showsOnlyPub(this.info)) {
      const errors = (f: string) => this.decls(f)?.symbols.filter((s) => s.kind === "error") ?? [];
      const imported = (this.decls(file)?.imports ?? []).flatMap((i) => this.importedFile(file, i) ?? []);
      return [...errors(file), ...imported.flatMap(errors).filter((s) => this.shown(s)), ...this.errors];
    }
    for (const f of this.closure(file)) {
      out.push(...(this.decls(f)?.symbols.filter((s) => s.kind === "error") ?? []));
    }
    return [...out, ...this.errors];
  }

  /** The struct or enum a type names. */
  typeSymbol(type: Type | undefined): Sym | undefined {
    if (type?.k !== "name" || !type.file) {
      return undefined;
    }
    return this.named(type);
  }

  private named(type: NameType): Sym | undefined {
    let found: Sym | undefined;
    if (type.qualifier) {
      const target = this.module(type.file, type.qualifier)?.target;
      found = target ? this.exports(target).find((s) => s.name === type.name) : undefined;
    } else {
      found = this.top(type.file, type.name);
    }
    return found?.kind === "struct" || found?.kind === "enum" ? found : undefined;
  }
}

function builtinSymbol(b: Builtin): Sym {
  return {
    kind: "builtin",
    name: b.name,
    file: "",
    start: -1,
    end: -1,
    doc: [b.summary],
    signatures: b.signatures,
  };
}
