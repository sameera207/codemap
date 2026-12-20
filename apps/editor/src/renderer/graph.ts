import dagre from "@dagrejs/dagre";
import { MarkerType, type Edge, type Node } from "@xyflow/react";
import type { Analysis, ChangeNote, Component, Codebase, Goal, ObservedLine, Line, Layout, Position } from "@codemap/core";
import type { EditorState } from "../shared/state";
import { viewComponents, viewKey, type View } from "./views";

/** Positions saved for one view, over any from an older flat layout file (same rule as core's `viewPositions`). */
function viewPositions(layout: Layout, view: string): Record<string, Position> {
  return { ...layout.legacy, ...layout.views[view] };
}

export type LineStatus = "present" | "declared" | "planned" | "cross" | "violation" | "uses";

const CODEBASE_COLORS = ["#2f7d8c", "#b5651d", "#8a4fa3", "#3f7a3a", "#b0446a", "#4a62b5"];

/** A stable colour per codebase (by its position in system.md). */
export function codebaseColor(codebases: Codebase[], id: string | undefined): string | undefined {
  const i = id ? codebases.findIndex((c) => c.id === id) : -1;
  return i < 0 ? undefined : CODEBASE_COLORS[i % CODEBASE_COLORS.length];
}

/** True when the component's code lives in another repo (same rule as core's `isExternalComponent`). */
export const isExternal = (codebases: Codebase[], component: Pick<Component, "codebase">) =>
  !!component.codebase && !codebases.find((c) => c.id === component.codebase)?.home;

/** Same rule as core's `isCrossCodebaseLine`: different codebases, at least one in another repo. */
export function isCross(components: Component[], codebases: Codebase[], l: { from: string; to: string }): boolean {
  const a = components.find((b) => b.id === l.from);
  const b = components.find((x) => x.id === l.to);
  if (!a || !b || (a.codebase ?? "") === (b.codebase ?? "")) return false;
  return isExternal(codebases, a) || isExternal(codebases, b);
}

export interface ComponentNodeData extends Record<string, unknown> {
  component: Component;
  /** Set for a top-level component in another codebase: its name and colour, for the badge. */
  codebase?: { name: string; color: string };
  /** The component's code is in another repo (top-level or nested), so it has no file count here. */
  external: boolean;
  files: number;
  errors: number;
  warnings: number;
  group: boolean;
  /** For a library: the components whose code uses it without a declared line. */
  usedBy?: string[];
  /** Files in the Live changes list that it (or a component inside it) owns, and when the latest changed. */
  changed?: { count: number; at: number };
}

export interface LineEdgeData extends Record<string, unknown> {
  from: string;
  to: string;
  via?: string;
  note?: string;
  status: LineStatus;
  count: number;
  observed: ObservedLine[];
  /** Every reference behind the line is a type-only import: no runtime dependency. */
  typeOnly: boolean;
  /** The resting label, and the one shown while the line is in focus (adds the reference count). */
  label?: string;
  focusLabel?: string;
}

export type Side = "top" | "right" | "bottom" | "left";
export const SIDES: Side[] = ["top", "right", "bottom", "left"];
const OPPOSITE: Record<Side, Side> = { top: "bottom", right: "left", bottom: "top", left: "right" };

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The sides a line should leave and enter by: along the axis with the wider gap between the two boxes,
 * so a line to a component below goes out the bottom instead of looping round from the right.
 */
export function nearestSides(a: Rect, b: Rect): { source: Side; target: Side } {
  const dx = b.x + b.w / 2 - (a.x + a.w / 2);
  const dy = b.y + b.h / 2 - (a.y + a.h / 2);
  const gapX = Math.abs(dx) - (a.w + b.w) / 2;
  const gapY = Math.abs(dy) - (a.h + b.h) / 2;
  const source: Side = gapY > gapX ? (dy > 0 ? "bottom" : "top") : dx >= 0 ? "right" : "left";
  return { source, target: OPPOSITE[source] };
}

/** Absolute boxes for every node (children are positioned relative to their parent). */
export function absoluteRects(nodes: Node[]): Map<string, Rect> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out = new Map<string, Rect>();
  const size = (n: Node, k: "width" | "height") => n.measured?.[k] ?? (n.style?.[k] as number | undefined) ?? 0;
  const at = (n: Node): Rect => {
    const hit = out.get(n.id);
    if (hit) return hit;
    const parent = n.parentId ? byId.get(n.parentId) : undefined;
    const base = parent ? at(parent) : { x: 0, y: 0 };
    const r = { x: base.x + n.position.x, y: base.y + n.position.y, w: size(n, "width"), h: size(n, "height") };
    out.set(n.id, r);
    return r;
  };
  nodes.forEach(at);
  return out;
}

