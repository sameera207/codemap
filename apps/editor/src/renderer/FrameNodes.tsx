import type React from "react";
import { createContext } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { SIDES, type BandNodeData, type GhostNodeData } from "./graph";

const POSITION = { top: Position.Top, right: Position.Right, bottom: Position.Bottom, left: Position.Left } as const;

/** Toggles peek on a component: its nested components shown inside the card, in place. */
export const PeekContext = createContext<(id: string) => void>(() => {});

/**
 * The band round an L3 view: the boundary of the container (or component) whose inside this is, so people always
 * see which container they're in. Dashed for a virtual container, solid in the codebase colour for a deployed one.
 */
export function BandNode({ data }: NodeProps<Node<BandNodeData>>) {
  const classes = ["band", data.virtual ? "band-virtual" : "band-deployed", data.ungrouped ? "band-ungrouped" : ""];
  return (
    <div className={classes.filter(Boolean).join(" ")} style={data.color ? ({ "--codebase": data.color } as React.CSSProperties) : undefined}>
      <div className="band-head">
        <span className="band-label">{data.label}</span>
        <span className="band-what">{data.what}</span>
        {data.where && <span className="codebase-badge band-where">{data.where}</span>}
      </div>
    </div>
  );
}

/** A neighbour outside the view: a container or L2 node with lines into or out of it. Double-click opens it. */
export function GhostNode({ data, selected }: NodeProps<Node<GhostNodeData>>) {
  return (
    <div className={`ghost${selected ? " selected" : ""}`} title={`${data.label}: double-click to open`}>
      {SIDES.map((s) => (
        <Handle key={`in-${s}`} type="target" position={POSITION[s]} id={`in-${s}`} className="handle-anchor" isConnectable={false} />
      ))}
      {SIDES.map((s) => (
        <Handle key={`out-${s}`} type="source" position={POSITION[s]} id={`out-${s}`} className="handle-anchor" isConnectable={false} />
      ))}
      <Handle type="target" position={Position.Left} id="in" className="handle-anchor" isConnectable={false} />
      <Handle type="source" position={Position.Right} id="out" className="handle-anchor" isConnectable={false} />
      <div className="ghost-label">{data.label}</div>
      <div className="ghost-meta">{data.kind} ↗</div>
    </div>
  );
}
