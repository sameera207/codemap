import dagre from "@dagrejs/dagre";
import { MarkerType, type Edge, type Node } from "@xyflow/react";
import type { Analysis, Box, Codebase, ObservedLine, Line } from "@codemap/core";
import type { EditorState } from "../shared/state";

export type LineStatus = "present" | "declared" | "planned" | "cross" | "violation" | "uses";

const CODEBASE_COLORS = ["#2f7d8c", "#b5651d", "#8a4fa3", "#3f7a3a", "#b0446a", "#4a62b5"];

/** A stable colour per codebase (by its position in system.md). */
export function codebaseColor(codebases: Codebase[], id: string | undefined): string | undefined {
  const i = id ? codebases.findIndex((c) => c.id === id) : -1;
  return i < 0 ? undefined : CODEBASE_COLORS[i % CODEBASE_COLORS.length];
}

/** True when the box's code lives in another repo (same rule as core's `isExternalBox`). */
export const isExternal = (codebases: Codebase[], box: Pick<Box, "codebase">) =>
  !!box.codebase && !codebases.find((c) => c.id === box.codebase)?.home;

/** Same rule as core's `isCrossCodebaseLine`: different codebases, at least one in another repo. */
export function isCross(boxes: Box[], codebases: Codebase[], l: { from: string; to: string }): boolean {
  const a = boxes.find((b) => b.id === l.from);
  const b = boxes.find((x) => x.id === l.to);
  if (!a || !b || (a.codebase ?? "") === (b.codebase ?? "")) return false;
  return isExternal(codebases, a) || isExternal(codebases, b);
}

export interface BoxNodeData extends Record<string, unknown> {
  box: Box;
  /** Set for a top-level box in another codebase: its name and colour, for the badge. */
  codebase?: { name: string; color: string };
  /** The box's code is in another repo (top-level or nested), so it has no file count here. */
  external: boolean;
  files: number;
  errors: number;
  warnings: number;
  group: boolean;
}

export interface LineEdgeData extends Record<string, unknown> {
  from: string;
  to: string;
  via?: string;
  note?: string;
  status: LineStatus;
  count: number;
  observed: ObservedLine[];
}

const LEAF_W = 220;
const PORT_ROW = 20;
const PAD = 24;
const GROUP_HEADER = 36;

export const isWithin = (ancestor: string, id: string) => id === ancestor || id.startsWith(ancestor + "/");

/** A line is planned while either end is a planned box (same rule as core's `isPlannedLine`). */
export const isPlanned = (boxes: Box[], l: { from: string; to: string }) =>
  boxes.some((b) => (b.id === l.from || b.id === l.to) && b.status === "planned");

const NOTE_LABEL = 36;
const short = (t: string) => (t.length > NOTE_LABEL ? `${t.slice(0, NOTE_LABEL - 1)}…` : t);

/** A declared line covers an observed dependency when it starts at/above `from` and ends at/above `to`. */
export const covers = (l: Line, o: ObservedLine) => isWithin(l.from, o.from) && isWithin(l.to, o.to);

const PORT_TOP = 52;
/** Room for a two-line description under the ports. */
const DESC_H = 40;

/** Where a leaf box's description starts: below the kind row and any port rows. */
export function descriptionTop(box: Box): number {
  const inbound = box.ports.filter((p) => p.direction === "inbound").length;
  const outbound = box.ports.length - inbound;
  return PORT_TOP + PORT_ROW * Math.max(inbound, outbound);
}

export function leafHeight(box: Box): number {
  return Math.max(76, descriptionTop(box) + (box.description ? DESC_H : 0));
}

function handles(box: Box, via: string | undefined, side: "source" | "target"): string {
  if (!via) return side === "source" ? "out" : "in";
  const dir = side === "source" ? "outbound" : "inbound";
  return box.ports.some((p) => p.name === via && p.direction === dir) ? `port:${via}` : side === "source" ? "out" : "in";
}

