import * as vscode from "vscode";
import * as path from "path";

const GUIDES = "https://github.com/Malk-Aldawsari/meem-compiler/blob/HEAD/docs/handbook/migration";
export const SHOWN = "meem.migrationGuidesShown";

/** Shows where to read what changed, once for each release that changed the language. The file is never touched. */
export class MigrationNotice {
  constructor(readonly state: vscode.Memento) {}

  /** `minor`: 22 for a file written before 0.22. */
  async show(file: string, minor: number): Promise<void> {
    const shown = this.state.get<number[]>(SHOWN, []);
    if (shown.includes(minor)) {
      return;
    }
    void this.state.update(SHOWN, [...shown, minor]);
    const open = "Open the migration guide";
    const chosen = await vscode.window.showInformationMessage(
      `${path.basename(file)} looks written for a Meem before 0.${minor}. The guide shows what changed and what to write now.`,
      open
    );
    if (chosen === open) {
      await vscode.env.openExternal(vscode.Uri.parse(`${GUIDES}/0.${minor - 1}-to-0.${minor}.md`));
    }
  }
}
