import dagre from "@dagrejs/dagre";
import { MarkerType, type Edge, type Node } from "@xyflow/react";
import type { Analysis, ChangeNote, Component, Codebase, Goal, ObservedLine, Line, Layout, Position } from "@codemap/core";
import type { EditorState } from "../shared/state";
import { pushApart } from "./pushApart";
import type { ContainerNodeData, FrameNodeData } from "./systemGraph";
import { containerById, ghostFor, ghostKind, isInside, nodeLabel, viewContainer, viewKey, viewRoots, type View } from "./views";

/** Positions saved for one view, over any from an older flat layout file (same rule as core's `viewPositions`). */
function viewPositions(layout: Layout, view: string): Record<string, Position> {
  return { ...layout.legacy, ...layout.views[view] };
}

/** Chip text for a line to another repo's port that isn't as recorded (spec §4.1). */
export const CROSS_CHIP: Record<string, string> = {
  updated: "updated",
  broken: "broken",
  moved: "moved",
  removed: "removed",
  missing: "missing",
  waiting: "waiting",
  arrived: "built",
  unrecorded: "not recorded",
  "not-checked": "not checked",
};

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
  /** How many components are nested directly inside it (the `▸ n` badge); 0 for none. */
  nested: number;
  /** Its nested components are shown inside it (peek). */
  peeked: boolean;
  /** Set where the box can be resized: the smallest it may be (what its content, or what's nested in it, needs). */
  minSize?: { w: number; h: number };
}

/** The band an L3 view draws round its components: the container (or component) whose inside this is. */
export interface BandNodeData extends Record<string, unknown> {
  label: string;
  /** `virtual container in`, `codebase`, `component in` …: what the boundary is, before the badge. */
  what: string;
  /** The codebase or container named after `what`. */
  where?: string;
  virtual: boolean;
  ungrouped: boolean;
  /** Codebase colour for a deployed container's solid band. */
  color?: string;
}

/** A neighbour outside the view: a container or L2 node (or sibling component) with lines into or out of it. */
export interface GhostNodeData extends Record<string, unknown> {
  /** The container or component ID it stands for. */
  target: string;
  label: string;
  /** `container`, `database`, `component` …, shown as `container ↗`. */
  kind: string;
  side: "left" | "right";
}

export type CanvasNode =
  | Node<ComponentNodeData, "component">
  | Node<BandNodeData, "band">
  | Node<GhostNodeData, "ghost">
  | Node<ContainerNodeData, "container">
  | Node<FrameNodeData, "frame">;

export const BAND_ID = "band";
export const ghostId = (target: string) => `ghost:${target}`;
export const isGhostId = (id: string) => id.startsWith("ghost:");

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
  /** An L2 line: the roll-up of L3 lines between two containers (`lines`). */
  rollup?: boolean;
  lines?: string[];
  /** Open goals planned on this line beside the one it draws: shown as a chip (`+1 goal`). */
  goals?: { goal: string; note?: string }[];
  /** The open goal on `from` that removes this line (it works today): shown as a chip (`− goal`). */
  removal?: string;
  /** Dimmed while something else is in focus (set by the canvas, for the chip). */
  dimmed?: boolean;
  /** For a line to another repo's port: how it compares with what this repo recorded (spec §4.1), when not ok. */
  cross?: { status: string; text: string; bad: boolean };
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

/** The component a nested component is nested in (not a container), or undefined at the component level (same rule as core's `nestingParent`, D26). */
export function nestingParent(components: Pick<Component, "id" | "container">[], id: string): string | undefined {
  let best: Pick<Component, "id" | "container"> | undefined;
  for (const c of components) if (id.startsWith(c.id + "/") && (!best || c.id.length > best.id.length)) best = c;
  return best && !best.container ? best.id : undefined;
}

