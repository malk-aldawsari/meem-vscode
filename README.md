# Meem for Visual Studio Code

Official support for the [Meem](https://meemlang.org) programming language: syntax highlighting, a ▶ button that runs the current file, a build command, and the compiler downloaded and installed for you.

![Running a Meem program with the ▶ button](images/screenshot-run.png)

## Features

- **Syntax highlighting** for `.me` files: keywords, types, constants, built-in functions, strings and their escapes, numbers (decimal, `0x` hex, `0b` binary, exponents), and `//`, `///` (doc) and nested `/* */` comments. The keyword lists are generated from the compiler itself (`meem --list-keywords --json`), so they match the language exactly.
- **Editing**: comment toggling, bracket matching and auto-closing, and automatic indentation after a line that ends with `:`.
- **Run** (▶ in the editor title bar, or `Ctrl+F5`): saves the file and runs it in the integrated terminal, from the file's own directory. The extension checks the installed compiler's version and uses the right command: `meem file.me` before 0.20, `meem run file.me` from 0.20 on.
- **Build** (the ▶ menu, or **Meem: Build Executable**): `meem build file.me`, a standalone executable beside the source.
- **Compiler installation**: on first use, when no compiler is found, the extension downloads the latest official release from [GitHub](https://github.com/Malk-Aldawsari/meem-compiler/releases), verifies its SHA-256 checksum, and unpacks it into the extension's private storage. Nothing is installed system-wide. **Meem: Install/Update Compiler** fetches a newer release at any time.

![Building a standalone executable](images/screenshot-build.png)

## Requirements

The Meem compiler runs on **Linux x86_64** only for now. On other systems the extension still highlights Meem code, and says plainly that the compiler cannot be installed there. The download needs `tar` with xz support, which every mainstream Linux distribution has.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `meem.path` | empty | Path to a `meem` compiler you installed yourself. It takes precedence over everything else. |
| `meem.autoInstall` | `true` | On first use, download the latest release when no compiler is found. |

The compiler is looked up in this order: `meem.path`, then the one the extension installed, then `meem` on your `PATH`.

## Commands

| Command | What it does |
|---|---|
| **Meem: Run File** | Save and run the current file in the terminal. |
| **Meem: Build Executable** | Save and build the current file with `meem build`. |
| **Meem: Install/Update Compiler** | Download, verify and install the latest compiler release. |
| **Meem: Show Compiler Version** | Which compiler is in use, its version and where it came from. |

## Development

```sh
npm install
npm run compile
npm run test:grammar            # grammar and unit tests, no VS Code needed
npm test                        # the full suite inside VS Code (needs a display, or Xvfb)
npm run generate-grammar        # regenerate the grammar from `meem` on PATH (or MEEM=/path/to/meem)
npm run package                 # meem-0.2.0.vsix
```

The full suite runs headless in a container (see `docker/`):

```sh
podman build -t meem-vscode-test -f docker/Containerfile docker
podman run --rm --userns=keep-id -v "$PWD":/work:Z meem-vscode-test ./docker/run-tests.sh
```

Add `-e MEEM_TEST_REAL=1` to also download the real compiler from GitHub and run and build a program with it.

## License

Apache License 2.0; see [LICENSE](LICENSE) and [NOTICE](NOTICE). The Meem name and logo are trademarks and are not covered by the license; see [TRADEMARKS.md](TRADEMARKS.md).
