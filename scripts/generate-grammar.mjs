#!/usr/bin/env node
// Regenerates syntaxes/meem.tmLanguage.json, the comment markers of
// language-configuration.json, and data/language.json (what completion and
// hover know when no compiler is installed) from the compiler's own description of the
// language (`meem --list-keywords --json`). Do not edit the grammar by hand.
//
// Usage:
//   node scripts/generate-grammar.mjs                 # runs `meem` from PATH
//   node scripts/generate-grammar.mjs /path/to/meem   # a specific compiler
//   MEEM=/path/to/meem npm run generate-grammar
//   node scripts/generate-grammar.mjs --from-json language.json   # saved output

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

function run(meem, ...a) {
  return execFileSync(meem, a, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
}

let lang;
let compilerVersion = "unknown";
let modules;
if (args[0] === "--from-json") {
  lang = JSON.parse(readFileSync(args[1], "utf8"));
} else {
  const meem = args[0] || process.env.MEEM || "meem";
  lang = JSON.parse(run(meem, "--list-keywords", "--json"));
  compilerVersion = JSON.parse(run(meem, "--version", "--json")).version;
  modules = {};
  for (const m of JSON.parse(run(meem, "--list-modules", "--json")).modules.filter((m) => m.origin === "standard")) {
    const { module, functions, structs, enums, errors, constants } = JSON.parse(run(meem, "--list-module", m.name, "--json"));
    // No file paths: they belong to the machine this ran on.
    modules[module] = { module, functions, structs, enums, errors, constants };
  }
}

if (lang.contract !== 4) {
  console.warn(`warning: tools contract ${lang.contract} is not the one this script knows (4); check the output.`);
}

const escape = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Meem names may hold any letter (Arabic included), digits and "_".
const NOT_NAME_BEFORE = "(?<![\\p{L}\\p{N}_])";
const NOT_NAME_AFTER = "(?![\\p{L}\\p{N}_])";
const words = (list) =>
  NOT_NAME_BEFORE + "(?:" + [...new Set(list)].sort((a, b) => b.length - a.length || a.localeCompare(b)).map(escape).join("|") + ")" + NOT_NAME_AFTER;

const kw = (lang.keywords || []).flatMap((k) => [k, ...(k.aliases || []).map((a) => ({ ...k, word: a }))]);
const byKind = (pred) => kw.filter(pred).map((k) => k.word);

const importWords = byKind((k) => k.role === "import" || k.role === "alias");
const controlWords = byKind((k) => ["control", "loop", "jump"].includes(k.kind) && k.word !== "_");
const definitionWords = byKind((k) => k.kind === "definition");
const declarationWords = byKind((k) => k.kind === "declaration" && k.role !== "take_modifier" && !importWords.includes(k.word));
// Words before the type of a parameter; anywhere else they are names.
const parameterWords = byKind((k) => k.role === "take_modifier");
const logicWords = byKind((k) => k.kind === "logic");
const symbols = (lang.operators || []).map((o) => o.symbol);
const operatorWords = symbols.filter((s) => /^\p{L}/u.test(s));
for (const c of lang.compound_keywords || []) {
  for (const w of String(c.words || "").split(/\s+/).filter(Boolean)) controlWords.push(w);
}

const allKeywords = new Set([...importWords, ...controlWords, ...definitionWords, ...declarationWords, ...logicWords, ...operatorWords]);
const typeWords = (lang.types || []).map((t) => t.word).filter((w) => !allKeywords.has(w));
const constantWords = (lang.constants || []).map((c) => c.word).filter((w) => !allKeywords.has(w));
const builtinWords = (lang.builtins || [])
  .flatMap((b) => [b.name, ...(b.aliases || [])])
  .filter((w) => !allKeywords.has(w) && !typeWords.includes(w) && !constantWords.includes(w));

const lineComment = lang.comment || "//";
const block = lang.block_comment || { open: "/*", close: "*/", nested: true };
const docComment = lineComment + lineComment.slice(-1); // "///"
const quote = (lang.string && lang.string.quote) || '"';
const charQuote = (lang.string && lang.string.char_quote) || "'";
const escapes = (lang.string && lang.string.escapes) || [];
const numericEscapes = (lang.string && lang.string.numeric_escapes) || {};
const escapeRe =
  "\\\\(?:[" + escapes.map((e) => e.replace(/[\]\\^-]/g, "\\$&")).join("") + "]" +
  Object.entries(numericEscapes).map(([k, n]) => `|${escape(k)}\\h{${n}}`).join("") + ")";

