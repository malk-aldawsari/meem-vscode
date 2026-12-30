import * as crypto from "crypto";
import * as fs from "fs";
import * as http from "http";
import * as path from "path";
import { execFileSync } from "child_process";

/** A fake release server: a tar.xz holding a `meem` shell script that logs its arguments. */
export class FakeReleases {
  server!: http.Server;
  url = "";
  archive = Buffer.alloc(0);
  archiveName = "";
  digest = "";
  tag = "";
  /** The notes of the latest release. */
  notes = "";
  /** The releases before the latest one, the newest first. */
  private older: { tag_name: string; body: string; assets: object[] }[] = [];
  private readonly archives = new Map<string, { archive: Buffer; digest: string }>();
  /** What was asked for since it was last emptied. */
  requests: string[] = [];
  /** Ends the connection in the middle of the archive. */
  cut = false;
  /** Holds the archive back until this settles. */
  gate: Promise<void> | undefined;

  constructor(private readonly dir: string, readonly logFile: string) {}

  /** Forgets every release. */
  clear(): void {
    this.older = [];
    this.tag = "";
  }

  private release(): { tag_name: string; body: string; assets: object[] } {
    const asset = (name: string, size: number) => ({ name, browser_download_url: `${this.url}/dl/${name}`, size });
    return { tag_name: this.tag, body: this.notes, assets: [asset(this.archiveName, this.archive.length), asset(`${this.archiveName}.sha256`, 100)] };
  }

  /** Publishes a release, which becomes the latest one. */
  build(version: string, selfTest = 0, notes = ""): void {
    if (this.tag && this.tag !== `v${version}`) {
      this.older.unshift(this.release());
      this.archives.set(this.archiveName, { archive: this.archive, digest: this.digest });
    }
    this.notes = notes;
    const top = `meem-${version}-linux-x86_64`;
    const stage = fs.mkdtempSync(path.join(this.dir, "stage-"));
    fs.mkdirSync(path.join(stage, top));
    const script = [
      "#!/bin/sh",
      `if [ "$1" = "--version" ]; then echo '{"name": "meem", "version": "${version}"}'; exit 0; fi`,
      `if [ "$1" = "--self-test" ]; then echo "self-check"; exit ${selfTest}; fi`,
      `case "$1" in --*) exit 1;; esac`, // checks and questions about the language
      `echo "${version}: $*" >> '${this.logFile}'`,
    ].join("\n");
    fs.writeFileSync(path.join(stage, top, "meem"), script + "\n", { mode: 0o755 });
    this.archiveName = `${top}.tar.xz`;
    const out = path.join(this.dir, this.archiveName);
    execFileSync("tar", ["-cJf", out, "-C", stage, top]);
    this.archive = fs.readFileSync(out);
    this.digest = crypto.createHash("sha256").update(this.archive).digest("hex");
    this.tag = `v${version}`;
  }

  async start(): Promise<void> {
    this.server = http.createServer((req, res) => {
      this.requests.push(req.url ?? "");
      if (req.url === "/releases/latest") {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(this.release()));
      } else if (req.url === "/releases?per_page=100") {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify([this.release(), ...this.older]));
      } else if (req.url === `/dl/${this.archiveName}`) {
        res.setHeader("content-length", String(this.archive.length));
        const send = () => {
          if (this.cut) {
            res.write(this.archive.subarray(0, this.archive.length / 2), () => res.destroy());
          } else {
            res.end(this.archive);
          }
        };
        void (this.gate ?? Promise.resolve()).then(send);
      } else if (req.url === `/dl/${this.archiveName}.sha256`) {
        res.end(`${this.digest}  ${this.archiveName}\n`);
      } else {
        const name = (req.url ?? "").replace(/^\/dl\//, "");
        const old = this.archives.get(name.replace(/\.sha256$/, ""));
        res.statusCode = old ? 200 : 404;
        res.end(old && (name.endsWith(".sha256") ? `${old.digest}  ${name}\n` : old.archive));
      }
    });
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    const addr = this.server.address() as { port: number };
    this.url = `http://127.0.0.1:${addr.port}`;
  }

  stop(): void {
    this.server?.close();
  }
}
