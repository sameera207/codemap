// The editor the updater keeps up to date. Someone may be running another copy (one dragged to Applications,
// say), which the updater never touches: restarting that copy would come back on the old version every time.
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";

/** The installed editor's executable, when it isn't the one running (`execPath`); a link to it counts as it. */
export function otherInstalledEditor(home: string, execPath: string): string | undefined {
  const installed = join(home, "editor", "Codemap.app", "Contents", "MacOS", "Codemap");
  if (!existsSync(installed)) return undefined;
  const real = (p: string) => (existsSync(p) ? realpathSync(p) : p);
  return real(installed) === real(execPath) ? undefined : installed;
}