export interface GraphOptions {
  /** Draw lines for plain library use (allowed without a declared line). Off by default: they aren't architecture. */
  showLibraryUse: boolean;
}

/** True when every reference is a type-only import. */
export const isTypeOnly = (observed: ObservedLine[]) =>
  observed.length > 0 && observed.every((o) => o.refs.length > 0 && o.refs.every((r) => r.kind === "type-import"));

/** Library use: an observed dependency into a library that no declared line covers. */
const isLibraryUse = (lines: Line[], o: ObservedLine) => o.declared && !lines.some((l) => covers(l, o));

const LEAF_W = 220;
const PORT_ROW = 20;
const PAD = 24;
const GROUP_HEADER = 36;

export const isWithin = (ancestor: string, id: string) => id === ancestor || id.startsWith(ancestor + "/");

/**
 * A line is planned while either end is a planned component, or while the goal it's planned for is open on
 * the component it starts from (same rule as core's `isPlannedLine`).
 */
export const isPlanned = (components: Component[], l: { from: string; to: string; goal?: string }) =>
  components.some((b) => (b.id === l.from || b.id === l.to) && b.status === "planned") ||
  (!!l.goal && !!components.find((b) => b.id === l.from)?.goals?.some((g) => g.id === l.goal));

export interface ChangeScopeGoal {
  ref: string;
  component: Component;
  goal?: Goal;
  /** The change's other goals this one uses (refs): a fact for the planner, not a build order. */
  needs: string[];
}

/**
 * What a change touches (same rules as core's `changeGoals` / `changeLines`): its goals' components, the
 * components its lines reach, and those lines (keyed `from>to>via`). Goals keep map order: slicing and
 * ordering the work is the planner's job. Components that open notes are about light up too, so the
 * engineer sees what the work touches before anything is drawn.
 */
export function changeScope(components: Component[], lines: Line[], id: string, notes: ChangeNote[] = []): { components: Set<string>; lines: Set<string>; goals: ChangeScopeGoal[] } {
  const byId = new Map(components.map((b) => [b.id, b]));
  const isNew = (cid: string) => byId.get(cid)?.status === "planned" && byId.get(cid)?.change === id;
  const goals: ChangeScopeGoal[] = [
    ...components.filter((b) => b.status === "planned" && b.change === id).map((b) => ({ ref: b.id, component: b, needs: [] })),
    ...components.flatMap((b) => (b.goals ?? []).filter((g) => g.change === id).map((g) => ({ ref: `${b.id}#${g.id}`, component: b, goal: g, needs: [] }))),
  ];
  const own = lines.filter((l) => isNew(l.from) || isNew(l.to) || (!!l.goal && !!byId.get(l.from)?.goals?.some((g) => g.id === l.goal && g.change === id)));
  for (const s of goals) {
    const targets = new Set(own.filter((l) => l.from === s.component.id && (!s.goal || l.goal === s.goal.id)).map((l) => l.to));
    s.needs = goals.filter((t) => t !== s && targets.has(t.component.id)).map((t) => t.ref);
  }
  return {
    components: new Set([
      ...goals.map((s) => s.component.id),
      ...own.flatMap((l) => [l.from, l.to]),
      ...notes.filter((n) => !n.resolved).flatMap((n) => n.about ?? []).filter((a) => byId.has(a)),
    ]),
    lines: new Set(own.map(lineKey)),
    goals,
  };
}

export const lineKey = (l: { from: string; to: string; via?: string }) => `${l.from}>${l.to}>${l.via ?? ""}`;

/** Either end has open goals: a new connection between built components can be planned for one of them. */
export const hasOpenGoals = (components: Component[], l: { from: string; to: string }) =>
  components.some((b) => (b.id === l.from || b.id === l.to) && !!b.goals?.length);

const NOTE_LABEL = 36;
const short = (t: string) => (t.length > NOTE_LABEL ? `${t.slice(0, NOTE_LABEL - 1)}…` : t);

/** A declared line covers an observed dependency when it starts at/above `from` and ends at/above `to`. */
export const covers = (l: Line, o: ObservedLine) => isWithin(l.from, o.from) && isWithin(l.to, o.to);

