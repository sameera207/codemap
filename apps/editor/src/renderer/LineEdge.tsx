import { createContext, useContext } from "react";
import { EdgeLabelRenderer, getSmoothStepPath, SmoothStepEdge, type Edge, type EdgeProps } from "@xyflow/react";
import type { LineEdgeData } from "./graph";

/** Selects the line between two components; the chip on a line uses it, since it sits outside the edge's own click area. */
export const PickLine = createContext<(from: string, to: string) => void>(() => {});

/**
 * A declared line: drawn as a smooth-step edge, plus chips for the goals on it: `+1 goal` when open goals plan more
 * work on a line that already works (or on one already planned for another goal), `− goal` when a goal removes it.
 */
export function LineEdge(props: EdgeProps<Edge<LineEdgeData>>) {
  const pick = useContext(PickLine);
  const goals = props.data?.goals ?? [];
  const removal = props.data?.removal;
  const cross = props.data?.cross;
  if (!goals.length && !removal && !cross) return <SmoothStepEdge {...props} />;
  const options = (props as { pathOptions?: { borderRadius?: number; offset?: number } }).pathOptions;
  const [, labelX, labelY] = getSmoothStepPath({ ...props, borderRadius: options?.borderRadius, offset: options?.offset });
  const n = goals.length;
  const data = props.data!;
  return (
    <>
      <SmoothStepEdge {...props} />
      <EdgeLabelRenderer>
        <div className="line-chips" style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY + (props.label ? 18 : 0)}px)` }}>
          {cross && (
            <button
              className={`goal-chip cross-chip${cross.bad ? " cross-bad" : ""} nodrag nopan${data.dimmed ? " dimmed" : ""}`}
              title="How this line to another repo compares with what this repo recorded about its port"
              onClick={() => pick(data.from, data.to)}
            >
              {cross.text}
            </button>
          )}
          {removal && (
            <button
              className={`goal-chip removal-chip nodrag nopan${data.dimmed ? " dimmed" : ""}`}
              title={`${data.from}#${removal} removes this connection: it goes once the goal is built`}
              aria-label={`Goal ${data.from}#${removal} removes ${data.from} → ${data.to}`}
              onClick={() => pick(data.from, data.to)}
            >
              − goal
            </button>
          )}
          {n > 0 && (
            <button
              className={`goal-chip nodrag nopan${data.dimmed ? " dimmed" : ""}`}
              title={goals.map((g) => `${data.from}#${g.goal}${g.note ? `: ${g.note}` : ""}`).join("\n")}
              aria-label={`${n} planned goal${n === 1 ? "" : "s"} on ${data.from} → ${data.to}`}
              onClick={() => pick(data.from, data.to)}
            >
              +{n} {n === 1 ? "goal" : "goals"}
            </button>
          )}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}
