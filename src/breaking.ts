// Which compiler releases may break programs (no vscode import, so it can be tested directly).
import { compareVersions, Version } from "./commandLine";

/** Breaking, whatever its number and its notes say. */
const KNOWN_BREAKING = ["0.22.1"];
/** Fixes the safety of programs, whatever its notes say. */
const KNOWN_SAFETY = ["0.22.1"];
const HANDBOOK = "https://github.com/Malk-Aldawsari/meem-compiler";

export interface Published {
  version: Version;
  /** The release notes. */
  notes: string;
}

/** What the notes say with `<!-- meem:breaking -->` or `<!-- meem:compatible -->`; nobody sees either on the page. */
export function marked(notes: string): "breaking" | "compatible" | undefined {
  const has = (word: string) => new RegExp(`<!--\\s*meem:${word}\\s*-->`, "i").test(notes);
  return has("breaking") ? "breaking" : has("compatible") ? "compatible" : undefined;
}

/** Whether a release fixes the safety of programs: its notes say it with `<!-- meem:safety -->`. */
export function fixesSafety(release: Published): boolean {
  return KNOWN_SAFETY.includes(release.version.raw) || /<!--\s*meem:safety\s*-->/i.test(release.notes);
}

/** Whether `next` may break programs written for the release before it. */
export function breaks(before: Version, next: Published): boolean {
  if (KNOWN_BREAKING.includes(next.version.raw)) {
    return true;
  }
  const mark = marked(next.notes);
  if (mark) {
    return mark === "breaking";
  }
  const { major, minor } = next.version;
  return major !== before.major || (major === 0 && minor !== before.minor);
}

export interface Plan<T extends Published> {
  /** The newest release that breaks nothing, when it is newer than the current one. */
  safe?: T;
  /** The latest release, when something on the way to it breaks programs. */
  breaking?: T;
  /** The release that breaks them, the newest one when there are several: asked about once. */
  because?: string;
  /** Where to read what to change; undefined when no release on the way has a migration guide. */
  guide?: string;
  /** The newest release on the way, up to the latest, that fixes the safety of programs. */
  safety?: Version;
}

/** What to do with the releases after `current`, up to `latest`. */
export function plan<T extends Published>(current: Version, latest: T, others: T[]): Plan<T> {
  const next = [latest, ...others.filter((r) => compareVersions(r.version, latest.version) < 0)]
    .filter((r) => compareVersions(r.version, current) > 0)
    .sort((a, b) => compareVersions(a.version, b.version));
  const breaking: { version: Version; guide?: string }[] = [];
  let safe: T | undefined;
  let before = current;
  for (const release of next) {
    if (breaks(before, release)) {
      const name = guideName(before, release.version);
      breaking.push({ version: release.version, guide: release.notes.includes(name) ? name : undefined });
    }
    if (!breaking.length) {
      safe = release;
    }
    before = release.version;
  }
  if (!breaking.length) {
    return { safe };
  }
  const guides = "docs/handbook/migration";
  // A release that asks for no changes has no guide, and its notes name none.
  const written = breaking.flatMap((b) => b.guide ?? []);
  const guide =
    written.length > 1
      ? `${HANDBOOK}/tree/v${latest.version.raw}/${guides}`
      : written.length
        ? `${HANDBOOK}/blob/v${latest.version.raw}/${guides}/${written[0]}`
        : undefined;
  const safety = next.filter(fixesSafety).pop()?.version;
  return { safe, breaking: latest, because: breaking[breaking.length - 1].version.raw, guide, safety };
}

/** As the compiler's handbook names them: 0.22-to-0.23.md, and 0.22-to-0.22.1.md inside one line. */
function guideName(before: Version, to: Version): string {
  if (before.major !== to.major) {
    return `${before.major}.${before.minor}-to-${to.major}.${to.minor}.md`;
  }
  return before.minor === to.minor
    ? `${to.major}.${to.minor}-to-${to.raw}.md`
    : `${to.major}.${to.minor - 1}-to-${to.major}.${to.minor}.md`;
}
