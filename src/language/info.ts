// What the compiler says about the language: `--list-keywords`,
// `--list-modules` and `--list-module`, all with `--json` (tools contract 4).

export interface ListedParam {
  name: string;
  type: string;
  /** `&type`: the function changes it for its caller. */
  ref?: boolean;
  /** `take type`: the function takes the value over (from 0.25 on). */
  take?: boolean;
}

interface Listed {
  name: string;
  doc: string[];
}

export interface ListedModule {
  module: string;
  functions: (Listed & { type_params?: string[]; params: ListedParam[]; returns: string | null })[];
  structs: (Listed & { type_params?: string[]; fields: (Listed & { type: string; has_default: boolean })[] })[];
  /** From contract 4 on. */
  enums?: (Listed & { type_params: string[]; members: (Listed & { value: number | null; fields: ListedParam[] })[] })[];
  errors?: Listed[];
  constants: (Listed & { type: string })[];
}

export interface BuiltinParam extends ListedParam {
  /** "type" where the program writes a type and not a value. */
  kind: "value" | "type";
  optional: boolean;
  variadic: boolean;
}

export interface BuiltinSignature {
  label: string;
  returns: string | null;
  type_params: { name: string; constraint: string | null }[];
  params: BuiltinParam[];
}

export interface Builtin {
  name: string;
  summary: string;
  type_args: number[];
  signatures: BuiltinSignature[];
}

export interface LanguageInfo {
  compiler: string;
  features: string[];
  keywords: { word: string; kind: string; role: string; description: string; contextual: boolean }[];
  types: { word: string; description: string }[];
  constants: { word: string; type: string; description: string }[];
  /** Types that only `extern` signatures use, such as `c_str`. */
  extern_types: { word: string; c_type: string }[];
  builtins: Builtin[];
  /** The errors every program has (`error.NotFound`, ...). */
  standard_errors: { name: string; description: string }[];
  /** The standard library, by module name. */
  modules: Record<string, ListedModule>;
}

/** From 0.22 on, what a module offers is always written with the module's name: `math.sqrt`. */
export function alwaysQualified(info: LanguageInfo): boolean {
  return info.keywords.some((k) => k.word === "not");
}

/** From 0.23 on, a file shows the others only what has `pub` before it. */
export function showsOnlyPub(info: LanguageInfo): boolean {
  return info.keywords.some((k) => k.word === "pub");
}

/** Fills what a compiler before contract 4 does not say from what is known of a newer one. */
export function completed(info: LanguageInfo, known: LanguageInfo): LanguageInfo {
  return {
    ...info,
    features: info.features ?? [],
    standard_errors: info.standard_errors ?? known.standard_errors,
    builtins: info.builtins.map((b) => ({
      ...b,
      signatures: b.signatures ?? known.builtins.find((k) => k.name === b.name)?.signatures ?? [],
    })),
  };
}

/** Source text that declares what a listed module declares, for when its file is not at hand. */
export function stubSource(m: ListedModule): string {
  const doc = (lines: string[], indent = "") => lines.map((l) => `${indent}/// ${l}\n`).join("");
  const generic = (d: { name: string; type_params?: string[] }) => d.name + (d.type_params?.length ? `[${d.type_params.join(", ")}]` : "");
  const params = (list: ListedParam[]) => list.map((p) => `${p.name} ${p.ref ? "&" : p.take ? "take " : ""}${p.type}`).join(", ");
  return [
    ...m.constants.map((c) => `${doc(c.doc)}const ${c.name} ${c.type}\n`),
    ...m.structs.map(
      (s) => `${doc(s.doc)}struct ${generic(s)}:\n${s.fields.map((f) => `${doc(f.doc ?? [], "    ")}    ${f.name} ${f.type}\n`).join("")}`
    ),
    ...(m.enums ?? []).map(
      (e) =>
        `${doc(e.doc)}enum ${generic(e)}:\n` +
        e.members
          .map((v) => `${doc(v.doc, "    ")}    ${v.name}${v.fields.length ? `(${params(v.fields)})` : v.value === null ? "" : ` = ${v.value}`}\n`)
          .join("")
    ),
    ...(m.errors?.length ? [`errors:\n${m.errors.map((e) => `${doc(e.doc, "    ")}    ${e.name}\n`).join("")}`] : []),
    ...m.functions.map(
      (f) => `${doc(f.doc)}func ${generic(f)}(${params(f.params)})${!f.returns || f.returns === "void" ? "" : ` ${f.returns}`}:\n`
    ),
  ].join("\n");
}
