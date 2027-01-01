# Meem for Visual Studio Code

Official support for the [Meem](https://meemlang.org) programming language: the compiler's errors in the editor, completion, signatures and documentation, go to definition, rename, a ▶ button that runs the current file, and the compiler downloaded and installed for you.

![An error underlined in the editor, with its message and number](images/screenshot-errors.png)

## Install

1. Download [**meem.vsix**](https://github.com/Malk-Aldawsari/meem-vscode/releases/latest/download/meem.vsix), always the latest release ([its SHA-256](https://github.com/Malk-Aldawsari/meem-vscode/releases/latest/download/meem.vsix.sha256)).
2. In the Extensions view, open the **…** menu and choose **Install from VSIX…**, or run `code --install-extension meem.vsix` (`codium` for VSCodium).

![Install from VSIX in the menu of the Extensions view](images/screenshot-install-vsix.png)

A copy installed this way looks for a newer release on GitHub once a day at most, and offers it with an **Update** button. Nothing is downloaded or installed until you press it; the file's SHA-256 is verified first. Turn this off with `meem.checkForUpdates`. A copy installed from a store leaves updates to the store.

## Features

- **Errors as you save**: a file is checked by the compiler when it is opened or saved, and each error is underlined at its place with its message, its hint and its number (`E0138`). An error in an imported file is shown in that file.
- **Quick fixes** (the light bulb, or `Ctrl+.`) where the compiler says what to write: `try` or `iferr:` at a call that may fail (`E0670`); `pub` before a name that another file uses, in the file that has it (`E0656`, `E0661`, `E0666`); no `&` where a built-in takes none (`E0658`); `copy(q[a:b])` where a part of a list is kept (`E0699`); `copy(a)` on the line where a list moved (`E0627`, `E0636`), and `dynlist` or `dynmap` where a list or a map that the program changes is made (`E0610`, `E0611`). Nothing is changed until you choose one.
- **Migrate this file** (the wand in the editor title bar), for a file in the syntax of an earlier Meem: the compiler's own `meem migrate` rewrites it, with the files it imports. It never runs by itself: you see the names of the files first, and agree. The originals stay beside them (`.bak`), and nothing is written unless the result compiles. What only you can decide is shown at its lines in the Problems view, and so are the lines that may mean something else now. The command is in the Command Palette for every `.me` file, and the wand only where the syntax is an older one. A message also offers the migration guide, once for each release that changed the language.

  ![The Migrate this file button in the title bar of the editor](images/screenshot-migrate.png)

- **Completion**: keywords, types and built-ins; the functions of the standard library after a dot (`fs.`, `math.`, ...); and the functions, variables, structs and their fields, enums and errors of the current file and the files it imports, saved or not.

  ![Completion after fs.](images/screenshot-completion.png)

- **Signatures and hover**: writing `(` shows the parameters and which one you are at; pointing at a name shows its type or signature and the `///` documentation above it.

  ![The signature of a call](images/screenshot-signature.png)

  ![A function's signature and documentation on hover](images/screenshot-hover.png)

- **Go to definition** (`F12`), into imported files and the standard library too, and **rename** (`F2`) across the project. A rename is refused, with the reason, when a use of the name cannot be understood, when the new name is taken, or when the compiler finds that it would break the program.
- **Snippets**: `main`, `func`, `loop` (over items, `loop i, x` with their places, `loop k, v` over a map, `loop range`, `loop while`), `iferr`, `try`, `func error` (a function that may fail), `pub func`, `struct`, `match`, `dynlist`, `dynmap`, `slot_find` (a thing of a `collections.Slots` by its handle) and `danger`.
- **Syntax highlighting**, comment toggling, bracket matching, and indentation after a line that ends with `:`. The keyword lists are generated from the compiler itself (`meem --list-keywords --json`). In the block of an `iferr:`, `err` has a colour of its own.
- **Run** (▶ in the editor title bar, or `Ctrl+F5`): saves the file and runs it in the integrated terminal, from the file's own directory. The extension checks the installed compiler's version and uses the right command: `meem file.me` before 0.20, `meem run file.me` from 0.20 on.

  ![The ▶ button, and the program's output in the terminal](images/screenshot-run.png)

- **Build** (the ▶ menu, or **Meem: Build Executable**): `meem build file.me`, a standalone executable beside the source.
- **Compiler installation**: on first use, when no compiler is found, the extension downloads the latest official release from [GitHub](https://github.com/Malk-Aldawsari/meem-compiler/releases), verifies its SHA-256 checksum, and unpacks it into the extension's private storage. Nothing is installed system-wide. **Meem: Install/Update Compiler** fetches a newer release at any time.
- **Compiler updates**: when the editor starts, and once a day at most, the extension looks for a newer compiler release and installs it by itself when it breaks no programs, then says **Meem updated to X** with a **What's new** button. Before a release that changes the language it asks, once: **Update** or **Not now**, with a link to the migration guide and the name of the command that checks your programs, and says so when safety fixes are on the way. After **Not now** your compiler goes on working, still gets the releases that break nothing, and an arrow beside its version in the status bar is there for when you are ready. The new version is verified (SHA-256) and tried before it is used, and the old one stays until then and for as long as a program runs with it. Without a network, or when anything fails, the old one goes on. Turn this off with `meem.autoUpdateCompiler`. A compiler of your own, from `meem.path` or your `PATH`, is never changed: you are told once for each release that it is older.
- **The compiler's version** is in the status bar while a `.me` file is in front; a click runs **Meem: Install/Update Compiler**.

![Building a standalone executable](images/screenshot-build.png)

## Requirements

The Meem compiler runs on **Linux x86_64** only for now. On other systems the extension still highlights, completes and renames, and says plainly that the compiler cannot be installed there; errors come from the compiler, so they are not shown. The download needs `tar` with xz support, which every mainstream Linux distribution has.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `meem.path` | empty | Path to a `meem` compiler you installed yourself. It takes precedence over everything else. |
| `meem.checkOnSave` | `true` | Check a file with the compiler when it is opened or saved. |
| `meem.checkForUpdates` | `true` | Look for a newer release of the extension once a day, when it was installed from a `.vsix` file. |
| `meem.autoUpdateCompiler` | `true` | Look for a newer compiler release once a day at most, when the extension installed the compiler: install it by itself, or ask first when it changes the language. |
| `meem.autoInstall` | `true` | On first use, download the latest release when no compiler is found. |

The compiler is looked up in this order: `meem.path`, then the one the extension installed, then `meem` on your `PATH`.

## Commands

| Command | What it does |
|---|---|
| **Meem: Run File** | Save and run the current file in the terminal. |
| **Meem: Build Executable** | Save and build the current file with `meem build`. |
| **Meem: Migrate this file** | `meem migrate`: rewrites a file in an older syntax, after you agree, and shows the lines to look at. |
| **Meem: Install/Update Compiler** | Download, verify and install the latest compiler release. |
| **Meem: Show Compiler Version** | Which compiler is in use, its version and where it came from. |

## Limits

- Errors describe the saved file; they are refreshed on save, not on every key.
- Types, definitions and uses come from the compiler (`meem --symbols`, from Meem 0.20.3 on). Inside a function with a syntax error, and with an older compiler or none, the extension reads the code itself, and may show a name without its type.
- Completion and signatures work on code that is still being written, so they always use the extension's own reading, with the compiler's list of built-ins and modules.
- A file with definitions and no `func main()` is taken for a library, and is not asked for one.

## Development

```sh
npm install
npm run compile
npm run test:grammar            # grammar and unit tests, no VS Code needed
npm test                        # the full suite inside VS Code (needs a display, or Xvfb)
npm run generate-grammar        # regenerate the grammar and data/language.json from `meem` on PATH (or MEEM=/path/to/meem)
npm run package                 # meem-<version>.vsix and the same file as meem.vsix, each with its .sha256
```

The full suite runs headless in a container (see `docker/`):

```sh
podman build -t meem-vscode-test -f docker/Containerfile docker
podman run --rm --userns=keep-id -v "$PWD":/work:Z meem-vscode-test ./docker/run-tests.sh
```

Variables, given with `-e`:

- `MEEM_TEST_COMPILER=/path/in/container/meem`: a real compiler (mount it with `-v`). The tests of errors, hover, definition and rename need it, and are skipped without it.
- `MEEM_TEST_EDITOR=/path/in/container/codium`: another build of the editor, such as VSCodium.
- `MEEM_TEST_REAL=1`: also download the real compiler from GitHub, and run and build a program with it.
- `MEEM_TEST_PART=suite` or `installed`: only the main suite, or only the tests of the packed and installed extension and its update.
- `MEEM_TEST_GITHUB=1` (with `MEEM_TEST_PART=installed`): update an old copy from the latest release on GitHub.
- `MEEM_TEST_UPGRADE_FROM=/path/meem-0.19.2-linux-x86_64` (with `MEEM_TEST_PART=installed`; several with `:`): start with this compiler installed, and update it from GitHub.
- `MEEM_SCREENSHOT_DIR=/work/test-output`: also take the pictures in `images/`.
- `MEEM_TEST_ONLY=rename`: only the test files whose name has this in it (several with `,`); `MEEM_TEST_GREP=E0627`: only the tests whose name has it.

## License

Apache License 2.0; see [LICENSE](LICENSE) and [NOTICE](NOTICE). The Meem name and logo are trademarks and are not covered by the license; see [TRADEMARKS.md](TRADEMARKS.md).
