// Downloads from GitHub releases, shared by the compiler's and the extension's updates.
import * as vscode from "vscode";
import * as fs from "fs";
import * as crypto from "crypto";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { parseChecksum } from "./commandLine";

// Nothing about the user or the project is sent.
const USER_AGENT = "meem-vscode";

export interface Asset {
  name: string;
  browser_download_url: string;
  size: number;
}

export interface Release {
  tag_name: string;
  /** The release notes. */
  body?: string | null;
  draft?: boolean;
  prerelease?: boolean;
  assets: Asset[];
}

export async function get(url: string, token: vscode.CancellationToken): Promise<Response> {
  const controller = new AbortController();
  const sub = token.onCancellationRequested(() => controller.abort());
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/vnd.github+json, application/octet-stream" },
      redirect: "follow",
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`${url} answered HTTP ${res.status}`);
    }
    return res;
  } finally {
    sub.dispose();
  }
}

/** Downloads `asset` to `file` and returns its sha256; throws unless it is the one in `checksum`. */
export async function downloadVerified(
  asset: Asset,
  checksum: Asset,
  file: string,
  token: vscode.CancellationToken,
  onProgress: (bytes: number, total: number) => void = () => undefined
): Promise<string> {
  const expected = parseChecksum(await (await get(checksum.browser_download_url, token)).text());
  if (!expected) {
    throw new Error(`${checksum.name} holds no sha256 digest`);
  }
  const res = await get(asset.browser_download_url, token);
  const total = Number(res.headers.get("content-length")) || asset.size || 0;
  const hash = crypto.createHash("sha256");
  let seen = 0;
  const body = Readable.fromWeb(res.body as never);
  body.on("data", (chunk: Buffer) => {
    hash.update(chunk);
    seen += chunk.length;
    onProgress(seen, total);
  });
  const sub = token.onCancellationRequested(() => body.destroy(new vscode.CancellationError()));
  try {
    await pipeline(body, fs.createWriteStream(file));
  } finally {
    sub.dispose();
  }
  if (token.isCancellationRequested) {
    throw new vscode.CancellationError();
  }
  const actual = hash.digest("hex");
  if (actual !== expected) {
    throw new Error(`the checksum of ${asset.name} does not match (expected ${expected}, got ${actual}); nothing was installed`);
  }
  return actual;
}
