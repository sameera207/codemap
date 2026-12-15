// Changes: designs that span components. A change's goals are the open goals and planned components tagged
// with its ID; its lines are the lines planned for those goals and the lines to or from its new components.
// Codemap records the architecture a change needs. It doesn't decide how the work is sliced or in what order
// it's built: that's the planner's job. It only reports what each goal needs from the others.
import { createHash } from "node:crypto";
import type { Change, ChangeNote, ChangeNoteKind, CodeMap, Component, Goal, Line } from "./types.js";

/** One part of a change's architecture: a new (planned) component, or a goal on an existing component. */
export interface ChangeGoal {
  /** How briefs and `/codemap:build` name it: the component ID, or `<component>#<goal>`. */
  ref: string;
  kind: "component" | "goal";
  component: Component;
  /** For a goal on an existing component. */
  goal?: Goal;
  /**
   * The change's other goals this one uses through the change's lines (refs). A fact for the planner,
   * not an order: what it needs has to exist before it works end to end.
   */
  needs: string[];
}

export function findChange(map: Pick<CodeMap, "changes">, id: string): Change | undefined {
  return map.changes.find((c) => c.id === id);
}

/** The lines that are part of a change: planned for one of its goals, or to or from one of its new components. */
export function changeLines(map: Pick<CodeMap, "components" | "lines">, id: string): Line[] {
  const byId = new Map(map.components.map((b) => [b.id, b]));
  const isNew = (cid: string) => {
    const b = byId.get(cid);
    return !!b && b.status === "planned" && b.change === id;
  };
  return map.lines.filter((l) => {
    if (isNew(l.from) || isNew(l.to)) return true;
    return !!l.goal && byId.get(l.from)?.goals?.some((g) => g.id === l.goal && g.change === id);
  });
}

/**
 * A change's goals, in map order (new components first, then goals on existing components), each with the
 * other goals it needs. Codemap doesn't order or group them for building: the planner does.
 */
export function changeGoals(map: Pick<CodeMap, "components" | "lines">, id: string): ChangeGoal[] {
  const goals: ChangeGoal[] = [];
  for (const b of map.components) {
    if (b.status === "planned" && b.change === id) goals.push({ ref: b.id, kind: "component", component: b, needs: [] });
  }
  for (const b of map.components) {
    for (const g of b.goals ?? []) if (g.change === id) goals.push({ ref: `${b.id}#${g.id}`, kind: "goal", component: b, goal: g, needs: [] });
  }
  const lines = changeLines(map, id);
  // What each goal's component uses through the change's lines (a goal on an existing component: only its own lines).
  for (const s of goals) {
    const targets = new Set(lines.filter((l) => l.from === s.component.id && (s.kind === "component" || l.goal === s.goal!.id)).map((l) => l.to));
    s.needs = goals.filter((t) => t !== s && targets.has(t.component.id)).map((t) => t.ref);
  }
  return goals;
}

const NOTE_HEADS: Record<ChangeNoteKind, string> = { question: "Questions", context: "Context", review: "Review" };