const PORT_TOP = 52;
/** Room for a two-line description under the ports. */
const DESC_H = 40;

/** Where a leaf component's description starts: below the kind row and any port rows. */
export function descriptionTop(component: Component): number {
  const inbound = component.ports.filter((p) => p.direction === "inbound").length;
  const outbound = component.ports.length - inbound;
  return PORT_TOP + PORT_ROW * Math.max(inbound, outbound);
}

export function leafHeight(component: Component): number {
  return Math.max(76, descriptionTop(component) + (component.description ? DESC_H : 0));
}

function handles(component: Component, via: string | undefined, side: "source" | "target"): string {
  if (!via) return side === "source" ? "out" : "in";
  const dir = side === "source" ? "outbound" : "inbound";
  return component.ports.some((p) => p.name === via && p.direction === dir) ? `port:${via}` : side === "source" ? "out" : "in";
}

/** Compound auto-layout: lay out each component's children, then the level above, using the children's sizes. */
function autoLayout(components: Component[], links: { from: string; to: string }[]) {
  const children = new Map<string | undefined, Component[]>();
  for (const b of components) children.set(b.parent, [...(children.get(b.parent) ?? []), b]);
  const pos = new Map<string, { x: number; y: number; w: number; h: number }>();

  const level = (parent: string | undefined): { w: number; h: number } => {
    const kids = children.get(parent) ?? [];
    const g = new dagre.graphlib.Graph();
    g.setGraph({ rankdir: "LR", nodesep: 40, ranksep: 90, marginx: 0, marginy: 0 });
    g.setDefaultEdgeLabel(() => ({}));
    for (const kid of kids) {
      const inner = children.has(kid.id) ? level(kid.id) : undefined;
      const size = inner ? { w: Math.max(LEAF_W, inner.w + PAD * 2), h: inner.h + PAD + GROUP_HEADER } : { w: LEAF_W, h: leafHeight(kid) };
      g.setNode(kid.id, { width: size.w, height: size.h });
    }
    const at = (id: string) => kids.find((k) => isWithin(k.id, id))?.id;
    for (const l of links) {
      const a = at(l.from);
      const b = at(l.to);
      if (a && b && a !== b) g.setEdge(a, b);
    }
    dagre.layout(g);
    let w = 0;
    let h = 0;
    for (const kid of kids) {
      const n = g.node(kid.id);
      const x = n.x - n.width / 2;
      const y = n.y - n.height / 2;
      pos.set(kid.id, { x, y, w: n.width, h: n.height });
      w = Math.max(w, x + n.width);
      h = Math.max(h, y + n.height);
    }
    return { w, h };
  };
  level(undefined);
  return pos;
}

/**
 * The canvas for one view. At L3 that's the components inside the focus (its roots drawn at the top, their nested
 * components inside them); lines with an end outside the view are left out.
 */
