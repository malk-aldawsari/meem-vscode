import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import { execFile } from "child_process";
import { CompilerManager } from "./compiler";
import * as os from "os";
import { Limiter, Overlay, runSymbols } from "./check";
import { Answer } from "./language/answer";
import { completed, LanguageInfo, ListedModule } from "./language/info";
import { Project } from "./language/project";

function json<T>(compiler: string, args: string[], cwd?: string): Promise<T> {
  return new Promise((resolve, reject) => {
    execFile(compiler, [...args, "--json"], { cwd, timeout: 30000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      try {
        resolve(JSON.parse(stdout) as T);
      } catch {
        reject(err ?? new Error(`${args.join(" ")} printed no JSON`));
      }
    });
  });
}

/** Asks a compiler about its language and its standard library. */
async function askCompiler(compiler: string): Promise<{ info: Omit<LanguageInfo, "compiler">; stdlib: Record<string, string> }> {
  const [words, { modules }] = await Promise.all([
    json<Omit<LanguageInfo, "modules" | "compiler">>(compiler, ["--list-keywords"]),
    // From the compiler's own folder: only the standard modules are wanted.
    json<{ modules: { name: string; origin: string; path: string }[] }>(compiler, ["--list-modules"], path.dirname(compiler)),
  ]);
  const standard = modules.filter((m) => m.origin === "standard");
  const stdlib: Record<string, string> = {};
  const listed: Record<string, ListedModule> = {};
  for (const m of standard) {
    const description = await json<ListedModule>(compiler, ["--list-module", m.name], path.dirname(compiler));
    if (!description.functions) {
      continue;
    }
    listed[m.name] = description;
    // A module whose source cannot be read is known from its description alone.
    if (fs.existsSync(m.path)) {
      stdlib[m.name] = m.path;
    }
  }
  return { info: { ...words, modules: listed }, stdlib };
}

