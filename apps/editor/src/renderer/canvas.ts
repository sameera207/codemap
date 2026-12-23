// The system canvas with containers expanded in place (DECISIONS D25). One canvas: closed containers are L2 cards;
// an open container grows where it sits and holds the components its L3 view would show, laid out the same way and
// at the same saved positions. Each line is drawn between the boxes on screen for its two ends: a component when
// its container is open, else the container card. Between two closed containers the L2 roll-up stays.
import type { Edge } from "@xyflow/react";
import type { Component, Position } from "@codemap/core";
import type { EditorState } from "../shared/state";
import { buildGraph, lineEdges, type CanvasNode, type GraphOptions, type LineEdgeData } from "./graph";
import { buildSystemGraph, CARD_H, CARD_W } from "./systemGraph";
import { containerById } from "./views";

/** Room inside an open container: its header row, then padding round its components. */
export const OPEN_HEADER = 44;
export const OPEN_PAD = 24;

export interface Canvas {
  nodes: CanvasNode[];
  edges: Edge<LineEdgeData>[];
  /**
   * Per open container: add to a component's position inside it to get its position in the container's own view
   * (where `layout.json` keeps it, under the container's ID), so both stay in step.
   */
  origins: Map<string, Position>;
}

export function buildCanvas(state: EditorState, opts: GraphOptions, open: ReadonlySet<string>, peeked: ReadonlySet<string> = new Set()): Canvas {
  const a = state.analysis!;
  const inner = new Map<string, CanvasNode[]>();
  const sizes = new Map<string, { w: number; h: number }>();
  const origins = new Map<string, Position>();
  for (const id of open) {
    if (!containerById(a, id)) continue;
    const comps = buildGraph(state, opts, { level: 3, focus: id }, peeked).nodes.filter((n) => n.type === "component");
    const tops = comps.filter((n) => !n.parentId);
    const w = (n: CanvasNode) => n.style!.width as number;
    const h = (n: CanvasNode) => n.style!.height as number;
    if (!tops.length) {
      sizes.set(id, { w: CARD_W, h: CARD_H });
      origins.set(id, { x: 0, y: 0 });
      inner.set(id, []);
      continue;
    }
    const x0 = Math.min(...tops.map((n) => n.position.x));
    const y0 = Math.min(...tops.map((n) => n.position.y));
    const x1 = Math.max(...tops.map((n) => n.position.x + w(n)));
    const y1 = Math.max(...tops.map((n) => n.position.y + h(n)));
    const origin = { x: x0 - OPEN_PAD, y: y0 - OPEN_HEADER - OPEN_PAD };
    sizes.set(id, { w: Math.max(CARD_W, x1 - x0 + OPEN_PAD * 2), h: Math.max(CARD_H, y1 - y0 + OPEN_HEADER + OPEN_PAD * 2) });
    origins.set(id, origin);
    // The view's top boxes move into the container; nested ones stay inside their parent component.
    inner.set(
      id,
      comps.map((n) => (n.parentId ? n : ({ ...n, parentId: id, expandParent: true, position: { x: n.position.x - origin.x, y: n.position.y - origin.y } } as CanvasNode))),
    );
  }

  const system = buildSystemGraph(state, sizes);
  // Parents before children (React Flow sub-flows): frames, containers, then what's inside open ones.
  const innerNodes = [...inner.values()].flat();
  const nodes = [...(system.nodes as CanvasNode[]), ...innerNodes];
  const onCanvas = new Set(nodes.map((n) => n.id));
  const innerIds = new Set(innerNodes.map((n) => n.id));
  const components = new Map(a.map.components.map((c) => [c.id, c]));

  // The box standing for a component: its nearest drawn ancestor inside an open container, else its L2 node.
  const box = (id: string): string | undefined => {
    const node = a.containerOf[id];
    if (node && inner.has(node)) {
      for (let x: string | undefined = id; x; x = components.get(x)?.parent) if (innerIds.has(x)) return x;
    }
    return node && onCanvas.has(node) ? node : undefined;
  };
  // Lines with an end in an open container, or on the open container itself, are drawn here; the rest are the
  // roll-ups between L2 nodes.
  const inOpen = (id: string) => inner.has(a.containerOf[id]);
  const ends = (l: { from: string; to: string }) => {
    const source = box(l.from);
    const target = box(l.to);
    if (!source || !target || source === target || (!inOpen(l.from) && !inOpen(l.to))) return undefined;
    return { source, target };
  };
  const byId = new Map<string, Component>();
  for (const id of innerIds) if (components.has(id)) byId.set(id, components.get(id)!);
  const lines = lineEdges(
    a,
    opts,
    a.map.lines.filter((l) => ends(l)),
    a.observed.filter((o) => ends(o)),
    ends,
    byId,
  );
  const rollups = system.edges.filter((e) => !inner.has(e.source) && !inner.has(e.target));
  return { nodes, edges: [...rollups, ...lines], origins };
}

/** The container a component is drawn in on the system canvas (open it to show the component), if any. */
export function containerFor(state: EditorState, id: string): string | undefined {
  const a = state.analysis!;
  const node = a.containerOf[id];
  return node && node !== id && containerById(a, node) ? node : undefined;
}
