// Mark a planned component or an open goal built: the step that closes the loop, for any workflow.
// Before this was a command, `/codemap:build` edited the frontmatter itself, so another workflow (a story
// implementer, a spec tool) couldn't close a goal without knowing Codemap's file format.
import { analyze } from "./analyze.js";
import { findComponent, loadBriefInput } from "./brief.js";
import { changeGoals } from "./change.js";
import { editGoal, finishChange, updateComponent } from "./edit.js";
import { changedFiles } from "./files.js";
import type { Finding } from "./types.js";

export interface MarkBuiltOptions {
  /** Mark it built even if its files have check errors (it still has to own files, for a planned component). */
  force?: boolean;
  /** Keep the change file even when this was its last goal. */
  keepChange?: boolean;
}

export interface MarkBuiltResult {
  /** `<component>` or `<component>#<goal>`. */
  ref: string;
  kind: "component" | "goal";
  /** The change it was part of, if any. */
  change?: string;
  /** Whether the change had no goals left and its file was removed. */
  changeDone: boolean;
  /** Map files written. */
  files: string[];
  /** Map files removed: the change file, when this was its last goal. */
  removed: string[];
}

export class NotBuiltError extends Error {
  constructor(
    message: string,
    readonly findings: Finding[] = [],
  ) {
    super(message);
  }
}

/**
 * `<component>`: a planned component that now owns files → remove `status: planned` and `change:` (the goal text
 * stays, as a record). `<component>#<goal>`: remove the goal; the lines planned for it stay as ordinary lines.
 * Refuses while the component's files have check errors (unless `force`). If it was its change's last goal, the
 * change is done and its file removed (unless `keepChange`).
 */
export async function markBuilt(root: string, ref: string, opts: MarkBuiltOptions = {}): Promise<MarkBuiltResult> {
  const input = loadBriefInput(root);
  const hash = ref.lastIndexOf("#");
  const name = hash < 0 ? ref : ref.slice(0, hash);
  const goalId = hash < 0 ? undefined : ref.slice(hash + 1);
  const component = findComponent(input.map, name);
  if (!component) throw new NotBuiltError(`no component ${name}. Components: ${input.map.components.map((b) => b.id).join(", ")}`);
  const id = component.id;
  const files = input.filesByComponent[id] ?? [];
  let change: string | undefined;

  if (goalId) {
    const goal = component.goals?.find((g) => g.id === goalId);
    if (!goal) {
      const open = component.goals?.map((g) => g.id) ?? [];
      throw new NotBuiltError(`${id} has no goal ${goalId}${open.length ? `. Open goals: ${open.join(", ")}` : " (it has no open goals)"}`);
    }
    change = goal.change;
  } else {
    if (component.status !== "planned") {
      const open = component.goals?.map((g) => `${id}#${g.id}`) ?? [];
      throw new NotBuiltError(`${id} is already built${open.length ? `; to close one of its goals, name it: ${open.join(", ")}` : ""}`);
    }
    if (!files.length) {
      throw new NotBuiltError(`${id} owns no files yet (covers: ${component.covers.length ? component.covers.join(", ") : "none"}): build it first`);
    }
    change = component.change;
  }

  if (!opts.force && files.length) {
    // The work's own files when it isn't committed yet, so errors from before it (an old area) don't hold a goal open.
    const changed = new Set(changedFiles(root));
    const working = files.filter((f) => changed.has(f));
    const scope = working.length ? working : files;
    const inScope = new Set(scope);
    const a = await analyze(root, { files: scope });
    const errors = a.findings.filter((f) => f.severity === "error" && (f.file ? inScope.has(f.file) : f.component === id));
    if (errors.length) {
      throw new NotBuiltError(
        `${ref} isn't marked built: ${errors.length} check error${errors.length === 1 ? "" : "s"} in ${working.length ? "the files this work changed" : "its files"}. ` +
          "Fix them; if they were there before this work, pass --force.",
        errors,
      );
    }
  }

  const written = goalId ? editGoal(root, id, { remove: goalId, lines: "keep" }).files : updateComponent(root, id, { status: null, ...(component.change ? { change: null } : {}) });
  const removed: string[] = [];
  let changeDone = false;
  if (change && !opts.keepChange) {
    const { map } = loadBriefInput(root);
    if (map.changes.some((c) => c.id === change) && !changeGoals(map, change).length) {
      removed.push(...finishChange(root, change));
      changeDone = true;
    }
  }
  return { ref: goalId ? `${id}#${goalId}` : id, kind: goalId ? "goal" : "component", ...(change ? { change } : {}), changeDone, files: [...new Set(written)].filter((f) => !removed.includes(f)), removed };
}