/** Compound auto-layout: lay out each box's children, then the level above, using the children's sizes. */
function autoLayout(boxes: Box[], links: { from: string; to: string }[]) {
  const children = new Map<string | undefined, Box[]>();
  for (const b of boxes) children.set(b.parent, [...(children.get(b.parent) ?? []), b]);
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

export function buildGraph(state: EditorState): { nodes: Node<BoxNodeData>[]; edges: Edge<LineEdgeData>[] } {
  const a = state.analysis as Analysis;
  const { boxes, lines } = a.map;
  const byId = new Map(boxes.map((b) => [b.id, b]));
  const parents = new Set(boxes.map((b) => b.parent).filter(Boolean));

  const pos = autoLayout(boxes, [...lines, ...a.observed]);
  // Saved positions (top-level boxes) win over auto-layout.
  for (const [id, p] of Object.entries(state.layout)) {
    const cur = pos.get(id);
    if (cur && !byId.get(id)?.parent) pos.set(id, { ...cur, ...p });
  }

  const count = (id: string, severity: string) => a.findings.filter((f) => f.box === id && f.severity === severity).length;
  // Parents must come before their children for React Flow sub-flows.
  const depth = (b: Box) => b.id.split("/").length;
  const nodes: Node<BoxNodeData>[] = [...boxes]
    .sort((x, y) => depth(x) - depth(y))
    .map((box) => {
      const p = pos.get(box.id)!;
      const group = parents.has(box.id);
      const offset = box.parent ? { x: PAD, y: GROUP_HEADER } : { x: 0, y: 0 };
      return {
        id: box.id,
        type: "box",
        position: { x: p.x + offset.x, y: p.y + offset.y },
        parentId: box.parent,
        extent: box.parent ? "parent" : undefined,
        style: group ? { width: p.w, height: p.h } : { width: LEAF_W, height: leafHeight(box) },
        data: {
          box,
          files: a.filesByBox[box.id]?.length ?? 0,
          errors: count(box.id, "error"),
          warnings: count(box.id, "warning"),
          group,
          external: isExternal(a.map.codebases, box),
          // Badge top-level boxes only; nested ones sit inside the badged box.
          ...(box.codebase && !box.parent && isExternal(a.map.codebases, box)
            ? { codebase: { name: a.map.codebases.find((c) => c.id === box.codebase)?.name ?? box.codebase, color: codebaseColor(a.map.codebases, box.codebase)! } }
            : {}),
        },
      };
    });

  const edges: Edge<LineEdgeData>[] = [];
  const width = (n: number) => 1.5 + Math.min(4, Math.log2(1 + n));

  for (const l of lines) {
    if (!byId.has(l.to)) continue;
    const observed = a.observed.filter((o) => covers(l, o));
    const n = observed.reduce((s, o) => s + o.count, 0);
    const status: LineStatus = n ? "present" : isPlanned(boxes, l) ? "planned" : isCross(boxes, a.map.codebases, l) ? "cross" : "declared";
    const name = l.via ?? (l.note ? short(l.note) : undefined);
    edges.push({
      id: `line:${l.from}->${l.to}:${l.via ?? ""}`,
      source: l.from,
      target: l.to,
      sourceHandle: handles(byId.get(l.from)!, l.via, "source"),
      targetHandle: handles(byId.get(l.to)!, l.via, "target"),
      label: name ? (n ? `${name} · ${n}` : name) : n ? String(n) : undefined,
      className: `line line-${status}`,
      style: { strokeWidth: status === "present" ? width(n) : 1.5 },
      markerEnd: { type: MarkerType.ArrowClosed },
      data: { from: l.from, to: l.to, via: l.via, note: l.note, status, count: n, observed },
    });
  }

  for (const o of a.observed) {
    if (lines.some((l) => covers(l, o))) continue;
    const status: LineStatus = o.declared ? "uses" : "violation";
    edges.push({
      id: `observed:${o.from}->${o.to}`,
      source: o.from,
      target: o.to,
      sourceHandle: "out",
      targetHandle: "in",
      label: status === "violation" ? `${o.count} undeclared` : undefined,
      className: `line line-${status}`,
      style: { strokeWidth: status === "violation" ? width(o.count) : 1 },
      markerEnd: { type: MarkerType.ArrowClosed },
      animated: status === "violation",
      data: { from: o.from, to: o.to, status, count: o.count, observed: [o] },
    });
  }
  return { nodes, edges };
}
