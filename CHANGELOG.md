# Changelog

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
