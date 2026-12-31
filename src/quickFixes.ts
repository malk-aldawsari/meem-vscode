import * as vscode from "vscode";
import type { Fix, Replacement } from "./language/fixes";

/** The fixes, and the texts they were made for. */
interface Offer {
  fixes: Fix[];
  text: string;
  /** Of other files that a fix changes, by path. */
  others: Map<string, string>;
}

const offers = new WeakMap<vscode.Diagnostic, Offer>();

/** What the light bulb offers on an error. Nothing is changed until the user picks it. */
export function offer(diagnostic: vscode.Diagnostic, fixes: Fix[], text: string, others = new Map<string, string>()): void {
  if (fixes.length) {
    offers.set(diagnostic, { fixes, text, others });
  }
}

/** Where a place in the text that was checked is now, or undefined when its line may have changed since. */
export function moved(before: string, now: string, r: Replacement): Replacement | undefined {
  const [old, current] = [before.split("\n"), now.split("\n")];
  const row = before.slice(0, r.start).split("\n").length - 1;
  let to = row;
  if (old.length !== current.length) {
    // Lines came or went: only what is wholly above or below them is known.
    const least = Math.min(old.length, current.length);
    let above = 0;
    while (above < least && old[above] === current[above]) {
      above++;
    }
    let below = 0;
    while (below < least - above && old[old.length - 1 - below] === current[current.length - 1 - below]) {
      below++;
    }
    if (row >= old.length - below) {
      to = row + current.length - old.length;
    } else if (row >= above) {
      return undefined;
    }
  }
  if (old[row] !== current[to]) {
    return undefined;
  }
  const offset = (lines: string[], n: number) => lines.slice(0, n).reduce((sum, l) => sum + l.length + 1, 0);
  const by = offset(current, to) - offset(old, row);
  return { start: r.start + by, end: r.end + by, text: r.text };
}

async function opened(file: string): Promise<vscode.TextDocument | undefined> {
  try {
    return await vscode.workspace.openTextDocument(file);
  } catch {
    return undefined; // it is gone
  }
}

export const quickFixes: vscode.CodeActionProvider = {
  async provideCodeActions(doc, _range, context) {
    const out: vscode.CodeAction[] = [];
    for (const d of context.diagnostics) {
      const found = offers.get(d);
      for (const fix of found?.fixes ?? []) {
        const edits: { doc: vscode.TextDocument; to: Replacement }[] = [];
        for (const e of fix.edits) {
          const other = e.file !== undefined && e.file !== doc.fileName;
          const text = other ? found!.others.get(e.file!) : found!.text;
          const target = other ? await opened(e.file!) : doc;
          const to = target && text !== undefined ? moved(text, target.getText(), e) : undefined;
          if (to) {
            edits.push({ doc: target!, to });
          }
        }
        if (edits.length < fix.edits.length) {
          continue; // changed since the check: the next save says what to do
        }
        const action = new vscode.CodeAction(fix.title, vscode.CodeActionKind.QuickFix);
        action.diagnostics = [d];
        action.edit = new vscode.WorkspaceEdit();
        for (const { doc: d, to } of edits) {
          action.edit.replace(d.uri, new vscode.Range(d.positionAt(to.start), d.positionAt(to.end)), to.text);
        }
        out.push(action);
      }
    }
    return out;
  },
};
