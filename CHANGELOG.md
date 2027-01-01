# Changelog

## 0.8.0

- Updated to Meem 0.25.0. **`take`** before the type of a parameter is highlighted, completed there and nowhere else, and shown in the signature of a function. Anywhere else it stays an ordinary name.
- `loop i, x in q` over a list, an array or a part of them: the place and the item have their types.
- `collections.Slots` and its handles are completed (`Handle`, `slot_add`, `slot_find`, `slot_take`, `slot_handle`, `slot_len`). What a module offers is also completed where a type is written: `units &collections.`
- Snippets: `loop i, x`, and `slot_find`, which looks for a thing by its handle and goes on when it is not `nil`.
- An error inside a module of yours is shown at its own line, as the compiler reports it now, and once when the module is open beside the program that imports it. One that depends on the call has a link to the call.
- **Meem: Migrate this file** is in the Command Palette for every `.me` file. For a program of 0.23 or 0.24 there is nothing to rewrite, and the lines that mean something else in 0.25 are shown in the Problems view.
- Meem 0.25.0 changes what some programs mean, so the extension asks before it updates your compiler to it. The question now names `meem migrate`.

## 0.7.1

- Updated to Meem 0.24.0: `reserve` is highlighted and completed. In `loop k, v in m` the key and the value have their types; `q[a:b]` is understood as a list, and `counts array[i64, 256]` as an array that starts at zero. `import json` finds your own `json.me` before a standard module with that name, as the compiler does now.
- **New quick fix**: `copy(q[a:b])` where a part of a list is kept (`E0699`). It is not offered where a copy would not help, as in `sort(q[1:])`.
- Snippet: `loop k, v`, over the keys of a map and their values.
- The question before a compiler release that changes the language says **includes safety fixes** when a release between yours and the latest has them, as 0.22.1 does. When the release has no migration guide, as 0.24.0, the question links to its page.

## 0.7.0

- Updated to Meem 0.23.0: `pub`, `try`, `iferr:`, `error.Name("text")` and parameters that share a type (`folder, prefix str`) are highlighted, completed and understood; `private`, `with` and `from` are ordinary names. In the block of an `iferr:`, `err` is highlighted, completed and has its type. What a file offers is what it marks with `pub`.
- **Migrate this file**: a button for a file in the syntax of an earlier Meem. It runs the compiler's own `meem migrate` after you agree to the list of files, keeps the originals, and shows what is left to you at its lines. It never runs by itself, and needs Meem 0.23.0 or later.
- **New quick fixes**: `try` or `iferr:` at a call that may fail (`E0670`), `pub` before a name that another file uses (`E0656`, `E0661`, `E0666`), and no `&` where a built-in takes none (`E0658`).
- Snippets: `iferr`, `try`, `func error` (a function that returns `error?`) and `pub func`. They replace `if err != nil` and `valerr`.
- Meem 0.23.0 changes the language, so the extension asks before it updates your compiler to it. A compiler you keep at 0.22 is supported as before.

## 0.6.1

- **A compiler release that changes the language is no longer installed without a question.** You are asked once for each: **Update** or **Not now**, with a link to the migration guide. After **Not now** your compiler goes on working, and the update stays available from the status bar, which shows an arrow. Releases that break no programs are still installed by themselves, also those that come before the one you put off.
- Before Meem 1.0, a change of the middle number (0.22 to 0.23) counts as breaking and a change of the last one does not, unless the release notes say otherwise. 0.22.1 counts as breaking, for its small changes of the syntax.

## 0.6.0

- Updated to Meem 0.22.0: `dynlist`, `dynmap`, `not`, `char`, `swap`, `sorted` and tuples with no names are highlighted, completed and understood; `!` and the `free_*` functions of `collections` are gone. What a module offers is completed with its name: `math.sqrt`.
- **Quick fixes** where the compiler says what to write: `copy(a)` where a list moved (`E0627`, `E0636`), and `dynlist` or `dynmap` where a list or a map that changes is made (`E0610`, `E0611`). They are offered, never applied by themselves.
- **Older files**: when a file is in the syntax of an earlier Meem, a message offers the [migration guide](https://github.com/Malk-Aldawsari/meem-compiler/blob/v0.22.0/docs/handbook/migration/0.21-to-0.22.md), once for each release that changed the language. The file is not touched.
- New snippets `dynlist` and `dynmap`. The snippets and examples are in the syntax of 0.22, with no `free`.

## 0.5.0

- **The compiler updates itself**: when the editor starts, and once a day at most, a newer release is downloaded, verified (SHA-256), tried, and then used, without a question. A message says **Meem updated to X**, with a **What's new** button. The old version stays until the new one works, and while a program runs with it; when anything fails, it simply goes on. Off with the new setting `meem.autoUpdateCompiler`. A compiler from `meem.path` or `PATH` is never changed; you are told once for each release that it is older.
- **The compiler's version in the status bar** for `.me` files; a click runs **Meem: Install/Update Compiler**.
- Updated to Meem 0.21.0: lists and maps are freed by themselves, and pointers are written inside `danger`. New snippet `danger`, and the examples no longer call `free`. Programs written for 0.20 may need changes: see the [migration guide](https://github.com/Malk-Aldawsari/meem-compiler/blob/v0.21.0/docs/handbook/migration/0.20-to-0.21.md).
- **Meem: Install/Update Compiler** no longer installs a second compiler without a word when yours comes from `meem.path` or `PATH`.
- Cancelling a download stops it at once.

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
