import type { FileChange } from "../shared/state.js";

/** How many changed files the Live changes list keeps (newest first). */
export const MAX_CHANGES = 200;

/** What the repo looked like after one check run: its files and who owns each. */
export interface Snapshot {
  /** Every repo file (git tracked + untracked, ignored ones left out). */
  files: Set<string>;
  /** File → the deepest component that owns it. */
  owner: Map<string, string>;
  unmapped: Set<string>;
  mapRoot: string;
}

/** File → the deepest component listing it, from an analysis' `filesByComponent`. */
export function ownerIndex(filesByComponent: Record<string, string[]>): Map<string, string> {
  const owner = new Map<string, string>();
  const depth = (id: string) => id.split("/").length;
  for (const [id, files] of Object.entries(filesByComponent)) {
    for (const f of files) {
      const cur = owner.get(f);
      if (!cur || depth(id) > depth(cur)) owner.set(f, id);
    }
  }
  return owner;
}

/**
 * Fold the paths the watcher saw since the last run into the Live changes list: one entry per file, newest
 * first. A file missing now but known before was deleted; one not known before is new (and stays new while
 * it's edited again); anything else was edited. Paths that are neither in the repo now nor before (ignored
 * files, editors' temp files) and Codemap's own state files are left out.
 */
export function recordChanges(list: FileChange[], touched: Map<string, number>, before: Snapshot, after: Snapshot, max = MAX_CHANGES): FileChange[] {
  const previous = new Map(list.map((c) => [c.file, c]));
  const fresh: FileChange[] = [];
  for (const [file, at] of touched) {
    if (file.startsWith(".codemap/")) continue;
    const exists = after.files.has(file);
    const known = before.files.has(file);
    if (!exists && !known) continue;
    const kind: FileChange["kind"] = !exists ? "deleted" : !known || previous.get(file)?.kind === "new" ? "new" : "edited";
    const component = after.owner.get(file) ?? (exists ? undefined : before.owner.get(file));
    const place: FileChange["place"] = component
      ? undefined
      : after.unmapped.has(file) || (!exists && before.unmapped.has(file))
        ? "unmapped"
        : file.startsWith(after.mapRoot + "/")
          ? "map"
          : undefined;
    fresh.push({ file, kind, at, ...(component ? { component } : {}), ...(place ? { place } : {}) });
  }
  fresh.sort((a, b) => b.at - a.at || a.file.localeCompare(b.file));
  const seen = new Set(fresh.map((c) => c.file));
  return [...fresh, ...list.filter((c) => !seen.has(c.file))].slice(0, max);
}
