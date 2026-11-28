import { useState, type DragEvent } from "react";
import type { Analysis, Component, Codebase } from "@codemap/core";
import { codebaseColor, isExternal } from "./graph";
import type { Selection } from "./App";

interface Props {
  analysis: Analysis;
  selection: Selection | undefined;
  onSelect(sel: Selection): void;
  onNewComponent(): void;
  /** Component `id` was moved; select it under its new ID. */
  onMoved(id: string): void;
  /** Open the codebase dialog: edit `codebase`, or add one when undefined. */
  onCodebase(codebase?: Codebase): void;
}

const DRAG_TYPE = "application/x-codemap-component";
const errorText = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

const MAX_UNMAPPED = 300;

export function Sidebar({ analysis, selection, onSelect, onNewComponent, onMoved, onCodebase }: Props) {
  const [showUnmapped, setShowUnmapped] = useState(true);
  const [dragging, setDragging] = useState<string>();
  // Drop target: a component ID, "" for the top level, or undefined for none.
  const [over, setOver] = useState<string>();
  const [moveError, setMoveError] = useState<string>();

  // A component can't go inside itself or a component nested in it, nor where it already is.
  const canDrop = (target: string) => {
    if (!dragging) return false;
    if (target === dragging || target.startsWith(dragging + "/")) return false;
    const parent = components.find((b) => b.id === dragging)?.parent ?? "";
    return target !== parent;
  };
  const dropProps = (target: string) => ({
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes(DRAG_TYPE) || !canDrop(target)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "move";
      setOver(target);
    },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((o) => (o === target ? undefined : o));
    },
    onDrop: (e: DragEvent) => {
      const id = e.dataTransfer.getData(DRAG_TYPE);
      setOver(undefined);
      setDragging(undefined);
      if (!id || !canDrop(target)) return;
      e.preventDefault();
      e.stopPropagation();
      setMoveError(undefined);
      window.codemap.moveComponent(id, target || undefined).then(onMoved, (err) => setMoveError(errorText(err)));
    },
  });
  const { components } = analysis.map;
  const errors = (id: string) => analysis.findings.some((f) => f.component === id && f.severity === "error");

  const tree = (parent: string | undefined, depth: number): JSX.Element[] =>
    components
      .filter((b: Component) => b.parent === parent)
      .flatMap((b) => [
        <button
          key={b.id}
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData(DRAG_TYPE, b.id);
            e.dataTransfer.effectAllowed = "move";
            setDragging(b.id);
            setMoveError(undefined);
          }}
          onDragEnd={() => {
            setDragging(undefined);
            setOver(undefined);
          }}
          {...dropProps(b.id)}
          className={`tree-item ${selection?.kind === "component" && selection.id === b.id ? "active" : ""} ${over === b.id ? "drop-target" : ""} ${dragging === b.id ? "drag-source" : ""}`}
          style={{ paddingLeft: 12 + depth * 14 }}
          onClick={() => onSelect({ kind: "component", id: b.id })}
          title={b.id}
        >
          <span className={`dot ${errors(b.id) ? "dot-error" : "dot-ok"}`} />
          <span className="tree-label">{b.label}</span>
          {!b.parent && isExternal(analysis.map.codebases, b) && (
            <span className="codebase-mark" style={{ background: codebaseColor(analysis.map.codebases, b.codebase) }} title={`In ${analysis.map.codebases.find((c) => c.id === b.codebase)?.name}`} />
          )}
          {b.dragons && <span className="dragons-mark">⚠</span>}
          {b.status === "planned" && (
            <span className="planned-mark" title="Planned: not built yet">
              planned
            </span>
          )}
          <span className="count">{analysis.filesByComponent[b.id]?.length ?? 0}</span>
        </button>,
        ...tree(b.id, depth + 1),
      ]);

  return (
    <aside className="sidebar">
      <div className={`section-title section-row ${over === "" ? "drop-target" : ""}`} {...dropProps("")}>
        <span>Components</span>
        <button className="icon-button" onClick={onNewComponent} title="New component">
          +
        </button>
      </div>
      <nav className="tree">{tree(undefined, 0)}</nav>
      {dragging && <div className="drop-hint tree-hint">Drop on a component to nest it there, or on “Components” for the top level.</div>}
      {moveError && <div className="text-error tree-hint">{moveError}</div>}
      <div className="section-title section-row">
        <span>Codebases</span>
        <button className="icon-button" onClick={() => onCodebase()} title="Add a codebase (a repo components can live in)">
          +
        </button>
      </div>
      <div className="codebase-list">
        {analysis.map.codebases.length === 0 && <div className="empty">All components are in this repo. Add a codebase to map components in other repos.</div>}
        {analysis.map.codebases.map((c) => (
          <button key={c.id} className="tree-item" onClick={() => onCodebase(c)} title={[c.repo, c.resolvedPath].filter(Boolean).join("\n") || c.id}>
            <span className="codebase-mark" style={{ background: c.home ? "var(--muted)" : codebaseColor(analysis.map.codebases, c.id) }} />
            <span className="tree-label">{c.name}</span>
            {c.home && <span className="planned-mark">this repo</span>}
            {!c.home && !c.found && (
              <span className="count" title={c.resolvedPath ? `${c.resolvedPath} doesn't exist on this machine` : "No local checkout set for this machine"}>
                not here
              </span>
            )}
            <span className="count">{analysis.map.components.filter((b) => b.codebase === c.id).length}</span>
          </button>
        ))}
      </div>
      <button className="section-title section-toggle" onClick={() => setShowUnmapped(!showUnmapped)}>
        <span>{showUnmapped ? "▾" : "▸"} Unmapped</span>
        <span className="count">{analysis.unmapped.length}</span>
      </button>
      {showUnmapped && (
        <div className="unmapped">
          {analysis.unmapped.length === 0 && <div className="empty">Every file is mapped.</div>}
          {analysis.unmapped.slice(0, MAX_UNMAPPED).map((f) => (
            <button
              key={f}
              className={`file ${selection?.kind === "file" && selection.file === f ? "active" : ""}`}
              onClick={() => onSelect({ kind: "file", file: f })}
              title={f}
            >
              {f}
            </button>
          ))}
          {analysis.unmapped.length > MAX_UNMAPPED && <div className="empty">… {analysis.unmapped.length - MAX_UNMAPPED} more</div>}
        </div>
      )}
    </aside>
  );
}