/** A change's notes as markdown list lines, grouped by kind: open ones first in each group. */
export function notesMarkdown(notes: ChangeNote[]): string[] {
  const out: string[] = [];
  for (const kind of ["question", "context", "review"] as ChangeNoteKind[]) {
    const group = notes.filter((n) => n.kind === kind).sort((a, b) => Number(!!a.resolved) - Number(!!b.resolved));
    if (!group.length) continue;
    out.push(`**${NOTE_HEADS[kind]}**`, "");
    for (const n of group) {
      const about = n.about?.length ? ` (${n.about.map((a) => `\`${a}\``).join(", ")})` : "";
      out.push(`- [${n.resolved ? "x" : " "}] ${n.text.replace(/\n+/g, " ")}${about}`);
      if (n.answer) out.push(`  - Answer: ${n.answer.replace(/\n+/g, " ")}`);
    }
    out.push("");
  }
  return out.slice(0, -1);
}

/** A change's design at one moment: what `codemap open --wait` compares to say what the engineer did. */
export interface DesignSnapshot {
  goals: { ref: string; kind: "component" | "goal"; text: string }[];
  lines: { key: string; text: string }[];
  notes: ChangeNote[];
}

export function designSnapshot(map: Pick<CodeMap, "components" | "lines" | "changes">, id: string): DesignSnapshot {
  const label = (cid: string) => map.components.find((b) => b.id === cid)?.label ?? cid;
  return {
    goals: changeGoals(map, id).map((g) => ({
      ref: g.ref,
      kind: g.kind,
      text: g.kind === "goal" ? g.goal!.text : (g.component.goal ?? g.component.description ?? ""),
    })),
    lines: changeLines(map, id).map((l) => ({
      key: `${l.from}>${l.to}>${l.via ?? ""}`,
      text: `${label(l.from)} → ${label(l.to)}${l.via ? ` via ${l.via}` : ""}${l.note ? `: ${l.note}` : ""}`,
    })),
    notes: findChange(map, id)?.notes ?? [],
  };
}

const oneLine = (t: string) => t.replace(/\s*\n\s*/g, " ");

/**
 * What changed in a change's design between two snapshots, as text for Claude: goals and connections added
 * or removed, questions answered, review notes dealt with, and what's still open.
 */
/** How a design round ended: Done clicked, the editor closed, or the engineer said to continue in chat. */
export type DesignEnd = "done" | "closed" | "continued";

const ENDED: Record<DesignEnd, string> = {
  done: "the engineer clicked Done",
  closed: "the engineer closed the editor",
  continued: "the engineer asked to continue (the wait had stopped)",
};

export function designSummary(id: string, before: DesignSnapshot, after: DesignSnapshot, ended: DesignEnd): string {
  const out = [`Design of change ${id}: ${ENDED[ended]}.`];
  const had = new Set(before.goals.map((g) => g.ref));
  const has = new Set(after.goals.map((g) => g.ref));
  const added = after.goals.filter((g) => !had.has(g.ref));
  const removed = before.goals.filter((g) => !has.has(g.ref));
  const edited = after.goals.filter((g) => had.has(g.ref) && before.goals.find((b) => b.ref === g.ref)!.text !== g.text);
  out.push("", `Goals: ${after.goals.length}${added.length || removed.length || edited.length ? "" : " (no change)"}`);
  for (const g of added) out.push(`  + ${g.ref} (${g.kind === "goal" ? "goal" : "new component"})${g.text ? `: ${oneLine(g.text)}` : ""}`);
  for (const g of edited) out.push(`  ~ ${g.ref}: ${oneLine(g.text)}`);
  for (const g of removed) out.push(`  - ${g.ref}`);
  const hadLines = new Set(before.lines.map((l) => l.key));
  const hasLines = new Set(after.lines.map((l) => l.key));
  const newLines = after.lines.filter((l) => !hadLines.has(l.key));
  const goneLines = before.lines.filter((l) => !hasLines.has(l.key));
  out.push(`Connections: ${after.lines.length}${newLines.length || goneLines.length ? "" : " (no change)"}`);
  for (const l of newLines) out.push(`  + ${oneLine(l.text)}`);
  for (const l of goneLines) out.push(`  - ${oneLine(l.text)}`);
  const was = new Map(before.notes.map((n) => [n.id, n]));
  const questions = after.notes.filter((n) => n.kind === "question");
  const answered = questions.filter((n) => n.answer && n.answer !== was.get(n.id)?.answer);
  const open = questions.filter((n) => !n.resolved);
  if (answered.length) {
    out.push("Answered:");
    for (const n of answered) out.push(`  ${oneLine(n.text)} → ${oneLine(n.answer!)}`);
  }
  if (open.length) {
    out.push("Still open:");
    for (const n of open) out.push(`  ? ${oneLine(n.text)}`);
  }
  const review = after.notes.filter((n) => n.kind === "review");
  if (review.length) {
    const dealt = review.filter((n) => n.resolved && !was.get(n.id)?.resolved).length;
    out.push(`Review notes: ${review.filter((n) => !n.resolved).length} open, ${dealt} ticked off this round`);
  }
  if (!added.length && !removed.length && !edited.length && !newLines.length && !goneLines.length && !answered.length) {
    out.push("", "Nothing in the design changed. Ask whether they're finished before reviewing.");
  }
  out.push("", `Review it: codemap brief --change ${id}`);
  return out.join("\n");
}

/**
 * A short fingerprint of a change's architecture: its goals (what, where) and its connections. A plan that
 * embeds the change's Architecture section records it, so a later check can tell the plan is out of date.
 * Notes, the design text and layout don't count: they don't change what gets built where.
 */
export function changeDigest(map: Pick<CodeMap, "components" | "lines">, id: string): string {
  const goals = changeGoals(map, id).map((s) => [s.ref, s.kind === "goal" ? s.goal!.text : (s.component.goal ?? ""), [...s.component.covers].sort()]);
  const lines = changeLines(map, id)
    .map((l) => [l.from, l.to, l.via ?? "", l.note ?? ""])
    .sort((a, b) => a.join("\0").localeCompare(b.join("\0")));
  return createHash("sha256").update(JSON.stringify({ goals, lines })).digest("hex").slice(0, 12);
}
