import type React from "react";
import { useContext, useRef } from "react";
import { PeekContext } from "./FrameNodes";
import { Handle, NodeResizeControl, Position, ResizeControlVariant, useReactFlow, type NodeProps, type Node, type OnResize, type OnResizeEnd, type OnResizeStart } from "@xyflow/react";
import { descriptionTop, SIDES, type ComponentNodeData } from "./graph";
import { entryNoun } from "./nouns";
import { movedSince, ResizedContext, resizeLayout, resizeStart, type ResizeStart } from "./resize";

const POSITION = { top: Position.Top, right: Position.Right, bottom: Position.Bottom, left: Position.Left } as const;

export const KIND_LABEL: Record<string, string> = {
  module: "module",
  http_api: "http api",
  database: "database",
  queue: "queue",
  external: "external",
  library: "library",
  job: "job",
};

const PORT_TOP = 52;
// A component that just got a change flashes; older changes only keep the badge.
const PULSE_MS = 15_000;
const PORT_ROW = 20;

/**
 * Grips on a selected box's right edge, bottom edge and corner. While it's resized, the boxes beside it make room
 * and the boxes it sits in grow to keep holding it; when it's let go the size and the moved boxes' places are
 * saved (layout.json), and the layout round it is rebuilt. Double-click the corner for the size its content needs.
 */
export function ResizeGrips({ id, min }: { id: string; min: { w: number; h: number } }) {
  const flow = useReactFlow();
  const resized = useContext(ResizedContext);
  const start = useRef<ResizeStart>(undefined);
  const onResizeStart: OnResizeStart = () => {
    start.current = resizeStart(flow.getNodes());
  };
  const onResize: OnResize = (_, p) => {
    if (start.current) flow.setNodes((ns) => resizeLayout(ns, id, { w: p.width, h: p.height }, start.current!));
  };
  const onResizeEnd: OnResizeEnd = (_, p) => {
    // It keeps its own place too: otherwise auto-layout re-centres it at its new size.
    if (start.current) resized([...movedSince(flow.getNodes(), start.current), ...flow.getNodes().filter((n) => n.id === id)]);
    start.current = undefined;
    void window.codemap.saveSize(id, { w: p.width, h: p.height });
  };
  const reset = (e: React.MouseEvent) => {
    e.stopPropagation();
    void window.codemap.saveSize(id, null);
  };
  const common = { minWidth: min.w, minHeight: min.h, onResizeStart, onResize, onResizeEnd };
  return (
    <>
      <NodeResizeControl {...common} variant={ResizeControlVariant.Line} position="right" resizeDirection="horizontal" className="resize-line" />
      <NodeResizeControl {...common} variant={ResizeControlVariant.Line} position="bottom" resizeDirection="vertical" className="resize-line" />
      <NodeResizeControl {...common} position="bottom-right" className="resize-grip">
        <span className="resize-grip-mark" title="Drag to resize; double-click for the size its content needs" onDoubleClick={reset} />
      </NodeResizeControl>
    </>
  );
}

