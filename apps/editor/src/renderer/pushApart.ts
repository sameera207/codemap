// Keeps boxes readable when one of them grows in place: no two boxes on a level are drawn on top of each other.
import type { Position } from "@codemap/core";

/** Room kept beside a box: enough for the label of a line between the two. */
const GAP_X = 110;
const GAP_Y = 60;
/** Boxes one above the other are left alone while they're at least this far apart. */
const NEAR_Y = 24;

/** A box where it sits, its size before anything grew (`w0`/`h0`) and its size now. */
export interface GrownBox {
  id: string;
  x: number;
  y: number;
  w0: number;
  h0: number;
  w: number;
  h: number;
}

/**
 * Where boxes go once some have grown: a box in the way of a grown one moves right if it was beside it, or down if
 * it was below it, and makes room in turn for the boxes it would land on. Which way is read from the layout before
 * anything grew, so boxes keep their order; the gap is the one they had, up to `GAP_X`/`GAP_Y`. Boxes already clear
 * stay put, so running it on its own result, or on positions saved while a box was open, moves nothing.
 */
export function pushApart(boxes: GrownBox[]): Map<string, Position> {
  const at = new Map(boxes.map((b) => [b.id, { x: b.x, y: b.y }]));
  const pairs: { first: GrownBox; then: GrownBox; axis: "x" | "y"; gap: number; near: number }[] = [];
  boxes.forEach((a, i) => {
    for (const b of boxes.slice(i + 1)) {
      // The room between them before growing, per axis; negative when they overlap on it.
      const dx = Math.max(a.x, b.x) - (a.x <= b.x ? a.x + a.w0 : b.x + b.w0);
      const dy = Math.max(a.y, b.y) - (a.y <= b.y ? a.y + a.h0 : b.y + b.h0);
      const axis = dx > dy ? "x" : "y";
      const room = Math.max(dx, dy);
      const gap = room < 0 ? NEAR_Y : Math.min(axis === "x" ? GAP_X : GAP_Y, room);
      const [first, then] = a[axis] <= b[axis] ? [a, b] : [b, a];
      pairs.push({ first, then, axis, gap, near: axis === "x" ? gap : Math.min(NEAR_Y, gap) });
    }
  });
  // Boxes only ever move right or down, past boxes that came before them, so this settles; the limit is a backstop.
  for (let round = 0, moved = true; moved && round <= boxes.length * 2; round++) {
    moved = false;
    for (const { first, then, axis, gap, near } of pairs) {
      const p = at.get(first.id)!;
      const q = at.get(then.id)!;
      const [nx, ny] = axis === "x" ? [near, 0] : [0, near];
      const clear = q.x >= p.x + first.w + nx || p.x >= q.x + then.w + nx || q.y >= p.y + first.h + ny || p.y >= q.y + then.h + ny;
      if (clear) continue;
      q[axis] = p[axis] + (axis === "x" ? first.w : first.h) + gap;
      moved = true;
    }
  }
  return at;
}
