// Changes: designs that span components. A change's goals are the open goals and planned components tagged
// with its ID; its lines are the lines planned for those goals and the lines to or from its new components.
// Codemap records the architecture a change needs. It doesn't decide how the work is sliced or in what order
// it's built: that's the planner's job. It only reports what each goal needs from the others.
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
