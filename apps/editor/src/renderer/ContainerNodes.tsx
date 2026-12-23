import type React from "react";
import { createContext, useContext } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { SIDES } from "./graph";
import type { ContainerNodeData, FrameNodeData } from "./systemGraph";
import { ResizeGrips } from "./ComponentNode";

const POSITION = { top: Position.Top, right: Position.Right, bottom: Position.Bottom, left: Position.Left } as const;

/** Actions the L2 cards offer: the next step on a new map (adding a codebase), and opening a container in place. */
export const SystemActionsContext = createContext<{ addCodebase(): void; toggleOpen(id: string): void; manageRepos(): void }>({ addCodebase() {}, toggleOpen() {}, manageRepos() {} });

/** `connectable`: the container is a component itself, so connections can be dragged from and to it. */
function Anchors({ connectable }: { connectable: boolean }) {
  const main = connectable ? { className: "handle-default", style: { top: 26 } } : { className: "handle-anchor", isConnectable: false };
  return (
    <>
      <Handle type="target" position={Position.Left} id="in" {...main} />
      <Handle type="source" position={Position.Right} id="out" {...main} />
      {SIDES.map((s) => (
        <Handle key={`in-${s}`} type="target" position={POSITION[s]} id={`in-${s}`} className="handle-anchor" isConnectable={false} />
      ))}
      {SIDES.map((s) => (
        <Handle key={`out-${s}`} type="source" position={POSITION[s]} id={`out-${s}`} className="handle-anchor" isConnectable={false} />
      ))}
    </>
  );
}

/**
 * An L2 container card: dashed for a virtual container, solid in its codebase colour for a deployed one. Open
 * (expanded in place), it is a frame with its header on top and its components drawn inside it.
 */
export function ContainerNode({ id, data, selected }: NodeProps<Node<ContainerNodeData>>) {
  const { container, meta, codebase, starting, open, minSize, repo } = data;
  const actions = useContext(SystemActionsContext);
  // Ungrouped and whole codebases aren't components: a line can't start or end on them.
  const connectable = container.virtual && !container.ungrouped;
  const classes = ["container-card", container.virtual ? "container-virtual" : "container-deployed", container.ungrouped ? "container-ungrouped" : "", container.errors ? "has-errors" : "", open ? "container-open" : "", selected ? "selected" : "", repo?.status === "planned" ? "container-planned" : ""];
  const chevron = (
    <button
      className="container-toggle nodrag"
      aria-label={`${open ? "Close" : "Open"} ${container.label}`}
      aria-expanded={!!open}
      title={open ? "Close (double-click)" : "Show its components here (double-click)"}
      onClick={(e) => {
        e.stopPropagation();
        actions.toggleOpen(container.id);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {open ? "▾" : "▸"}
    </button>
  );
  if (open) {
    return (
      <div className={classes.filter(Boolean).join(" ")} style={codebase?.color ? ({ "--codebase": codebase.color } as React.CSSProperties) : undefined}>
        <Anchors connectable={connectable} />
        <div className="container-open-head">
          {chevron}
          {container.virtual && <i className="icon-container" aria-label="virtual container" />}
          <span className="component-label">{container.label}</span>
          {container.errors > 0 && <span className="badge badge-error">{container.errors}</span>}
          {container.warnings > 0 && <span className="badge badge-warning">{container.warnings}</span>}
          {codebase && <span className="codebase-badge container-codebase">{codebase.name}</span>}
          <span className="container-meta">{meta}</span>
        </div>
      </div>
    );
  }
  return (
    <div className={classes.filter(Boolean).join(" ")} style={codebase?.color ? ({ "--codebase": codebase.color } as React.CSSProperties) : undefined} title="Double-click to show its components here">
      <Anchors connectable={connectable} />
      {selected && minSize && <ResizeGrips id={id} min={minSize} />}
      <div className="component-head">
        {chevron}
        {container.virtual && <i className="icon-container" aria-label="virtual container" />}
        <span className="component-label">{container.label}</span>
        {container.errors > 0 && <span className="badge badge-error">{container.errors}</span>}
        {container.warnings > 0 && <span className="badge badge-warning">{container.warnings}</span>}
      </div>
      {codebase && (
        <div className="container-badge-row">
          <span className="codebase-badge container-codebase">{codebase.name}</span>
        </div>
      )}
      <div className="container-meta">{meta}</div>
      {repo && !repo.readable && (
        <div className="container-next">
          {repo.status !== "no-map" && (
            <button
              className="link nodrag"
              onClick={(e) => {
                e.stopPropagation();
                void window.codemap.locateRepo(repo.id);
              }}
            >
              Locate…
            </button>
          )}
          {repo.canClone && repo.status !== "no-map" && (
            <button
              className="link nodrag"
              onClick={(e) => {
                e.stopPropagation();
                void window.codemap.cloneRepo(repo.id);
              }}
            >
              Clone…
            </button>
          )}
          {repo.status === "remote-only" && (
            <button
              className="link nodrag"
              onClick={(e) => {
                e.stopPropagation();
                void window.codemap.fetchWorkspace([repo.id]);
              }}
            >
              Fetch its map
            </button>
          )}
          {repo.status === "no-map" && (
            <button
              className="link nodrag"
              onClick={(e) => {
                e.stopPropagation();
                actions.manageRepos();
              }}
            >
              Set up a map…
            </button>
          )}
        </div>
      )}
      {starting && (
        <div className="container-next">
          <button
            className="link nodrag"
            onClick={(e) => {
              e.stopPropagation();
              actions.addCodebase();
            }}
          >
            + Add a repo
          </button>
        </div>
      )}
    </div>
  );
}

/** A carved codebase at L2: a frame in the codebase colour holding its virtual containers. */
export function FrameNode({ data }: NodeProps<Node<FrameNodeData>>) {
  return (
    <div className="frame" style={data.color ? ({ "--codebase": data.color } as React.CSSProperties) : undefined}>
      <div className="frame-head">
        <span className="frame-name">{data.name}</span>
        <span className="codebase-badge frame-where">{data.where}</span>
        <span className="frame-meta">{data.meta}</span>
      </div>
    </div>
  );
}
