// Saved canvas positions (`.codemap/layout.json`, shared with the map) and the last view per machine
// (`.codemap/view.json`, gitignored). Positions are kept per view (C4 levels spec): `system` for L2, and a
// container or component ID for the L3 view inside it. Older files held one flat `{ <id>: { x, y } }` map;
// they still read, as positions any view can use.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { STATE_DIR } from "./config.js";
import { ensureIgnored } from "./codebases.js";

export const LAYOUT_FILE = `${STATE_DIR}/layout.json`;
export const VIEW_FILE = `${STATE_DIR}/view.json`;
/** Layout key for the L2 view. */
export const SYSTEM_VIEW = "system";

export interface Position {
  x: number;
  y: number;
}

export interface Layout {
  /** View key → node ID → position. */
  views: Record<string, Record<string, Position>>;
  /** Positions from a file written before views, by component ID. */
  legacy: Record<string, Position>;
}

/** A view of the editor: L2 (the system), or L3 inside a container or component. */
export type SavedView = { level: 2 } | { level: 3; focus: string };

const isPosition = (v: unknown): v is Position =>
  typeof v === "object" && v !== null && typeof (v as Position).x === "number" && typeof (v as Position).y === "number";

function readRaw(root: string): Record<string, unknown> {
  const path = join(root, LAYOUT_FILE);
  try {
    const raw = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

/** Split a raw layout object into per-view positions and legacy flat positions. */
export function parseLayout(raw: Record<string, unknown>): Layout {
  const layout: Layout = { views: {}, legacy: {} };
  for (const [key, value] of Object.entries(raw)) {
    if (isPosition(value)) layout.legacy[key] = { x: value.x, y: value.y };
    else if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      const view: Record<string, Position> = {};
      for (const [id, p] of Object.entries(value)) if (isPosition(p)) view[id] = { x: p.x, y: p.y };
      layout.views[key] = view;
    }
  }
  return layout;
}

export function readLayout(root: string): Layout {
  return parseLayout(readRaw(root));
}

/** Positions to use in one view: the view's own, over any legacy ones. */
export function viewPositions(layout: Layout, view: string): Record<string, Position> {
  return { ...layout.legacy, ...layout.views[view] };
}

/** Save where `id` sits in `view`. Legacy entries for it are dropped, so the view's position is the only one. */
export function saveLayoutPosition(root: string, view: string, id: string, p: Position): void {
  const raw = readRaw(root);
  if (isPosition(raw[id])) delete raw[id];
  const current = raw[view];
  const entries = typeof current === "object" && current !== null && !Array.isArray(current) && !isPosition(current) ? (current as Record<string, unknown>) : {};
  raw[view] = { ...entries, [id]: { x: Math.round(p.x), y: Math.round(p.y) } };
  const path = join(root, LAYOUT_FILE);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(raw, null, 2) + "\n");
}

/**
 * Apply `rename` to every node ID and view key in the layout file, if it exists: an ID mapped to undefined is
 * removed (with the view keyed by it). Writes only when something changed.
 */
export function remapLayout(root: string, rename: (id: string) => string | undefined): void {
  const path = join(root, LAYOUT_FILE);
  if (!existsSync(path)) return;
  let before: string;
  let raw: Record<string, unknown>;
  try {
    before = readFileSync(path, "utf8");
    raw = JSON.parse(before);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  } catch {
    return; // A broken layout file isn't ours to fix here.
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (isPosition(value)) {
      const to = rename(key);
      if (to !== undefined) out[to] = value;
      continue;
    }
    const viewKey = key === SYSTEM_VIEW ? key : rename(key);
    if (viewKey === undefined || typeof value !== "object" || value === null || Array.isArray(value)) continue;
    const view: Record<string, unknown> = {};
    for (const [id, p] of Object.entries(value)) {
      const to = rename(id);
      if (to !== undefined) view[to] = p;
    }
    out[viewKey] = view;
  }
  if (JSON.stringify(out) !== JSON.stringify(JSON.parse(before))) writeFileSync(path, JSON.stringify(out, null, 2) + "\n");
}

/** The view last open on this machine, if one was saved. */
export function readSavedView(root: string): SavedView | undefined {
  try {
    const v = JSON.parse(readFileSync(join(root, VIEW_FILE), "utf8")) as Partial<{ level: number; focus: string }>;
    if (v.level === 2) return { level: 2 };
    if (v.level === 3 && typeof v.focus === "string" && v.focus) return { level: 3, focus: v.focus };
  } catch {
    // none saved, or unreadable
  }
  return undefined;
}

/** Remember the open view for next time (per machine: view.json is gitignored). */
export function saveView(root: string, view: SavedView): void {
  const path = join(root, VIEW_FILE);
  mkdirSync(dirname(path), { recursive: true });
  ensureIgnored(root, VIEW_FILE);
  writeFileSync(path, JSON.stringify(view) + "\n");
}
