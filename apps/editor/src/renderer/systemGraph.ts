// The L2 canvas (C4 levels spec, Editor: L2 containers view): every container in the system and the rolled-up
// lines between them. Carved codebases are frames holding their virtual containers and Ungrouped; codebases that
// are one container, other repos, externals and queues sit in a column to the right; databases go below.
import { MarkerType, type Edge, type Node } from "@xyflow/react";
import type { Analysis, Component, Container, ContainerLine, ContainerLineStatus, Layout, Position } from "@codemap/core";
import type { EditorState } from "../shared/state";
import { codebaseColor, isExternal, type ComponentNodeData, type LineEdgeData, type LineStatus } from "./graph";

export const CARD_W = 200;
export const CARD_H = 112;
const GAP = 48;
const FRAME_PAD = 32;
const FRAME_HEADER = 32;
const COLUMN_GAP = 160;

/** A container card at L2: a virtual container, Ungrouped, or a codebase that is one container. */
export interface ContainerNodeData extends Record<string, unknown> {
  container: Container;
  /** `virtual container · 286 files`, `7 components not in a container`, `this repo · 412 files`, `other repo`. */
  meta: string;
  /** Codebase name and colour, for a deployed container's badge and solid border. */
  codebase?: { name: string; color?: string };
  /** The repo the map lives in and nothing else yet: offer the next steps under the meta line. */
  starting?: boolean;
}

/** A carved codebase's frame, holding its virtual containers and Ungrouped. */
export interface FrameNodeData extends Record<string, unknown> {
  codebase: string;
  name: string;
  /** `this repo` or `other repo`. */
  where: string;
  meta: string;
  color?: string;
}

export type SystemNode = Node<ContainerNodeData, "container"> | Node<FrameNodeData, "frame"> | Node<ComponentNodeData, "component">;

/** Edge data for an L2 line: the container pair, and the L3 lines behind it. */
export interface RollupEdgeData extends LineEdgeData {
  rollup: true;
  /** The L3 line IDs behind it, as the editor draws them (`line:…`, `observed:…`). */
  lines: string[];
}

export const frameId = (codebase: string) => `frame:${codebase}`;

const STATUS: Record<ContainerLineStatus, LineStatus> = { present: "present", declared: "declared", planned: "planned", violation: "violation", "cross-codebase": "cross" };

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function codebaseName(a: Analysis, codebase: string): string {
  return codebase === "." ? a.map.systemLabel : (a.map.codebases.find((c) => c.id === codebase)?.name ?? codebase);
}

const isHome = (a: Analysis, codebase: string) => codebase === "." || !!a.map.codebases.find((c) => c.id === codebase)?.home;

/** Cards in a grid, about as wide as tall. */
function grid(n: number): { cols: number; rows: number } {
  const cols = Math.max(1, Math.ceil(Math.sqrt(n)));
  return { cols, rows: Math.max(1, Math.ceil(n / cols)) };
}

function viewPositions(layout: Layout, view: string): Record<string, Position> {
  return { ...layout.legacy, ...layout.views[view] };
}

/** The label beside an L2 line: the count of references, the `via` (or note) of a single hand-drawn line, or `✕ n`. */
export function rollupLabel(a: Analysis, l: ContainerLine): string | undefined {
  if (l.status === "violation") {
    // The undeclared references behind it.
    const n = a.observed.filter((o) => !o.declared && l.lines.includes(`observed:${o.from}->${o.to}`)).reduce((sum, o) => sum + o.count, 0);
    return `✕ ${n}`;
  }
  if (l.refs) return plural(l.refs, "ref");
  if (l.lines.length === 1 && l.lines[0].startsWith("line:")) {
    const line = a.map.lines.find((x) => `line:${x.from}->${x.to}:${x.via ?? ""}` === l.lines[0]);
    return line?.via ?? line?.note;
  }
  return l.lines.length > 1 ? plural(l.lines.length, "line") : undefined;
}

