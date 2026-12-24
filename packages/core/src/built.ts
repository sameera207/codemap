// Mark a planned component or an open goal built: the step that closes the loop, for any workflow.
// Before this was a command, `/codemap:build` edited the frontmatter itself, so another workflow (a story
// implementer, a spec tool) couldn't close a goal without knowing Codemap's file format.
import { analyze, edgeAt } from "./analyze.js";
import { findComponent, loadBriefInput } from "./brief.js";
import { changeGoals } from "./change.js";
import { editGoal, finishChange, updateComponent } from "./edit.js";
import { changedFiles } from "./files.js";
import { goalMerges } from "./connect.js";
import { isAncestor } from "./ownership.js";
import type { Analysis } from "./analyze.js";
import type { Component, Finding } from "./types.js";

export interface MarkBuiltOptions {
  /** Mark it built even if its files have check errors (it still has to own files, for a planned component). */
  force?: boolean;
  /** Keep the change file even when this was its last goal. */
  keepChange?: boolean;
  /**
   * A goal whose planned line meets a line that works today (same ends and port) merges into it: `fold` adds the
   * goal line's note to that line's note, `keep` leaves it. Required when such a line has a note: the engineer decides.
   */
  notes?: "fold" | "keep";
}

/** The planned line merged into a line that works today, and its note when it wasn't folded in. */
export interface MergedLine {
  to: string;
  via?: string;
  note?: string;
  folded: boolean;
}

/** Marking a goal built would merge lines with notes, and no `notes` choice was given: ask the engineer. */
export class NotesChoiceError extends Error {
  constructor(
    message: string,
    readonly merges: { to: string; via?: string; note?: string; existingNote?: string }[],
  ) {
    super(message);
  }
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
  /** A goal's planned lines that merged into lines that already worked. */
  merged: MergedLine[];
  /** The lines the goal removed (`remove: <goal>`), now that the code no longer uses them. */
  removedLines: { to: string; via?: string }[];
}

/** A reference the code still makes along a line its goal removes: `file:line → file`. */
export interface RemainingRef {
  to: string;
  via?: string;
  from: string;
  /** Absent when the adapter's tool doesn't report lines. */
  line?: number;
  target: string;
}


export class NotBuiltError extends Error {
  constructor(
    message: string,
    readonly findings: Finding[] = [],
    /** For a goal that removes lines: where the code still uses them. */
    readonly refs: RemainingRef[] = [],
  ) {
    super(message);
  }
}

/** `a` is `b` or nested inside it. */
const within = (a: string, b: string) => a === b || isAncestor(b, a);

/**
 * Where the code still uses the lines goal `goal` of `component` removes (`remove: <goal>`), from an analysis. Where
 * another line that stays joins the same two components, the references can't be told apart, so none are counted.
 */
export function removalRefs(component: Pick<Component, "id" | "lines">, goal: string, analysis: Pick<Analysis, "observed">): RemainingRef[] {
  return component.lines
    .filter((l) => l.remove === goal && !component.lines.some((o) => o !== l && o.to === l.to && !o.remove && !o.goal))
    .flatMap((l) =>
      analysis.observed
        .filter((o) => within(o.from, component.id) && within(o.to, l.to))
        .flatMap((o) => o.refs.map((r) => ({ to: l.to, ...(l.via ? { via: l.via } : {}), from: r.from, line: r.line, target: r.to }))),
    );
}

/** Why `ref` can't be marked built while `refs` remain: the components still used, and where. */
export function stillUsedMessage(ref: string, refs: RemainingRef[]): string {
  const shown = refs.slice(0, 20).map((r) => `${edgeAt(r)} → ${r.target}`);
  return (
    `${ref} isn't marked built: the code still uses ${[...new Set(refs.map((r) => r.to))].join(", ")}, which the goal removes (${refs.length} reference${refs.length === 1 ? "" : "s"}):\n  ` +
    shown.join("\n  ") +
    (refs.length > shown.length ? `\n  … and ${refs.length - shown.length} more` : "")
  );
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

  // Lines the goal removes go only once the code stops using them.
  const removing = goalId ? component.lines.filter((l) => l.remove === goalId) : [];
  if (removing.length && !opts.force) {
    const refs = removalRefs(component, goalId!, await analyze(root));
    if (refs.length) throw new NotBuiltError(stillUsedMessage(ref, refs) + "\nRemove them; to delete the line anyway (checks will then flag them), pass --force.", [], refs);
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

  const merges = goalId ? goalMerges(input.map, id, goalId) : [];
  if (merges.some((m) => m.note) && !opts.notes) {
    const list = merges.filter((m) => m.note).map((m) => `${id} → ${m.to}${m.via ? ` via ${m.via}` : ""}: "${m.note}"${m.existingNote ? ` (its note today: "${m.existingNote}")` : ""}`);
    throw new NotesChoiceError(
      `${ref}'s planned line${list.length === 1 ? "" : "s"} merge${list.length === 1 ? "s" : ""} into ${list.length === 1 ? "a line that already works" : "lines that already work"}. ` +
        `Ask the engineer whether to fold the goal's note into the line's note, then run again with --fold-notes or --keep-notes:\n  ${list.join("\n  ")}`,
      merges,
    );
  }
  const written = goalId ? editGoal(root, id, { remove: goalId, lines: "keep", notes: opts.notes ?? "keep" }).files : updateComponent(root, id, { status: null, ...(component.change ? { change: null } : {}) });
  const removed: string[] = [];
  let changeDone = false;
  if (change && !opts.keepChange) {
    const { map } = loadBriefInput(root);
    if (map.changes.some((c) => c.id === change) && !changeGoals(map, change).length) {
      removed.push(...finishChange(root, change));
      changeDone = true;
    }
  }
  return { ref: goalId ? `${id}#${goalId}` : id, kind: goalId ? "goal" : "component", ...(change ? { change } : {}), changeDone, files: [...new Set(written)].filter((f) => !removed.includes(f)), removed, merged: merges.map((m) => ({ to: m.to, ...(m.via ? { via: m.via } : {}), ...(m.note ? { note: m.note } : {}), folded: opts.notes === "fold" && !!m.note })), removedLines: removing.map((l) => ({ to: l.to, ...(l.via ? { via: l.via } : {}) })) };
}
