// The folders of the compilers the extension installed, one for each version, side by side.
// No vscode import, so it can be unit-tested directly.
import * as fs from "fs";
import * as path from "path";

/** Another window is changing the installed compiler. */
export class BusyError extends Error {
  constructor() {
    super("another window is installing the Meem compiler");
  }
}

const HOUR = 60 * 60 * 1000;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Runs `task` while no other window runs one in the same folder. */
export async function exclusively<T>(root: string, task: () => Promise<T>): Promise<T> {
  fs.mkdirSync(root, { recursive: true });
  const lock = path.join(root, ".lock");
  const take = () => fs.writeFileSync(lock, String(process.pid), { flag: "wx" });
  try {
    take();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
      throw err;
    }
    // An editor that was closed or killed meanwhile leaves its lock behind.
    let stale = true;
    try {
      const pid = Number(fs.readFileSync(lock, "utf8"));
      const age = Date.now() - fs.statSync(lock).mtimeMs;
      stale = pid > 0 ? !alive(pid) || age > HOUR : age > 60 * 1000;
    } catch {
      // released just now
    }
    if (!stale) {
      throw new BusyError();
    }
    fs.rmSync(lock, { force: true });
    try {
      take();
    } catch {
      throw new BusyError();
    }
  }
  try {
    return await task();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

/** Whether a process runs a program from this folder. Linux only, as the compiler is. */
export function inUse(dir: string): boolean {
  let real: string;
  let pids: string[];
  try {
    real = fs.realpathSync(dir) + path.sep;
    pids = fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p));
  } catch {
    return true; // it cannot be known
  }
  return pids.some((pid) => {
    try {
      return fs.readlinkSync(`/proc/${pid}/exe`).startsWith(real);
    } catch {
      return false; // it ended, or it is another user's
    }
  });
}

/** A folder for a version that nothing is in yet: one that exists may be in use. */
export function freshFolder(root: string, version: string): string {
  let dir = path.join(root, version);
  for (let n = 2; fs.existsSync(dir); n++) {
    dir = path.join(root, `${version}-${n}`);
  }
  return dir;
}

/**
 * Removes the versions that are no longer used, and what an interrupted download left.
 * Nothing goes for a while after an update: a command that was just sent to a terminal,
 * or another window, may still be about to start the version before it.
 */
export async function sweep(root: string, current: { dir: string; since: number }, now = Date.now()): Promise<string[]> {
  const removed: string[] = [];
  if (now - current.since < HOUR / 6) {
    return removed;
  }
  for (const entry of fs.readdirSync(root)) {
    const full = path.join(root, entry);
    const old = /^\d+\.\d+\.\d+/.test(entry) && full !== current.dir && !inUse(full);
    const left = entry.startsWith(".download-") && now - fs.statSync(full).mtimeMs > 24 * HOUR;
    if (old || left) {
      await fs.promises.rm(full, { recursive: true, force: true });
      removed.push(entry);
    }
  }
  return removed;
}