export function buildSystemGraph(state: EditorState): { nodes: SystemNode[]; edges: Edge<RollupEdgeData>[] } {
  const a = state.analysis as Analysis;
  const saved = viewPositions(state.layout, "system");
  const files = (c: Container) => plural(c.files, "file");
  const nodes: SystemNode[] = [];

  // Left: carved codebases as frames, and this repo when it's one container.
  const byCodebase = new Map<string, Container[]>();
  for (const c of a.containers) byCodebase.set(c.codebase, [...(byCodebase.get(c.codebase) ?? []), c]);
  const carved = [...byCodebase.entries()].filter(([, cs]) => cs.some((c) => c.virtual));
  const single = a.containers.filter((c) => !c.virtual);
  const left = single.filter((c) => isHome(a, c.codebase));
  const right = single.filter((c) => !isHome(a, c.codebase));
  const otherCodebases = a.map.codebases.filter((c) => !c.home).length;

  let y = 0;
  let leftW = CARD_W;
  for (const [codebase, cs] of carved) {
    const { cols, rows } = grid(cs.length);
    const w = FRAME_PAD * 2 + cols * CARD_W + (cols - 1) * GAP;
    const h = FRAME_HEADER + FRAME_PAD * 2 + rows * CARD_H + (rows - 1) * GAP;
    const color = codebaseColor(a.map.codebases, codebase);
    const virtual = cs.filter((c) => !c.ungrouped).length;
    const id = frameId(codebase);
    nodes.push({
      id,
      type: "frame",
      position: saved[id] ?? { x: 0, y },
      style: { width: w, height: h },
      selectable: false,
      data: {
        codebase,
        name: codebaseName(a, codebase),
        where: isHome(a, codebase) ? "this repo" : "other repo",
        meta: `${plural(virtual, "virtual container")} · ${plural(cs.reduce((n, c) => n + c.files, 0), "file")}`,
        ...(color ? { color } : {}),
      },
    });
    cs.forEach((c, i) =>
      nodes.push({
        id: c.id,
        type: "container",
        parentId: id,
        extent: "parent",
        position: { x: FRAME_PAD + (i % cols) * (CARD_W + GAP), y: FRAME_HEADER + FRAME_PAD + Math.floor(i / cols) * (CARD_H + GAP) },
        style: { width: CARD_W, height: CARD_H },
        data: {
          container: c,
          meta: c.ungrouped ? `${plural(c.components.length, "component")} not in a container` : `virtual container · ${files(c)}`,
        },
      }),
    );
    y += h + GAP;
    leftW = Math.max(leftW, w);
  }
  for (const c of left) {
    const color = codebaseColor(a.map.codebases, c.codebase);
    nodes.push({
      id: c.id,
      type: "container",
      position: saved[c.id] ?? { x: 0, y },
      style: { width: CARD_W, height: CARD_H },
      data: {
        container: c,
        meta: `this repo · ${files(c)}`,
        codebase: { name: "this repo", ...(color ? { color } : {}) },
        ...(otherCodebases === 0 ? { starting: true } : {}),
      },
    });
    y += CARD_H + GAP;
  }
  const leftH = Math.max(0, y - GAP);

  // Right: other codebases, then externals and queues. Below: databases.
  // Top-level databases, queues and externals: their own L2 node, and not a container.
  const tops = a.map.components.filter((b) => !b.parent && a.containerOf[b.id] === b.id && !a.containers.some((c) => c.id === b.id));
  const rightX = leftW + COLUMN_GAP;
  let ry = 0;
  for (const c of right) {
    const color = codebaseColor(a.map.codebases, c.codebase);
    nodes.push({
      id: c.id,
      type: "container",
      position: saved[c.id] ?? { x: rightX, y: ry },
      style: { width: CARD_W, height: CARD_H },
      data: { container: c, meta: "service · other repo", codebase: { name: codebaseName(a, c.codebase), ...(color ? { color } : {}) } },
    });
    ry += CARD_H + GAP;
  }
  const componentNode = (b: Component, position: Position): SystemNode => ({
    id: b.id,
    type: "component",
    position: saved[b.id] ?? position,
    style: { width: CARD_W, height: CARD_H },
    data: {
      component: b,
      files: a.filesByComponent[b.id]?.length ?? 0,
      errors: a.findings.filter((f) => f.component === b.id && f.severity === "error").length,
      warnings: a.findings.filter((f) => f.component === b.id && f.severity === "warning").length,
      group: false,
      nested: 0,
      peeked: false,
      external: isExternal(a.map.codebases, b),
    },
  });
  for (const b of tops.filter((b) => b.kind !== "database")) {
    nodes.push(componentNode(b, { x: rightX, y: ry }));
    ry += CARD_H + GAP;
  }
  tops.filter((b) => b.kind === "database").forEach((b, i) => nodes.push(componentNode(b, { x: i * (CARD_W + GAP), y: Math.max(leftH, ry - GAP) + GAP * 2 })));

  const width = (n: number) => 1.5 + Math.min(1.5, Math.log2(1 + n) / 2);
  const edges: Edge<RollupEdgeData>[] = a.containerLines.map((l) => {
    const status = STATUS[l.status];
    const label = rollupLabel(a, l);
    const target = a.containers.find((c) => c.id === l.to);
    // A line to another codebase is dashed in that codebase's colour.
    const color = status === "cross" && target ? codebaseColor(a.map.codebases, target.codebase) : undefined;
    return {
      id: `rollup:${l.from}->${l.to}`,
      type: "smoothstep",
      pathOptions: { borderRadius: 14, offset: 16 },
      source: l.from,
      target: l.to,
      sourceHandle: "out",
      targetHandle: "in",
      label,
      className: `line line-${status}`,
      style: { strokeWidth: status === "present" || status === "violation" ? width(l.refs) : 1.5, ...(color ? { stroke: color } : {}) },
      markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14 },
      animated: status === "violation",
      data: { from: l.from, to: l.to, status, count: l.refs, observed: [], typeOnly: false, label, focusLabel: label, rollup: true, lines: l.lines },
    };
  });
  return { nodes, edges };
}