export function ComponentNode({ id, data, selected }: NodeProps<Node<ComponentNodeData>>) {
  const { component, files, errors, warnings, group, codebase, external, usedBy, changed, nested, peeked, minSize } = data;
  const peek = useContext(PeekContext);
  const inbound = component.ports.filter((p) => p.direction === "inbound");
  const outbound = component.ports.filter((p) => p.direction === "outbound");
  const planned = component.status === "planned";
  const classes = ["component", `kind-${component.kind}`, planned ? "planned" : "", codebase ? "external-codebase" : "", group ? "group" : "", component.dragons ? "dragons" : "", errors ? "has-errors" : "", selected ? "selected" : ""];

  return (
    <div className={classes.filter(Boolean).join(" ")} style={codebase ? ({ "--codebase": codebase.color } as React.CSSProperties) : undefined}>
      {changed && Date.now() - changed.at < PULSE_MS && <span key={changed.at} className="change-pulse" />}
      {selected && minSize && <ResizeGrips id={id} min={minSize} />}
      <Handle type="target" position={Position.Left} id="in" className="handle-default" style={{ top: 26 }} />
      <Handle type="source" position={Position.Right} id="out" className="handle-default" style={{ top: 26 }} />
      {/* Anchors for lines, one pair per side; the canvas picks the side facing the other end. */}
      {SIDES.map((s) => (
        <Handle key={`in-${s}`} type="target" position={POSITION[s]} id={`in-${s}`} className="handle-anchor" isConnectable={false} />
      ))}
      {SIDES.map((s) => (
        <Handle key={`out-${s}`} type="source" position={POSITION[s]} id={`out-${s}`} className="handle-anchor" isConnectable={false} />
      ))}
      <div className="component-head">
        {nested > 0 && (
          <button
            className={`peek nodrag${peeked ? " peek-open" : ""}`}
            title={peeked ? "Hide nested components (Space)" : "Peek inside (Space); double-click to open"}
            aria-label={peeked ? "Hide nested components" : "Peek inside"}
            aria-expanded={peeked}
            onClick={(e) => {
              e.stopPropagation();
              peek(component.id);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            ›
          </button>
        )}
        <span className="component-label" title={component.description}>
          {component.label}
        </span>
        {nested > 0 && !peeked && (
          <span className="nested-badge" title={`${nested} nested component${nested === 1 ? "" : "s"}: double-click to open`}>
            ▸ {nested}
          </span>
        )}
        {codebase && (
          <span className="codebase-badge" title={`Code lives in the ${codebase.name} codebase`}>
            {codebase.name}
          </span>
        )}
        {planned && (
          <span className="planned-badge" title={component.goal ?? "Planned: not built yet"}>
            planned
          </span>
        )}
        {!!component.goals?.length && (
          <span className="goals-badge" title={`Open goals:\n${component.goals.map((g) => `#${g.id}: ${g.text}`).join("\n")}`}>
            {component.goals.length} goal{component.goals.length === 1 ? "" : "s"}
          </span>
        )}
        {component.dragons && (
          <span className="dragons-mark" title="Here be dragons">
            ⚠
          </span>
        )}
        {changed && (
          <span className="badge badge-changed" title={`${changed.count} file${changed.count === 1 ? "" : "s"} changed here since the map opened (see Live changes)`}>
            +{changed.count}
          </span>
        )}
        {errors > 0 && <span className="badge badge-error">{errors}</span>}
        {warnings > 0 && <span className="badge badge-warning">{warnings}</span>}
      </div>
      {!group && (
        <div className="component-meta">
          <span className="kind">{KIND_LABEL[component.kind]}</span>
          {usedBy && usedBy.length > 0 && (
            <span className="used-by" title={`Used by ${usedBy.join(", ")}`}>
              used by {usedBy.length}
            </span>
          )}
          <span>{external ? "other repo" : planned && files === 0 ? "not built yet" : `${files} file${files === 1 ? "" : "s"}`}</span>
        </div>
      )}
      {!group && component.description && (
        <div className="component-desc" style={{ top: descriptionTop(component) }} title={component.description}>
          {component.description}
        </div>
      )}
      {inbound.map((p, i) => (
        <div key={p.name} className="port port-in" style={{ top: PORT_TOP + i * PORT_ROW }} title={`${p.name}: ${entryNoun(component.kind)} other components call`}>
          <Handle type="target" position={Position.Left} id={`port:${p.name}`} className="handle-port" />
          <span>{p.name}</span>
        </div>
      ))}
      {outbound.map((p, i) => (
        <div key={p.name} className="port port-out" style={{ top: PORT_TOP + i * PORT_ROW }} title={`${p.name}: outbound ${entryNoun(component.kind)}`}>
          <span>{p.name}</span>
          <Handle type="source" position={Position.Right} id={`port:${p.name}`} className="handle-port" />
        </div>
      ))}
    </div>
  );
}
