// Written and inferred types.

export type Type = NameType | OptionalType | TupleType | FuncType | SizeType;

export interface NameType {
  k: "name";
  name: string;
  /** `sh` in `sh.Point`. */
  qualifier?: string;
  args: Type[];
  /** The file the name was written in: names are looked up from there. */
  file: string;
  /** Offsets of the name and of the qualifier, for a written type. */
  start?: number;
  qualifierStart?: number;
}

export interface OptionalType {
  k: "optional";
  of: Type;
}

export interface TupleType {
  k: "tuple";
  names: string[];
  items: Type[];
}

export interface FuncType {
  k: "func";
  params: Type[];
  ret: Type;
}

/** The 3 in `array[i64, 3]`. */
export interface SizeType {
  k: "size";
  value: string;
}

export function named(name: string, args: Type[] = [], file = ""): NameType {
  return { k: "name", name, args, file };
}

export const VOID = named("void");
/** Also what a program for a compiler before 0.20.2 writes out. */
export const isVoid = (type: Type) => type.k === "name" && type.name === "void" && !type.qualifier;
export const BOOL = named("bool");
export const I64 = named("i64");
export const F64 = named("f64");
export const STR = named("str");
export const CHAR = named("char");
export const ERROR: Type = { k: "optional", of: named("error") };

export function show(type: Type): string {
  switch (type.k) {
    case "name":
      return (type.qualifier ? `${type.qualifier}.` : "") + type.name + (type.args.length ? `[${type.args.map(show).join(", ")}]` : "");
    case "optional":
      return `${show(type.of)}?`;
    case "tuple":
      return `(${type.items.map((t, i) => (type.names[i] ? `${type.names[i]} ` : "") + show(t)).join(", ")})`;
    case "func":
      // `void` is not written since 0.20.2: a function type with no return type returns nothing.
      return `func(${type.params.map(show).join(", ")})${isVoid(type.ret) ? "" : ` ${show(type.ret)}`}`;
    case "size":
      return type.value;
  }
}

export function strip(type: Type | undefined): Type | undefined {
  return type?.k === "optional" ? type.of : type;
}

/** Replaces type parameters by what they stand for. */
export function substitute(type: Type, map: Map<string, Type>): Type {
  if (!map.size) {
    return type;
  }
  switch (type.k) {
    case "name": {
      const to = !type.qualifier && !type.args.length ? map.get(type.name) : undefined;
      return to ?? { ...type, args: type.args.map((a) => substitute(a, map)) };
    }
    case "optional":
      return { k: "optional", of: substitute(type.of, map) };
    case "tuple":
      return { ...type, items: type.items.map((t) => substitute(t, map)) };
    case "func":
      return { k: "func", params: type.params.map((t) => substitute(t, map)), ret: substitute(type.ret, map) };
    case "size":
      return type;
  }
}

/** A `dynlist` can be given where a `list` is read, and a `dynmap` where a `map` is. */
export function fits(wanted: string, actual: string): boolean {
  return wanted === actual || (wanted === "list" && actual === "dynlist") || (wanted === "map" && actual === "dynmap");
}

/** Learns what the type parameters in `pattern` stand for from an actual type. */
export function unify(pattern: Type, actual: Type | undefined, params: string[], map: Map<string, Type>): void {
  if (!actual) {
    return;
  }
  if (pattern.k === "name" && !pattern.qualifier && !pattern.args.length && params.includes(pattern.name)) {
    if (!map.has(pattern.name)) {
      map.set(pattern.name, actual);
    }
    return;
  }
  if (pattern.k === "optional") {
    unify(pattern.of, strip(actual), params, map);
  } else if (pattern.k === "name" && actual.k === "name" && fits(pattern.name, actual.name)) {
    pattern.args.forEach((a, i) => unify(a, actual.args[i], params, map));
  } else if (pattern.k === "tuple" && actual.k === "tuple") {
    pattern.items.forEach((t, i) => unify(t, actual.items[i], params, map));
  } else if (pattern.k === "func" && actual.k === "func") {
    pattern.params.forEach((t, i) => unify(t, actual.params[i], params, map));
    unify(pattern.ret, actual.ret, params, map);
  }
}