export function realPath(file: string): string {
  try {
    return fs.realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

/** Keeps one Project in step with the editor, the disk and the compiler. */
export class LanguageService implements vscode.Disposable {
  private info: LanguageInfo;
  private readonly bundled: LanguageInfo;
  /** The compiler's answers about the files as they are now. */
  private readonly answers = new Map<string, Promise<Answer | undefined>>();
  private readonly limiter = new Limiter(2);
  private stdlib: Record<string, string> = {};
  private current: Project | undefined;
  private dirty = true;
  private readonly reads = new Map<string, { text: string; version: string } | undefined>();
  private readonly disposables: vscode.Disposable[] = [];
  private asked = "";
  /** Settles when the compiler has been asked about its language. */
  ready: Promise<void>;

  constructor(context: vscode.ExtensionContext, private readonly compilers: CompilerManager, private readonly log: vscode.OutputChannel) {
    this.info = this.bundled = JSON.parse(fs.readFileSync(context.asAbsolutePath("data/language.json"), "utf8")) as LanguageInfo;
    const touch = () => {
      this.dirty = true;
      this.answers.clear();
    };
    const watcher = vscode.workspace.createFileSystemWatcher("**/*.me");
    this.disposables.push(
      watcher,
      watcher.onDidChange(touch),
      watcher.onDidCreate(touch),
      watcher.onDidDelete(touch),
      vscode.workspace.onDidChangeTextDocument(touch),
      vscode.workspace.onDidOpenTextDocument(() => {
        this.dirty = true; // the same content, read from another place
      }),
      vscode.workspace.onDidCloseTextDocument(touch),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this.current = undefined;
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("meem.path")) {
          this.ready = this.refresh();
        }
      }),
      compilers.onDidInstall(() => {
        this.ready = this.refresh();
      })
    );
    this.ready = this.refresh();
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }

  private async refresh(): Promise<void> {
    const compiler = await this.compilers.resolve(true);
    const key = compiler ? `${compiler.path}|${compiler.version?.raw}` : "";
    if (!compiler || key === this.asked) {
      return; // without a compiler, data/language.json does
    }
    this.asked = key;
    try {
      const { info, stdlib } = await askCompiler(compiler.path);
      if (this.asked === key) {
        this.info = completed({ ...info, compiler: compiler.version?.raw ?? "unknown" }, this.bundled);
        this.answers.clear();
        this.stdlib = stdlib;
        this.current = undefined;
      }
    } catch (err) {
      this.log.appendLine(`could not ask ${compiler.path} about the language: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Whether the installed compiler has a feature of `--list-keywords`. */
  has(feature: string): boolean {
    return this.asked !== "" && this.info !== this.bundled && this.info.features.includes(feature);
  }

  /** What the compiler says of the names in a program, unsaved edits included; undefined when it cannot say. */
  symbols(file: string): Promise<Answer | undefined> {
    let answer = this.answers.get(file);
    if (!answer) {
      answer = this.askSymbols(file).catch((err) => {
        this.log.appendLine(`symbols of ${file} failed: ${err instanceof Error ? err.message : String(err)}`);
        return undefined;
      });
      this.answers.set(file, answer);
    }
    return answer;
  }

  private async askSymbols(file: string): Promise<Answer | undefined> {
    await this.ready;
    const compiler = await this.compilers.resolve(true);
    if (!compiler || !this.has("symbols")) {
      return undefined;
    }
    return this.limiter.run(async () => {
      const { project } = this;
      const text = project.decls(file)?.lexed.text;
      if (text === undefined) {
        return undefined;
      }
      const unsaved = vscode.workspace.textDocuments.filter(
        (d) => d.languageId === "meem" && d.isDirty && d.uri.scheme === "file" && d.fileName !== file
      );
      const dir = unsaved.length ? await fs.promises.mkdtemp(path.join(os.tmpdir(), "meem-symbols-")) : undefined;
      try {
        const overlays: Overlay[] = [];
        for (const d of unsaved) {
          const content = path.join(dir!, `${overlays.length}.me`);
          await fs.promises.writeFile(content, d.getText());
          overlays.push({ path: d.fileName, content });
        }
        const result = await runSymbols(compiler.path, file, { text, overlays });
        // Positions in a text that changed meanwhile mean nothing.
        return this.project.decls(file)?.lexed.text === text ? new Answer(this.project, file, result, realPath) : undefined;
      } finally {
        if (dir) {
          await fs.promises.rm(dir, { recursive: true, force: true });
        }
      }
    });
  }

  private read(file: string): { text: string; version: string } | undefined {
    if (this.reads.has(file)) {
      return this.reads.get(file);
    }
    let content: { text: string; version: string } | undefined;
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.scheme === "file" && d.fileName === file);
    if (doc) {
      content = { text: doc.getText(), version: `open ${doc.version} ${doc.isDirty}` };
    } else {
      try {
        const stat = fs.statSync(file);
        content = stat.isFile() ? { text: fs.readFileSync(file, "utf8"), version: `disk ${stat.mtimeMs} ${stat.size}` } : undefined;
      } catch {
        content = undefined;
      }
    }
    this.reads.set(file, content);
    return content;
  }

  get project(): Project {
    if (!this.current) {
      this.current = new Project(
        {
          read: (file) => this.read(file),
          list: (folder) => {
            try {
              return fs.readdirSync(folder);
            } catch {
              return [];
            }
          },
        },
        this.info,
        {
          stdlib: this.stdlib,
          roots: vscode.workspace.workspaceFolders?.map((f) => f.uri.fsPath) ?? [],
          meemPath: (process.env.MEEM_PATH ?? "").split(path.delimiter).filter(Boolean),
        }
      );
      this.dirty = true;
    }
    if (this.dirty) {
      this.dirty = false;
      this.reads.clear();
      this.current.changed();
    }
    return this.current;
  }
}
