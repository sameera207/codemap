import { createContext } from "react";
import type { Node } from "@xyflow/react";

/** Room kept between a box's content and its right and bottom edges, as the auto-layout leaves it. */
export const GROW_PAD = 24;

const width = (n: Node) => n.width ?? n.measured?.width ?? Number(n.style?.width ?? 0);
const height = (n: Node) => n.height ?? n.measured?.height ?? Number(n.style?.height ?? 0);

/** Where every box was, and how big, when a resize began: each step is measured from here, so it can be undone. */
export type ResizeStart = Map<string, { x: number; y: number; w: number; h: number }>;

export const resizeStart = (nodes: Node[]): ResizeStart =>
  new Map(nodes.map((n) => [n.id, { x: n.position.x, y: n.position.y, w: width(n), h: height(n) }]));

/**
 * A box resized to `size`: the boxes beside it make room (those to its right move right by what it grew, those
 * below it move down), and the box it sits in grows to keep holding them, which makes room round that box in turn,
 * up to the top. Measured from `start`, so shrinking back puts everything back.
 */
export function resizeLayout<N extends Node>(nodes: N[], id: string, size: { w: number; h: number }, start: ResizeStart, pad = GROW_PAD): N[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const set = (n: N, patch: Partial<{ x: number; y: number; w: number; h: number }>) => {
    const next = { ...n };
    if (patch.x !== undefined || patch.y !== undefined) next.position = { x: patch.x ?? n.position.x, y: patch.y ?? n.position.y };
    if (patch.w !== undefined || patch.h !== undefined) {
      const w = patch.w ?? width(n);
      const h = patch.h ?? height(n);
      Object.assign(next, { width: w, height: h, style: { ...n.style, width: w, height: h } });
    }
    byId.set(n.id, next);
  };

  let current = byId.get(id);
  let grown = size;
  while (current) {
    const s0 = start.get(current.id);
    if (!s0) break;
    if (current.id === id) set(current, { w: grown.w, h: grown.h });
    const dw = Math.max(0, grown.w - s0.w);
    const dh = Math.max(0, grown.h - s0.h);
    // Make room beside it: what started right of its right edge, or below its bottom edge.
    for (const sib of nodes) {
      // The band and ghosts round an L3 view are placed from the boxes afterwards (reframe), not pushed.
      if (sib.id === current.id || sib.parentId !== current.parentId || sib.type === "band" || sib.type === "ghost") continue;
      const t0 = start.get(sib.id);
      if (!t0) continue;
      const right = t0.x >= s0.x + s0.w - 1;
      const below = t0.y >= s0.y + s0.h - 1;
      if (right || below) set(byId.get(sib.id)!, { x: t0.x + (right ? dw : 0), y: t0.y + (below ? dh : 0) });
      else if (t0.x !== byId.get(sib.id)!.position.x || t0.y !== byId.get(sib.id)!.position.y) set(byId.get(sib.id)!, { x: t0.x, y: t0.y });
    }
    const parent = current.parentId ? byId.get(current.parentId) : undefined;
    const p0 = parent && start.get(parent.id);
    if (!parent || !p0) break;
    // The box it sits in holds all its children, never less than it started. Measured against how full it was
    // at the start, so a box whose children already sat closer to its edge than `pad` isn't nudged for nothing.
    const kids = [...byId.values()].filter((n) => n.parentId === parent.id);
    const kids0 = kids.map((k) => start.get(k.id)).filter((k) => !!k);
    const need = (xs: number[], edge: number) => Math.max(...xs) + pad - Math.max(0, edge);
    const slackW = Math.max(0, Math.max(...kids0.map((k) => k.x + k.w)) + pad - p0.w);
    const slackH = Math.max(0, Math.max(...kids0.map((k) => k.y + k.h)) + pad - p0.h);
    grown = {
      w: Math.max(p0.w, need(kids.map((k) => k.position.x + width(k)), slackW)),
      h: Math.max(p0.h, need(kids.map((k) => k.position.y + height(k)), slackH)),
    };
    set(parent, { w: grown.w, h: grown.h });
    current = byId.get(parent.id);
  }
  return nodes.map((n) => byId.get(n.id)!);
}

/** The boxes a resize moved, compared with where they started. */
export const movedSince = <N extends Node>(nodes: N[], start: ResizeStart): N[] =>
  nodes.filter((n) => {
    const s = start.get(n.id);
    return s && (s.x !== n.position.x || s.y !== n.position.y);
  });

/** Told when a resize ends, with the boxes it moved, so the canvas saves where they now sit. */
export const ResizedContext = createContext<(moved: Node[]) => void>(() => {});
