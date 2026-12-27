# Changelog

## 0.4.1

- **Updates**: a copy installed from a `.vsix` file looks for a newer release on GitHub once a day at most and offers it with an **Update** button. The file's SHA-256 is verified before it is installed, and nothing is installed without the button. Off with `meem.checkForUpdates`; never for a copy installed from a store.
- Every release now has the extension under a fixed name, so [releases/latest/download/meem.vsix](https://github.com/Malk-Aldawsari/meem-vscode/releases/latest/download/meem.vsix) is always the latest.
- A file you open or save is checked before other open files that wait for a check.
- New screenshots.

## 0.4.0

- Updated to Meem 0.20.3 and its tools contract 4.
- **Hover, go to definition and rename use the compiler's own answers** (`meem --symbols`), unsaved edits included, so a type shown is the type the compiler gives. The extension's own reading of the code stays for a function with a syntax error, and for an older compiler or none.
- **Libraries**: a file with no `func main` is checked with `--check --library`, so errors inside functions that nothing calls yet are found too.
- **Signatures of built-ins** have their parameters' types, and the form that fits the arguments is shown first.
- Standard errors are described on hover and in completion.

## 0.3.1

- Updated to Meem 0.20.2, which removed `void`: it is no longer highlighted or completed as a type.
- A function type that returns nothing is shown the way it is now written: `func(str)`, not `func(str) void`.

## 0.3.0

- **Errors in the editor**: a file is checked with `meem --check --json` when it is opened or saved. New setting `meem.checkOnSave`.
- **Completion** of keywords, types, built-ins, the standard library after a dot, and the names of the current file and of the files it imports, struct fields included.
- **Signature help** and **hover**, with types and `///` documentation.
- **Go to definition** (`F12`) and **rename** (`F2`) across the project; the compiler checks a rename before it is applied.
- **Snippets** for `func main`, `func`, `loop`, `if err != nil`, `struct` and `match`.

## 0.2.0

- The grammar is regenerated from compiler 0.20.1: `loop` is highlighted, and the words 0.20 removed (`for`, `while`, `global`, `trait`, `impl`, and the built-ins `substr` and `has`) no longer are.
- The example program uses `func main():` and `loop`.

## 0.1.0

First release.

- The `meem` language for `.me` files, with a TextMate grammar generated from `meem --list-keywords --json` (compiler 0.19.2).
- Comment toggling, brackets, and indentation after a line ending with `:`.
- **Run** (▶ in the editor title bar, `Ctrl+F5`) and **Build** commands in the integrated terminal; `meem file.me` before 0.20 and `meem run file.me` from 0.20 on.
- The compiler downloaded from the latest GitHub release on first use or with **Meem: Install/Update Compiler**, its SHA-256 verified, and unpacked into the extension's global storage (Linux x86_64).
- The `meem.path` and `meem.autoInstall` settings.
