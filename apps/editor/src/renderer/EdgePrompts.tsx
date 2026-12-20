// Zoom and level of detail (C4 levels spec): camera zoom never changes level, but it sets how much a card shows,
// and a container's own view zoomed out past fit offers `↑ Back to system`. Rendered inside <ReactFlow>, so only
// this re-renders on zoom.
import { useEffect } from "react";
import { getNodesBounds, getViewportForBounds, useStore, type ReactFlowState } from "@xyflow/react";

/** Below this zoom cards show their label and badges only, and lines lose their labels. */
export const FAR_ZOOM = 0.5;
/** From this zoom (the fit limit) cards add ports and description. */
export const NEAR_ZOOM = 1.2;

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

export function EdgePrompts({ canvas, level, onBack }: { canvas: React.RefObject<HTMLElement>; level: 2 | 3; onBack(): void }) {
  const tier = useStore(tierOf);
  useEffect(() => {
    if (canvas.current) canvas.current.dataset.zoom = tier;
  }, [tier, canvas]);

  // In a container's own view, zooming out past the fit offers the way back to the system canvas. (On the system
  // canvas containers open in place, so there's no prompt to open one.)
  const back = useStore((s) => level === 3 && zoomedOutPastFit(s));
  return back ? (
    <button className="edge-pill edge-back" onClick={onBack}>
      ↑ Back to system
    </button>
  ) : null;
}
