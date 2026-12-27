// Pure helpers (no vscode import) so they can be unit-tested directly.

export interface Version {
  major: number;
  minor: number;
  patch: number;
  raw: string;
}

export function parseVersion(text: string): Version | undefined {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(text);
  if (!m) {
    return undefined;
  }
  return { major: +m[1], minor: +m[2], patch: +m[3], raw: m[0] };
}

export function compareVersions(a: Version, b: Version): number {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

/** 0.20.0 replaced `meem file.me` with `meem run file.me`. */
export const RUN_SUBCOMMAND_SINCE: Version = { major: 0, minor: 20, patch: 0, raw: "0.20.0" };

export function usesRunSubcommand(version: Version | undefined): boolean {
  // Unknown version: assume the current form, since anything new enough to
  // hide its version is also new enough to have `meem run`.
  if (!version) {
    return true;
  }
  return compareVersions(version, RUN_SUBCOMMAND_SINCE) >= 0;
}

export function runArgs(version: Version | undefined, file: string): string[] {
  return usesRunSubcommand(version) ? ["run", file] : [file];
}

export function buildArgs(file: string): string[] {
  return ["build", file];
}

/** Quote one argument for the shell that runs in the integrated terminal. */
export function shellQuote(arg: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") {
    // PowerShell (the default Windows terminal): single quotes, doubled inside.
    return "'" + arg.replace(/'/g, "''") + "'";
  }
  if (/^[A-Za-z0-9_\-+./:=@%]+$/.test(arg)) {
    return arg;
  }
  return "'" + arg.replace(/'/g, "'\\''") + "'";
}

export function commandLine(executable: string, args: string[], platform: NodeJS.Platform = process.platform): string {
  const exe = shellQuote(executable, platform);
  const prefix = platform === "win32" ? "& " : "";
  return prefix + [exe, ...args.map((a) => shellQuote(a, platform))].join(" ");
}

/** Release asset names: meem-<version>-linux-x86_64.tar.xz and its .sha256. */
export function pickAssets<T extends { name: string }>(assets: T[]): { archive?: T; checksum?: T } {
  const archive = assets.find((a) => /^meem-.*-linux-x86_64\.tar\.xz$/.test(a.name));
  const checksum = archive ? assets.find((a) => a.name === archive.name + ".sha256") : undefined;
  return { archive, checksum };
}

/** The first 64-hex-digit token of a sha256sum-style file. */
export function parseChecksum(text: string): string | undefined {
  const m = /\b([0-9a-fA-F]{64})\b/.exec(text);
  return m ? m[1].toLowerCase() : undefined;
}

export function isSupportedPlatform(platform: string = process.platform, arch: string = process.arch): boolean {
  return platform === "linux" && arch === "x64";
}

/**
 * Whether the editor's `extensions.json` says that an extension was installed
 * from a .vsix file; undefined when it is not listed there. Editors write the
 * source; older ones (1.85) do not, but give what comes from a store its ids.
 */
export function installedFromFile(extensionsJson: string, id: string, folder: string): boolean | undefined {
  interface Entry {
    identifier?: { id?: string; uuid?: string };
    relativeLocation?: string;
    location?: { path?: string };
    metadata?: { source?: string; id?: string; publisherId?: string };
  }
  let entries: Entry[];
  try {
    entries = JSON.parse(extensionsJson) as Entry[];
  } catch {
    return undefined;
  }
  const entry =
    Array.isArray(entries) &&
    entries.find(
      (e) =>
        e.identifier?.id?.toLowerCase() === id.toLowerCase() &&
        (e.relativeLocation ?? e.location?.path?.split("/").pop()) === folder
    );
  if (!entry || !entry.metadata) {
    return undefined;
  }
  const { source, id: storeId, publisherId } = entry.metadata;
  return source ? source === "vsix" : !storeId && !publisherId && !entry.identifier?.uuid;
}