/** The line to draw instead when an end is nested and the other end is outside its parent (same rule as core's `parentLine`, D26). */
export function parentLine(components: Pick<Component, "id" | "container">[], from: string, to: string): { from: string; to: string } | undefined {
  const up = (end: string, other: string) => {
    let id = end;
    for (let p = nestingParent(components, id); p && !isWithin(p, other); p = nestingParent(components, id)) id = p;
    return id;
  };
  const line = { from: up(from, to), to: up(to, from) };
  return line.from === from && line.to === to ? undefined : line;
}

/**
 * A line is planned while either end is a planned component, or while the goal it's planned for is open on
 * the component it starts from (same rule as core's `isPlannedLine`).
 */
export const isPlanned = (components: Component[], l: { from: string; to: string; goal?: string }) =>
  components.some((b) => (b.id === l.from || b.id === l.to) && b.status === "planned") ||
  (!!l.goal && !!components.find((b) => b.id === l.from)?.goals?.some((g) => g.id === l.goal));

/**
 * The map as it works today, for the canvas's Now view: no planned components (nor what's nested in them), no
 * lines that are planned (for an open goal, or to a planned component). A line that works today stays, with
 * the goals planned on it dropped, since their lines go. Goals stay on their components: the inspector lists them.
 */
export function nowAnalysis(a: Analysis): Analysis {
  const all = a.map.components;
  const planned = all.filter((b) => b.status === "planned").map((b) => b.id);
  const gone = (id: string) => planned.some((p) => isWithin(p, id));
  const components = all.filter((b) => !gone(b.id));
  // A goal's line whose code already makes the call works today, though the goal isn't marked built: drawn plain,
  // once per pair and port.
  const lines: Line[] = [];
  const seen = new Set<string>();
  // Lines that work today first, so one keeps its own note over a goal's line beside it.
  for (const l of [...a.map.lines].sort((x, y) => Number(isPlanned(all, x)) - Number(isPlanned(all, y)))) {
    if (gone(l.from) || gone(l.to)) continue;
    // A line a goal removes still works today: drawn plain.
    const today = !isPlanned(all, l) ? { ...l, remove: undefined } : a.observed.some((o) => covers(l, o)) ? { ...l, goal: undefined } : undefined;
    if (!today || seen.has(lineKey(today))) continue;
    seen.add(lineKey(today));
    lines.push(today);
  }
  // Roll-ups keep the lines behind them that still stand; one that was planned only because of a goal line now
  // shows how the lines left work.
  const kept = new Set(lines.map((l) => `line:${l.from}->${l.to}:${l.via ?? ""}`));
  const containerLines = a.containerLines.flatMap((c) => {
    const behind = c.lines.filter((id) => !id.startsWith("line:") || kept.has(id));
    if (!behind.length) return [];
    const status = c.status === "planned" ? (c.refs ? "present" : "declared") : c.status;
    return [{ ...c, lines: behind, status }];
  });
  const containers = a.containers.filter((c) => !gone(c.id));
  const containerOf = Object.fromEntries(Object.entries(a.containerOf).filter(([id, c]) => !gone(id) && !gone(c)));
  return { ...a, map: { ...a.map, components, lines }, containers, containerLines, containerOf };
}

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

/**
 * The lines between two components, split the way the canvas shows them: the line that works today (or, with none,
 * the first one planned) and the lines planned for open goals beside it.
 */
export function pairLines(components: Component[], lines: Line[], from: string, to: string): { today?: Line; goals: Line[] } {
  const pair = lines.filter((l) => l.from === from && l.to === to);
  const open = (l: Line) => !!l.goal && isPlanned(components, l);
  const today = pair.find((l) => !open(l));
  return { today, goals: pair.filter(open) };
}

/**
 * The lines planned for goal `goal` of `from` that a line working today already covers (same ends and port), as
 * core's `goalMerges`: once the goal is built each merges into that line, and its note can be folded in.
 */