const blockCommentRule = {
  name: "comment.block.meem",
  begin: escape(block.open),
  end: escape(block.close),
  beginCaptures: { 0: { name: "punctuation.definition.comment.begin.meem" } },
  endCaptures: { 0: { name: "punctuation.definition.comment.end.meem" } },
  patterns: block.nested ? [{ include: "#block-comment" }] : [],
};

const grammar = {
  $schema: "https://raw.githubusercontent.com/martinring/tmlanguage/master/tmlanguage.json",
  name: "Meem",
  scopeName: "source.meem",
  fileTypes: [String(lang.file_extension || ".me").replace(/^\./, "")],
  comment: `Generated by scripts/generate-grammar.mjs from \`meem --list-keywords --json\` (compiler ${compilerVersion}, language_info ${lang.version}, contract ${lang.contract}). Do not edit by hand.`,
  patterns: [
    { include: "#shebang" },
    { include: "#comments" },
    { include: "#strings" },
    { include: "#numbers" },
    ...(kw.some((k) => k.word === "iferr") ? [{ include: "#error-block" }] : []),
    ...(parameterWords.length ? [{ include: "#parameters" }] : []),
    { include: "#function-definition" },
    { include: "#type-definition" },
    { include: "#keywords" },
    { include: "#constants" },
    { include: "#types" },
    { include: "#builtins" },
    { include: "#function-call" },
    { include: "#operators" },
    { include: "#punctuation" },
  ],
  repository: {
    shebang: {
      name: "comment.line.shebang.meem",
      match: `\\A${escape(block.shebang || "#!")}.*$`,
    },
    comments: {
      patterns: [
        {
          name: "comment.line.documentation.meem",
          match: `${escape(docComment)}(?!${escape(lineComment.slice(-1))}).*$`,
        },
        {
          name: "comment.line.double-slash.meem",
          match: `${escape(lineComment)}.*$`,
        },
        { include: "#block-comment" },
      ],
    },
    "block-comment": blockCommentRule,
    strings: {
      patterns: [
        {
          name: "string.quoted.double.meem",
          begin: escape(quote),
          end: `${escape(quote)}|$`,
          beginCaptures: { 0: { name: "punctuation.definition.string.begin.meem" } },
          endCaptures: { 0: { name: "punctuation.definition.string.end.meem" } },
          patterns: [
            { name: "constant.character.escape.meem", match: escapeRe },
            { name: "invalid.illegal.escape.meem", match: "\\\\." },
          ],
        },
        {
          name: "string.quoted.single.meem",
          match: `${escape(charQuote)}(?:${escapeRe}|[^\\\\${escape(charQuote)}])${escape(charQuote)}`,
        },
      ],
    },
    numbers: {
      patterns: [
        { name: "constant.numeric.hex.meem", match: `${NOT_NAME_BEFORE}0[xX]\\h+${NOT_NAME_AFTER}` },
        { name: "constant.numeric.binary.meem", match: `${NOT_NAME_BEFORE}0[bB][01]+${NOT_NAME_AFTER}` },
        { name: "constant.numeric.float.meem", match: `${NOT_NAME_BEFORE}\\d+(?:\\.(?!\\.)\\d*(?:[eE][+-]?\\d+)?|[eE][+-]?\\d+)${NOT_NAME_AFTER}` },
        { name: "constant.numeric.integer.meem", match: `${NOT_NAME_BEFORE}\\d+${NOT_NAME_AFTER}` },
      ],
    },
    // `x = f() iferr:` and the lines indented under it, where `err` is the error.
    "error-block": {
      name: "meta.block.iferr.meem",
      begin: `^([ \\t]+)(?=\\S.*${NOT_NAME_BEFORE}iferr\\s*:)`,
      while: "^(?=\\1[ \\t]+\\S|[ \\t]*$)",
      patterns: [
        { name: "variable.language.error.meem", match: `(?<![\\p{L}\\p{N}_.])err${NOT_NAME_AFTER}` },
        { include: "$self" },
      ],
    },
    // `func add(units &dynlist[Unit], unit take Unit)`: `take` is a word between the name of
    // a parameter and its type. The brackets may hold several lines.
    ...(parameterWords.length
      ? {
          parameters: {
            begin: `${NOT_NAME_BEFORE}(func)\\s+([\\p{L}_][\\p{L}\\p{N}_]*)\\s*(\\[[^\\]]*\\])?\\s*\\(`,
            // A definition below ends one whose bracket is not closed yet.
            end: "\\)|(?=^(?:pub\\s+)?(?:func|struct|enum|const|errors)\\b)",
            beginCaptures: {
              1: { name: "storage.type.function.meem" },
              2: { name: "entity.name.function.meem" },
            },
            patterns: [
              {
                match: `(?:\\G|(?<=[(,،\\s]))([\\p{L}_][\\p{L}\\p{N}_]*)\\s+(${parameterWords.map(escape).join("|")})(?=\\s+[\\p{L}_]|\\s*[(&])`,
                captures: { 2: { name: "storage.modifier.meem" } },
              },
              { include: "#brackets" },
              { include: "$self" },
            ],
          },
          brackets: { begin: "[(\\[]", end: "[)\\]]|(?=^\\S)", patterns: [{ include: "#brackets" }, { include: "$self" }] },
        }
      : {}),
    "function-definition": {
      match: `${NOT_NAME_BEFORE}(func)\\s+([\\p{L}_][\\p{L}\\p{N}_]*)`,
      captures: {
        1: { name: "storage.type.function.meem" },
        2: { name: "entity.name.function.meem" },
      },
    },
    "type-definition": {
      match: `(${words(definitionWords.filter((w) => w !== "func" && w !== "extern" && w !== "danger" && w !== "impl"))})\\s+([\\p{L}_][\\p{L}\\p{N}_]*)`,
      captures: {
        1: { name: "storage.type.meem" },
        2: { name: "entity.name.type.meem" },
      },
    },
    keywords: {
      patterns: [
        { name: "keyword.control.import.meem", match: words(importWords) },
        { name: "keyword.control.meem", match: words(controlWords) },
        { name: "storage.type.meem", match: words(definitionWords) },
        { name: "storage.modifier.meem", match: words(declarationWords) },
        { name: "keyword.operator.logical.meem", match: words([...logicWords, ...operatorWords]) },
        { name: "keyword.control.wildcard.meem", match: `${NOT_NAME_BEFORE}_${NOT_NAME_AFTER}` },
      ].filter((p) => !p.match.includes("(?:)")),
    },
    constants: { name: "constant.language.meem", match: words(constantWords) },
    types: { name: "storage.type.primitive.meem", match: words(typeWords) },
    builtins: { name: "support.function.builtin.meem", match: `${words(builtinWords)}(?=\\s*(?:\\[|\\())` },
    "function-call": {
      name: "entity.name.function.call.meem",
      match: `${NOT_NAME_BEFORE}[\\p{L}_][\\p{L}\\p{N}_]*(?=\\s*\\()`,
    },
    operators: {
      patterns: [
        { name: "keyword.operator.assignment.compound.meem", match: "(?:\\+|-|\\*|/|%)=" },
        { name: "keyword.operator.comparison.meem", match: "==|!=|<=|>=|<(?!<)|>(?!>)" },
        { name: "keyword.operator.bitwise.meem", match: "<<|>>|&|\\||\\^|~" },
        { name: "keyword.operator.arithmetic.meem", match: "\\+|-|\\*|/|%" },
        ...(symbols.includes("!") ? [{ name: "keyword.operator.logical.meem", match: "!" }] : []),
        { name: "keyword.operator.assignment.meem", match: "=" },
        { name: "keyword.operator.optional.meem", match: "\\?" },
      ],
    },
    punctuation: {
      patterns: [
        { name: "punctuation.separator.comma.meem", match: ",|،" },
        { name: "punctuation.separator.colon.meem", match: ":" },
        { name: "punctuation.accessor.meem", match: "\\." },
      ],
    },
  },
};

writeFileSync(join(root, "syntaxes", "meem.tmLanguage.json"), JSON.stringify(grammar, null, 2) + "\n");

const configPath = join(root, "language-configuration.json");
const config = JSON.parse(readFileSync(configPath, "utf8"));
config.comments = { lineComment, blockComment: [block.open, block.close] };
writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n");

if (modules) {
  mkdirSync(join(root, "data"), { recursive: true });
  const { features, keywords, types, constants, extern_types, builtins, standard_errors } = lang;
  const data = { compiler: compilerVersion, features, keywords, types, constants, extern_types, builtins, standard_errors, modules };
  writeFileSync(join(root, "data", "language.json"), JSON.stringify(data, null, 1) + "\n");
}

console.log(
  `grammar written: ${kw.length} keywords, ${typeWords.length} types, ${constantWords.length} constants, ` +
    `${builtinWords.length} builtins (compiler ${compilerVersion}, contract ${lang.contract})`
);
