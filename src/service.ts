import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import { execFile } from "child_process";
import { CompilerManager } from "./compiler";
import { LanguageInfo, ListedModule } from "./language/info";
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

/** Keeps one Project in step with the editor, the disk and the compiler. */
export class LanguageService implements vscode.Disposable {
  private info: LanguageInfo;
  private stdlib: Record<string, string> = {};
  private current: Project | undefined;
  private dirty = true;
  private readonly reads = new Map<string, { text: string; version: string } | undefined>();
  private readonly disposables: vscode.Disposable[] = [];
  private asked = "";
  /** Settles when the compiler has been asked about its language. */
  ready: Promise<void>;

  constructor(context: vscode.ExtensionContext, private readonly compilers: CompilerManager, private readonly log: vscode.OutputChannel) {
    this.info = JSON.parse(fs.readFileSync(context.asAbsolutePath("data/language.json"), "utf8")) as LanguageInfo;
    const touch = () => {
      this.dirty = true;
    };
    const watcher = vscode.workspace.createFileSystemWatcher("**/*.me");
    this.disposables.push(
      watcher,
      watcher.onDidChange(touch),
      watcher.onDidCreate(touch),
      watcher.onDidDelete(touch),
      vscode.workspace.onDidChangeTextDocument(touch),
      vscode.workspace.onDidOpenTextDocument(touch),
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
        this.info = { ...info, compiler: compiler.version?.raw ?? "unknown" };
        this.stdlib = stdlib;
        this.current = undefined;
      }
    } catch (err) {
      this.log.appendLine(`could not ask ${compiler.path} about the language: ${err instanceof Error ? err.message : String(err)}`);
    }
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
