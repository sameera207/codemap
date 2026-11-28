import type React from "react";
import { Handle, Position, type NodeProps, type Node } from "@xyflow/react";
import { descriptionTop, type BoxNodeData } from "./graph";

export const KIND_LABEL: Record<string, string> = {
  component: "component",
  http_api: "http api",
  database: "database",
  queue: "queue",
  external: "external",
  library: "library",
  job: "job",
};

const PORT_TOP = 52;
const PORT_ROW = 20;

export function BoxNode({ data, selected }: NodeProps<Node<BoxNodeData>>) {
  const { box, files, errors, warnings, group, codebase, external } = data;
  const inbound = box.ports.filter((p) => p.direction === "inbound");
  const outbound = box.ports.filter((p) => p.direction === "outbound");
  const planned = box.status === "planned";
  const classes = ["box", `kind-${box.kind}`, planned ? "planned" : "", codebase ? "external-codebase" : "", group ? "group" : "", box.dragons ? "dragons" : "", errors ? "has-errors" : "", selected ? "selected" : ""];

  return (
    <div className={classes.filter(Boolean).join(" ")} style={codebase ? ({ "--codebase": codebase.color } as React.CSSProperties) : undefined}>
      <Handle type="target" position={Position.Left} id="in" className="handle-default" style={{ top: 26 }} />
      <Handle type="source" position={Position.Right} id="out" className="handle-default" style={{ top: 26 }} />
      <div className="box-head">
        <span className="box-label" title={box.description}>
          {box.label}
        </span>
        {codebase && (
          <span className="codebase-badge" title={`Code lives in the ${codebase.name} codebase`}>
            {codebase.name}
          </span>
        )}
        {planned && (
          <span className="planned-badge" title={box.goal ?? "Planned: not built yet"}>
            planned
          </span>
        )}
        {box.dragons && (
          <span className="dragons-mark" title="Here be dragons">
            ⚠
          </span>
        )}
        {errors > 0 && <span className="badge badge-error">{errors}</span>}
        {warnings > 0 && <span className="badge badge-warning">{warnings}</span>}
      </div>
      {!group && (
        <div className="box-meta">
          <span className="kind">{KIND_LABEL[box.kind]}</span>
          <span>{external ? "other repo" : planned && files === 0 ? "not built yet" : `${files} file${files === 1 ? "" : "s"}`}</span>
        </div>
      )}
      {!group && box.description && (
        <div className="box-desc" style={{ top: descriptionTop(box) }} title={box.description}>
          {box.description}
        </div>
      )}
      {inbound.map((p, i) => (
        <div key={p.name} className="port port-in" style={{ top: PORT_TOP + i * PORT_ROW }}>
          <Handle type="target" position={Position.Left} id={`port:${p.name}`} className="handle-port" />
          <span>{p.name}</span>
        </div>
      ))}
      {outbound.map((p, i) => (
        <div key={p.name} className="port port-out" style={{ top: PORT_TOP + i * PORT_ROW }}>
          <span>{p.name}</span>
          <Handle type="source" position={Position.Right} id={`port:${p.name}`} className="handle-port" />
        </div>
      ))}
    </div>
  );
}