export function buildGraph(state: EditorState, opts: GraphOptions = { showLibraryUse: false }, view?: View): { nodes: Node<ComponentNodeData>[]; edges: Edge<LineEdgeData>[] } {
  const a = state.analysis as Analysis;
  const all = a.map.components;
  // A view's roots are drawn as if top-level, so they lose their parent on this canvas.
  const scoped = view?.level === 3 ? viewComponents(a, view.focus) : view ? [] : all;
  const inView = new Set(scoped.map((b) => b.id));
  const components = scoped.map((b) => (b.parent && !inView.has(b.parent) ? { ...b, parent: undefined } : b));
  const lines = a.map.lines.filter((l) => inView.has(l.from) && inView.has(l.to));
  const observed = a.observed.filter((o) => inView.has(o.from) && inView.has(o.to));
  const byId = new Map(components.map((b) => [b.id, b]));
  const parents = new Set(components.map((b) => b.parent).filter(Boolean));

  const pos = autoLayout(components, [...lines, ...observed]);
  // Saved positions (the view's top-level boxes) win over auto-layout.
  for (const [id, p] of Object.entries(viewPositions(state.layout, view ? viewKey(view) : "system"))) {
    const cur = pos.get(id);
    if (cur && !byId.get(id)?.parent) pos.set(id, { ...cur, ...p });
  }

  const usedBy = (id: string) => [...new Set(a.observed.filter((o) => isWithin(id, o.to) && isLibraryUse(a.map.lines, o)).map((o) => o.from))].sort();
  const count = (id: string, severity: string) => a.findings.filter((f) => f.component === id && f.severity === severity).length;
  const changed = (id: string) => {
    const mine = (state.changes ?? []).filter((c) => c.component && isWithin(id, c.component));
    return mine.length ? { changed: { count: mine.length, at: Math.max(...mine.map((c) => c.at)) } } : {};
  };
  // Parents must come before their children for React Flow sub-flows.
  const depth = (b: Component) => b.id.split("/").length;
  const nodes: Node<ComponentNodeData>[] = [...components]
    .sort((x, y) => depth(x) - depth(y))
    .map((component) => {
      const p = pos.get(component.id)!;
      const group = parents.has(component.id);
      const offset = component.parent ? { x: PAD, y: GROUP_HEADER } : { x: 0, y: 0 };
      return {
        id: component.id,
        type: "component",
        position: { x: p.x + offset.x, y: p.y + offset.y },
        parentId: component.parent,
        extent: component.parent ? "parent" : undefined,
        style: group ? { width: p.w, height: p.h } : { width: LEAF_W, height: leafHeight(component) },
        data: {
          component,
          files: a.filesByComponent[component.id]?.length ?? 0,
          errors: count(component.id, "error"),
          warnings: count(component.id, "warning"),
          group,
          external: isExternal(a.map.codebases, component),
          ...(component.kind === "library" ? { usedBy: usedBy(component.id) } : {}),
          ...changed(component.id),
          // Badge top-level components only; nested ones sit inside the badged component.
          ...(component.codebase && !component.parent && isExternal(a.map.codebases, component)
            ? { codebase: { name: a.map.codebases.find((c) => c.id === component.codebase)?.name ?? component.codebase, color: codebaseColor(a.map.codebases, component.codebase)! } }
            : {}),
        },
      };
    });

  const edges: Edge<LineEdgeData>[] = [];
  // Thickness hints at weight without drowning the map: 1.5px to 3px.
  const width = (n: number) => 1.5 + Math.min(1.5, Math.log2(1 + n) / 2);
  const route = { type: "smoothstep", pathOptions: { borderRadius: 14, offset: 16 } } as const;

  for (const l of lines) {
    if (!byId.has(l.to)) continue;
    const behind = observed.filter((o) => covers(l, o));
    const n = behind.reduce((s, o) => s + o.count, 0);
    const status: LineStatus = n ? "present" : isPlanned(components, l) ? "planned" : isCross(components, a.map.codebases, l) ? "cross" : "declared";
    const name = l.via ?? (l.note ? short(l.note) : undefined);
    const typeOnly = isTypeOnly(behind);
    const label = name;
    const focusLabel = name ? (n ? `${name} · ${n}` : name) : n ? String(n) : undefined;
    edges.push({
      ...route,
      id: `line:${l.from}->${l.to}:${l.via ?? ""}`,
      source: l.from,
      target: l.to,
      sourceHandle: handles(byId.get(l.from)!, l.via, "source"),
      targetHandle: handles(byId.get(l.to)!, l.via, "target"),
      label,
      className: `line line-${status}${typeOnly ? " line-types" : ""}`,
      style: { strokeWidth: status === "present" && !typeOnly ? width(n) : 1.5 },
      markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14 },
      data: { from: l.from, to: l.to, via: l.via, note: l.note, status, count: n, observed: behind, typeOnly, label, focusLabel },
    });
  }

  for (const o of observed) {
    if (a.map.lines.some((l) => covers(l, o))) continue;
    const status: LineStatus = o.declared ? "uses" : "violation";
    if (status === "uses" && !opts.showLibraryUse) continue;
    const typeOnly = isTypeOnly([o]);
    const label = status === "violation" ? `${o.count} undeclared` : undefined;
    edges.push({
      ...route,
      id: `observed:${o.from}->${o.to}`,
      source: o.from,
      target: o.to,
      sourceHandle: "out",
      targetHandle: "in",
      label,
      className: `line line-${status}${typeOnly ? " line-types" : ""}`,
      style: { strokeWidth: status === "violation" ? width(o.count) : 1 },
      markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14 },
      animated: status === "violation",
      data: { from: o.from, to: o.to, status, count: o.count, observed: [o], typeOnly, label, focusLabel: label ?? String(o.count) },
    });
  }
  return { nodes, edges };
}