export function goalMerges(lines: Line[], from: string, goal: string): { to: string; via?: string; note?: string; existingNote?: string }[] {
  return lines
    .filter((l) => l.from === from && l.goal === goal)
    .flatMap((l) => {
      const twin = lines.find((o) => o.from === from && o.to === l.to && (o.via ?? "") === (l.via ?? "") && !o.goal);
      return twin ? [{ to: l.to, via: l.via, note: l.note, existingNote: twin.note }] : [];
    });
}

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
function autoLayout(components: Component[], links: { from: string; to: string }[], sizes: Record<string, { w: number; h: number }> = {}) {
  const children = new Map<string | undefined, Component[]>();
  for (const b of components) children.set(b.parent, [...(children.get(b.parent) ?? []), b]);
  const pos = new Map<string, { x: number; y: number; w: number; h: number }>();
  const mins = new Map<string, { w: number; h: number }>();

  const level = (parent: string | undefined): { w: number; h: number } => {
    const kids = children.get(parent) ?? [];
    const g = new dagre.graphlib.Graph();
    g.setGraph({ rankdir: "LR", nodesep: 40, ranksep: 90, marginx: 0, marginy: 0 });
    g.setDefaultEdgeLabel(() => ({}));
    for (const kid of kids) {
      const inner = children.has(kid.id) ? level(kid.id) : undefined;
      const min = inner ? { w: Math.max(LEAF_W, inner.w + PAD * 2), h: inner.h + PAD + GROUP_HEADER } : { w: LEAF_W, h: leafHeight(kid) };
      mins.set(kid.id, min);
      // A box resized by hand keeps that size, but never less than what it holds.
      const saved = sizes[kid.id];
      const size = saved ? { w: Math.max(min.w, saved.w), h: Math.max(min.h, saved.h) } : min;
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
  return Object.assign(pos, { mins });
}

/** Room round a view's boxes inside its band, and the band's header row. */
const BAND_PAD = 32;
const BAND_HEADER = 32;
const GHOST_W = 200;
const GHOST_H = 72;
const GHOST_GAP = 80;
const GHOST_STACK = 24;

/**
 * Where the band and the ghosts go, round the view's top-level boxes: the band frames them; callers stack on its
 * left, callees on its right. Recomputed when a box is dragged.
 */
export function frameLayout(rects: { x: number; y: number; w: number; h: number }[], ghosts: { id: string; side: "left" | "right" }[]) {
  const box = rects.length
    ? {
        x: Math.min(...rects.map((r) => r.x)),
        y: Math.min(...rects.map((r) => r.y)),
        r: Math.max(...rects.map((r) => r.x + r.w)),
        b: Math.max(...rects.map((r) => r.y + r.h)),
      }
    : { x: 0, y: 0, r: LEAF_W, b: 76 };
  const band = { x: box.x - BAND_PAD, y: box.y - BAND_PAD - BAND_HEADER, w: box.r - box.x + BAND_PAD * 2, h: box.b - box.y + BAND_PAD * 2 + BAND_HEADER };
  const at = new Map<string, { x: number; y: number }>();
  for (const side of ["left", "right"] as const) {
    const column = ghosts.filter((g) => g.side === side);
    const height = column.length * GHOST_H + Math.max(0, column.length - 1) * GHOST_STACK;
    const top = band.y + band.h / 2 - height / 2;
    column.forEach((g, i) => at.set(g.id, { x: side === "left" ? band.x - GHOST_GAP - GHOST_W : band.x + band.w + GHOST_GAP, y: top + i * (GHOST_H + GHOST_STACK) }));
  }
  return { band, ghosts: at };
}

/**
 * The canvas for one view. At L3: the view's top-level boxes inside a band naming its container, nested components
 * collapsed behind a `▸ n` badge unless peeked, and the neighbours it has lines with drawn outside the band as
 * ghosts (callers left, callees right). Every line is drawn between the boxes that stand for its two ends.
 */
export function buildGraph(
  state: EditorState,
  opts: GraphOptions = { showLibraryUse: false },
  view?: View,
  peeked: ReadonlySet<string> = new Set(),
): { nodes: CanvasNode[]; edges: Edge<LineEdgeData>[] } {
  const a = state.analysis as Analysis;
  const all = a.map.components;
  const focus = view?.level === 3 ? view.focus : undefined;
  const roots = new Set(focus ? viewRoots(a, focus) : all.filter((b) => !b.parent).map((b) => b.id));
  // A box is drawn when it's a root, or sits inside a drawn, peeked box (every component, when there's no view).
  const drawn = new Set<string>();
  for (const b of [...all].sort((x, y) => x.id.split("/").length - y.id.split("/").length)) {
    if (roots.has(b.id) || (b.parent && drawn.has(b.parent) && (!focus || peeked.has(b.parent)))) drawn.add(b.id);
  }
  // A view's roots are drawn as if top-level, so they lose their parent on this canvas.
  const components = all.filter((b) => drawn.has(b.id)).map((b) => (roots.has(b.id) && b.parent ? { ...b, parent: undefined } : b));
  const byId = new Map(components.map((b) => [b.id, b]));
  const parents = new Set(components.map((b) => b.parent).filter(Boolean));
  const nestedCount = (id: string) => all.filter((b) => b.parent === id).length;

  // The box that stands for a component on this canvas: its nearest drawn ancestor, or the ghost for it outside.
  const boxFor = (id: string): string | undefined => {
    if (!focus || isInside(a, focus, id)) {
      for (let x: string | undefined = id; x; x = all.find((b) => b.id === x)?.parent) if (drawn.has(x)) return x;
      return undefined;
    }
    const g = ghostFor(a, focus, id);
    return g ? ghostId(g) : undefined;
  };
  const ends = (l: { from: string; to: string }) => {
    const source = boxFor(l.from);
    const target = boxFor(l.to);
    // A line inside one box, or between two neighbours, isn't drawn here.
    if (!source || !target || source === target || (isGhostId(source) && isGhostId(target))) return undefined;
    return { source, target };
  };

  const lines = a.map.lines.filter((l) => ends(l));
  const observed = a.observed.filter((o) => ends(o));
  const links = [...lines, ...observed].map((l) => ({ from: boxFor(l.from)!, to: boxFor(l.to)! })).filter((l) => !isGhostId(l.from) && !isGhostId(l.to));
  const pos = autoLayout(components, links, state.layout.sizes);
  // The view's top-level boxes start where they sit with everything folded, so peeking keeps the map recognisable.
  const tops = components.filter((b) => !b.parent);
  const folded = focus && tops.length < components.length ? autoLayout(tops, links, state.layout.sizes) : new Map(pos);
  // Saved positions (the view's top-level boxes) win over auto-layout.
  for (const [id, p] of Object.entries(viewPositions(state.layout, view ? viewKey(view) : "system"))) {
    const cur = folded.get(id);
    if (cur && !byId.get(id)?.parent) folded.set(id, { ...cur, ...p });
  }
  // Then boxes that grew (peeked ones) push the others clear, so none is drawn over another.
  const placed = pushApart(
    tops.map(({ id }) => {
      const f = folded.get(id)!;
      const { w, h } = pos.get(id)!;
      return { id, x: f.x, y: f.y, w0: f.w, h0: f.h, w, h };
    }),
  );
  for (const [id, p] of placed) pos.set(id, { ...pos.get(id)!, ...p });

  const usedBy = (id: string) => [...new Set(a.observed.filter((o) => isWithin(id, o.to) && isLibraryUse(a.map.lines, o)).map((o) => o.from))].sort();
  const count = (id: string, severity: string) => a.findings.filter((f) => f.component === id && f.severity === severity).length;
  const changed = (id: string) => {
    const mine = (state.changes ?? []).filter((c) => c.component && isWithin(id, c.component));
    return mine.length ? { changed: { count: mine.length, at: Math.max(...mine.map((c) => c.at)) } } : {};
  };
  // Parents must come before their children for React Flow sub-flows.
  const depth = (b: Component) => b.id.split("/").length;
  const nodes: CanvasNode[] = [...components]
    .sort((x, y) => depth(x) - depth(y))
    .map((component): CanvasNode => {
      const p = pos.get(component.id)!;
      const group = parents.has(component.id);
      const offset = component.parent ? { x: PAD, y: GROUP_HEADER } : { x: 0, y: 0 };
      return {
        id: component.id,
        type: "component",
        position: { x: p.x + offset.x, y: p.y + offset.y },
        parentId: component.parent,
        // Not clamped to the parent: pushing past its edge, by dragging or resizing, grows it instead.
        expandParent: component.parent ? true : undefined,
        style: { width: p.w, height: p.h },
        data: {
          component,
          files: a.filesByComponent[component.id]?.length ?? 0,
          errors: count(component.id, "error"),
          warnings: count(component.id, "warning"),
          group,
          nested: nestedCount(component.id),
          peeked: group,
          minSize: pos.mins.get(component.id),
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

  const edges = lineEdges(a, opts, lines, observed, ends, byId);

  if (!focus) return { nodes, edges };

  // Ghosts: callers (lines into the view) on the left, callees on the right. A neighbour lines go both ways with
  // sits on the side carrying more references; a tie counts it as a callee.
  const ghostIds = [...new Set(edges.flatMap((e) => [e.source, e.target]).filter(isGhostId))].sort();
  const weight = (es: Edge<LineEdgeData>[]) => es.reduce((n, e) => n + Math.max(1, e.data!.count), 0);
  const ghosts = ghostIds.map((id) => ({
    id,
    side: weight(edges.filter((e) => e.source === id)) > weight(edges.filter((e) => e.target === id)) ? ("left" as const) : ("right" as const),
  }));
  const rootRects = [...roots].filter((id) => pos.has(id)).map((id) => pos.get(id)!);
  const frame = frameLayout(rootRects, ghosts);
  const band: CanvasNode = {
    id: BAND_ID,
    type: "band",
    position: { x: frame.band.x, y: frame.band.y },
    style: { width: frame.band.w, height: frame.band.h },
    zIndex: -1,
    selectable: false,
    draggable: false,
    focusable: false,
    data: bandData(a, focus),
  };
  const ghostNodes = ghosts.map(({ id, side }): CanvasNode => {
    const target = id.slice("ghost:".length);
    return {
      id,
      type: "ghost",
      position: frame.ghosts.get(id)!,
      style: { width: GHOST_W, height: GHOST_H },
      draggable: false,
      data: { target, label: nodeLabel(a, target), kind: ghostKind(a, target), side },
    };
  });
  return { nodes: [band, ...nodes, ...ghostNodes], edges };
}

/**
 * The canvas edges for a set of declared and observed lines: each drawn between the boxes `ends` gives for its two
 * ends (a line `ends` drops isn't drawn). A line keeps its port handle when drawn on the component with the port.
 */
export function lineEdges(
  a: Analysis,
  opts: GraphOptions,
  lines: Line[],
  observed: ObservedLine[],
  ends: (l: { from: string; to: string }) => { source: string; target: string } | undefined,
  byId: ReadonlyMap<string, Component>,
): Edge<LineEdgeData>[] {
  const all = a.map.components;
  const edges: Edge<LineEdgeData>[] = [];
  // Thickness hints at weight without drowning the map: 1.5px to 3px.
  const width = (n: number) => 1.5 + Math.min(1.5, Math.log2(1 + n) / 2);
  const route = { type: "smoothstep", pathOptions: { borderRadius: 14, offset: 16 } } as const;
  // Lines with the same ends and port are one edge: the line that works today (or the first one planned), with the
  // lines planned for open goals beside it as a chip.
  const groups = new Map<string, Line[]>();
  for (const l of lines) groups.set(lineKey(l), [...(groups.get(lineKey(l)) ?? []), l]);
  const open = (l: Line) => !!l.goal && isPlanned(all, l);
  // A line keeps its port handle only when it's drawn on the component that has the port.
  const handle = (box: string, id: string, via: string | undefined, side: "source" | "target") =>
    box === id && byId.has(id) ? handles(byId.get(id)!, via, side) : side === "source" ? "out" : "in";

  for (const group of groups.values()) {
    const l = group.find((x) => !open(x)) ?? group[0];
    const goals = group.filter((x) => x !== l && open(x)).map((x) => ({ goal: x.goal!, ...(x.note ? { note: x.note } : {}) }));
    const { source, target } = ends(l)!;
    const behind = a.observed.filter((o) => covers(l, o));
    const n = behind.reduce((s, o) => s + o.count, 0);
    const cr = a.crossRepo?.find((c) => c.from === l.from && c.to === l.to && (c.via ?? "") === (l.via ?? ""));
    const crossChip = cr && cr.status !== "ok" ? { status: cr.status, text: CROSS_CHIP[cr.status] ?? cr.status, bad: cr.status === "broken" || cr.status === "removed" || cr.status === "missing" } : undefined;
    const status: LineStatus = n ? "present" : crossChip?.bad ? "violation" : isPlanned(all, l) ? "planned" : isCross(all, a.map.codebases, l) ? "cross" : "declared";
    const name = l.via ?? (l.note ? short(l.note) : undefined);
    const typeOnly = isTypeOnly(behind);
    const label = name;
    const focusLabel = name ? (n ? `${name} · ${n}` : name) : n ? String(n) : undefined;
    edges.push({
      ...route,
      type: "line",
      id: `line:${l.from}->${l.to}:${l.via ?? ""}`,
      source,
      target,
      sourceHandle: handle(source, l.from, l.via, "source"),
      targetHandle: handle(target, l.to, l.via, "target"),
      label,
      className: `line line-${status}${typeOnly ? " line-types" : ""}${l.remove ? " line-removing" : ""}`,
      style: { strokeWidth: status === "present" && !typeOnly ? width(n) : 1.5 },
      markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14 },
      data: { from: l.from, to: l.to, via: l.via, note: l.note, status, count: n, observed: behind, typeOnly, label, focusLabel, ...(goals.length ? { goals } : {}), ...(l.remove ? { removal: l.remove } : {}), ...(crossChip ? { cross: crossChip } : {}) },
    });
  }

  for (const o of observed) {
    if (a.map.lines.some((l) => covers(l, o))) continue;
    const status: LineStatus = o.declared ? "uses" : "violation";
    if (status === "uses" && !opts.showLibraryUse) continue;
    const { source, target } = ends(o)!;
    const typeOnly = isTypeOnly([o]);
    const label = status === "violation" ? `${o.count} undeclared` : undefined;
    edges.push({
      ...route,
      id: `observed:${o.from}->${o.to}`,
      source,
      target,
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

  return edges;
}

/** The codebase's display name, for band headers. */
function codebaseName(a: Analysis, codebase: string): string {
  return codebase === "." ? a.map.systemLabel : (a.map.codebases.find((c) => c.id === codebase)?.name ?? codebase);
}

/** What the band says: `Billing  virtual container in [monolith]`, `Shop  codebase`, `Invoicing  component in [Billing]`. */
export function bandData(a: Analysis, focus: string): BandNodeData {
  const container = containerById(a, focus);
  if (container) {
    const color = container.virtual ? undefined : codebaseColor(a.map.codebases, container.codebase);
    if (container.ungrouped) return { label: "Ungrouped", what: "not in a container, in", where: codebaseName(a, container.codebase), virtual: true, ungrouped: true };
    if (container.virtual) return { label: container.label, what: "virtual container in", where: codebaseName(a, container.codebase), virtual: true, ungrouped: false };
    return { label: container.label, what: container.codebase === "." || a.map.codebases.find((c) => c.id === container.codebase)?.home ? "this repo" : "codebase", virtual: false, ungrouped: false, ...(color ? { color } : {}) };
  }
  const c = a.map.components.find((b) => b.id === focus);
  const vc = viewContainer(a, focus);
  return { label: c?.label ?? focus, what: "component in", where: vc ? nodeLabel(a, vc) : undefined, virtual: !!(vc && containerById(a, vc)?.virtual), ungrouped: false };
}
