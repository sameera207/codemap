import type { CodeMap, Component, Finding } from "./types.js";
import { isAncestor } from "./ownership.js";

/**
 * Nesting (D26): a component may have nested components, and those may not have their own. Containers
 * aren't a level here: in `commerce/payments/refunds`, with `commerce` a container, `refunds` is the one
 * nested level. A nested component links to anything outside its parent through the parent.
 */
export const MAX_NESTING = 1;

type Components = CodeMap["components"];

/** The component `id` sits directly inside (its longest existing prefix), or undefined at the top. */
export function parentOf(components: Components, id: string): Component | undefined {
  let best: Component | undefined;
  for (const c of components) if (isAncestor(c.id, id) && (!best || c.id.length > best.id.length)) best = c;
  return best;
}

/** How many component levels `id` sits below the component level: 0 at it (top level or right inside a container), 1 nested. */
export function nestingDepth(components: Components, id: string): number {
  return components.filter((c) => isAncestor(c.id, id) && !c.container).length;
}

/** The component a nested component is nested in; undefined for one at the component level. */
export function nestingParent(components: Components, id: string): Component | undefined {
  const p = parentOf(components, id);
  return p && !p.container ? p : undefined;
}

/** Why a component can't go at `id`, if it would sit deeper than one nested level. */
export function tooDeep(components: Components, id: string): string | undefined {
  if (nestingDepth(components, id) <= MAX_NESTING) return undefined;
  const parent = nestingParent(components, id)!;
  const outer = nestingParent(components, parent.id)!;
  return `${id} is nested in ${parent.id}, which is itself nested in ${outer.id}; nesting stops one level below a component (D26): fold it into ${parent.id}, or nest it in ${outer.id} directly`;
}

/**
 * The line to draw instead of `from → to` when an end is a nested component and the other end is outside its
 * parent: each such end moves up to its parent. Undefined when the line is fine as it is.
 */
export function parentLine(components: Components, from: string, to: string): { from: string; to: string } | undefined {
  const up = (end: string, other: string) => {
    let id = end;
    for (let p = nestingParent(components, id); p && p.id !== other && !isAncestor(p.id, other); p = nestingParent(components, id)) id = p.id;
    return id;
  };
  const line = { from: up(from, to), to: up(to, from) };
  return line.from === from && line.to === to ? undefined : line;
}

/** `nesting` findings: a component nested too deep (error), a line from a nested component past its parent (warning). */
export function nestingFindings(map: Pick<CodeMap, "components" | "lines">): Finding[] {
  const findings: Finding[] = [];
  const byId = new Map(map.components.map((c) => [c.id, c]));
  for (const c of map.components) {
    const why = tooDeep(map.components, c.id);
    if (why) findings.push({ check: "nesting", severity: "error", file: c.file, component: c.id, message: why });
  }
  for (const l of map.lines) {
    const up = parentLine(map.components, l.from, l.to);
    if (!up) continue;
    findings.push({
      check: "nesting",
      severity: "warning",
      file: byId.get(l.from)?.file,
      component: l.from,
      target: l.to,
      message: `the line ${l.from} → ${l.to} links a nested component past its parent; draw ${up.from} → ${up.to} instead (a line covers what's nested in its ends)`,
    });
  }
  return findings;
}
