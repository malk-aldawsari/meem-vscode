// What the compiler says about the language: `--list-keywords`,
// `--list-modules` and `--list-module`, all with `--json`.

export interface ListedParam {
  name: string;
  type: string;
}

export interface ListedModule {
  module: string;
  functions: { name: string; usage: string; params: ListedParam[]; returns: string; doc: string[] }[];
  structs: { name: string; fields: { name: string; type: string; has_default: boolean }[]; doc: string[] }[];
  constants: { name: string; type: string; doc: string[] }[];
}

export interface Builtin {
  name: string;
  usage: string;
  summary: string;
  returns: string | null;
  type_args: number[];
}

export interface LanguageInfo {
  compiler: string;
  keywords: { word: string; kind: string; role: string; description: string; contextual: boolean }[];
  types: { word: string; description: string }[];
  constants: { word: string; type: string; description: string }[];
  /** Types that only `extern` signatures use, such as `c_str`. */
  extern_types: { word: string; c_type: string }[];
  builtins: Builtin[];
  /** The standard library, by module name. */
  modules: Record<string, ListedModule>;
}

/**
 * The errors every program has (`error.NotFound`, ...). No compiler output
 * lists them; they are STANDARD_ERRORS in the compiler's lang_types.py.
 */
export const STANDARD_ERRORS = [
  "NotFound",
  "PermissionDenied",
  "AlreadyExists",
  "NotAFile",
  "NotADirectory",
  "NotText",
  "TooLarge",
  "InvalidFormat",
  "OutOfRange",
  "OutOfMemory",
  "SystemFailure",
];

/** Source text that declares what a listed module declares, for when its file is not at hand. */
export function stubSource(m: ListedModule): string {
  const doc = (lines: string[]) => lines.map((l) => `/// ${l}\n`).join("");
  return [
    ...m.constants.map((c) => `${doc(c.doc)}const ${c.name} ${c.type}\n`),
    ...m.structs.map(
      (s) => `${doc(s.doc)}struct ${s.name}:\n${s.fields.map((f) => `    ${f.name} ${f.type}\n`).join("")}`
    ),
    ...m.functions.map(
      (f) => `${doc(f.doc)}func ${f.name}(${f.params.map((p) => `${p.name} ${p.type}`).join(", ")})${f.returns === "void" ? "" : ` ${f.returns}`}:\n`
    ),
  ].join("\n");
}
