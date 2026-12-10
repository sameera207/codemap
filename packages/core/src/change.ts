// Changes: designs that span components. A change's slices are the goals and planned components tagged
// with its ID; its lines are the lines planned for those goals and the lines to or from its new components.
import type { Change, CodeMap, Component, Goal, Line } from "./types.js";

/** One piece of a change: a new (planned) component, or a goal on an existing component. */
export interface Slice {
  /** How briefs and `/codemap:build` name it: the component ID, or `<component>#<goal>`. */
  ref: string;
  kind: "component" | "goal";
  component: Component;
  /** For a goal slice. */
  goal?: Goal;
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
 * A change's slices, in an order to build them: a slice comes after the slices whose components its lines
 * point at, so what's used is built before what uses it. New components come before goals when nothing
 * else decides.
 */
export function changeSlices(map: Pick<CodeMap, "components" | "lines">, id: string): Slice[] {
  const slices: Slice[] = [];
  for (const b of map.components) {
    if (b.status === "planned" && b.change === id) slices.push({ ref: b.id, kind: "component", component: b });
  }
  for (const b of map.components) {
    for (const g of b.goals ?? []) if (g.change === id) slices.push({ ref: `${b.id}#${g.id}`, kind: "goal", component: b, goal: g });
  }
  const lines = changeLines(map, id);
  // What each slice's component uses through the change's lines (a goal slice: only its own goal's lines).
  const uses = (s: Slice) =>
    new Set(lines.filter((l) => l.from === s.component.id && (s.kind === "component" || l.goal === s.goal!.id)).map((l) => l.to));
  const ordered: Slice[] = [];
  const placed = new Set<Slice>();
  const visiting = new Set<Slice>();
  const visit = (s: Slice) => {
    if (placed.has(s) || visiting.has(s)) return; // a cycle keeps the original order
    visiting.add(s);
    const targets = uses(s);
    for (const t of slices) if (t !== s && targets.has(t.component.id)) visit(t);
    visiting.delete(s);
    placed.add(s);
    ordered.push(s);
  };
  for (const s of slices) visit(s);
  return ordered;
}
