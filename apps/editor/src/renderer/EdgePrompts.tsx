// Zoom and level of detail (C4 levels spec): camera zoom never changes level, but it sets how much a card shows,
// and at the edges of a view it offers the next level: `Open Billing ↵` on an L2 container that fills the canvas,
// `↑ Back to system` on an L3 view zoomed out past fit. Rendered inside <ReactFlow>, so only this re-renders on zoom.
import { useEffect } from "react";
import { getNodesBounds, getViewportForBounds, useStore, type ReactFlowState } from "@xyflow/react";
import type { ContainerNodeData } from "./systemGraph";

/** Below this zoom cards show their label and badges only, and lines lose their labels. */
export const FAR_ZOOM = 0.5;
/** From this zoom (the fit limit) cards add ports and description. */
export const NEAR_ZOOM = 1.2;
/** The share of the canvas's width or height one L2 container spans before it offers to open. */
const FILL = 0.6;

export type ZoomTier = "far" | "mid" | "near";
export const zoomTier = (zoom: number): ZoomTier => (zoom < FAR_ZOOM ? "far" : zoom >= NEAR_ZOOM - 1e-3 ? "near" : "mid");

const tierOf = (s: ReactFlowState) => zoomTier(s.transform[2]);

/** The zoom that fits the whole view (as Fit does); a little under it counts as zoomed out past fit. */
function zoomedOutPastFit(s: ReactFlowState): boolean {
  const nodes = [...s.nodeLookup.values()].filter((n) => !n.hidden && !n.parentId);
  if (!nodes.length || !s.width || !s.height) return false;
  const fit = getViewportForBounds(getNodesBounds(nodes), s.width, s.height, s.minZoom, NEAR_ZOOM, 0.2).zoom;
  return s.transform[2] < fit * 0.9;
}

/** The L2 container spanning more than 60% of the canvas, with where to put its pill: `id|label|x|y`, or "". */
function fillingContainer(s: ReactFlowState): string {
  const [tx, ty, zoom] = s.transform;
  if (!s.width || !s.height) return "";
  for (const n of s.nodeLookup.values()) {
    if (n.type !== "container" || !n.measured.width || !n.measured.height) continue;
    const { x, y } = n.internals.positionAbsolute;
    const left = Math.max(0, x * zoom + tx);
    const top = Math.max(0, y * zoom + ty);
    const right = Math.min(s.width, (x + n.measured.width) * zoom + tx);
    const bottom = Math.min(s.height, (y + n.measured.height) * zoom + ty);
    if (right <= left || bottom <= top) continue;
    // Fills: spans most of the canvas one way (a card's shape rarely matches the canvas's, so not by area).
    if ((right - left) / s.width > FILL || (bottom - top) / s.height > FILL) {
      const label = (n.data as ContainerNodeData).container.label;
      return `${n.id}|${label}|${Math.round((left + right) / 2)}|${Math.round(top + (bottom - top) * 0.62)}`;
    }
  }
  return "";
}

/** Typing, or a dialog open: keys belong to it. */
const busy = (e: KeyboardEvent) =>
  !!(e.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable]") || !!document.querySelector(".modal-backdrop");

export function EdgePrompts({ canvas, level, onOpen, onBack }: { canvas: React.RefObject<HTMLElement>; level: 2 | 3; onOpen(id: string): void; onBack(): void }) {
  const tier = useStore(tierOf);
  useEffect(() => {
    if (canvas.current) canvas.current.dataset.zoom = tier;
  }, [tier, canvas]);

  const back = useStore((s) => level === 3 && zoomedOutPastFit(s));
  const filling = useStore((s) => (level === 2 ? fillingContainer(s) : ""));
  const [id, label, x, y] = filling ? filling.split("|") : [];

  // Enter opens the container the pill is on (before the canvas's own Enter, which acts on the selection).
  useEffect(() => {
    if (!id) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.metaKey || e.ctrlKey || busy(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onOpen(id);
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [id, onOpen]);

  return (
    <>
      {id && (
        <button className="edge-pill nodrag" style={{ left: Number(x), top: Number(y) }} onClick={() => onOpen(id)}>
          Open {label} <kbd>↵</kbd>
        </button>
      )}
      {back && (
        <button className="edge-pill edge-back" onClick={onBack}>
          ↑ Back to system
        </button>
      )}
    </>
  );
}
