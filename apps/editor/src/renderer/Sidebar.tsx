import { useState, type DragEvent } from "react";
import type { Analysis, Box } from "@portolan/core";
import type { Selection } from "./App";

interface Props {
  analysis: Analysis;
  selection: Selection | undefined;
  onSelect(sel: Selection): void;
  onNewBox(): void;
  /** Box `id` was moved; select it under its new ID. */
  onMoved(id: string): void;
}

const DRAG_TYPE = "application/x-portolan-box";
const errorText = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

const MAX_UNCHARTED = 300;

export function Sidebar({ analysis, selection, onSelect, onNewBox, onMoved }: Props) {
  const [showUncharted, setShowUncharted] = useState(true);
  const [dragging, setDragging] = useState<string>();
  // Drop target: a box ID, "" for the top level, or undefined for none.
  const [over, setOver] = useState<string>();
  const [moveError, setMoveError] = useState<string>();

  // A box can't go inside itself or a box nested in it, nor where it already is.
  const canDrop = (target: string) => {
    if (!dragging) return false;
    if (target === dragging || target.startsWith(dragging + "/")) return false;
    const parent = boxes.find((b) => b.id === dragging)?.parent ?? "";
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
      window.portolan.moveBox(id, target || undefined).then(onMoved, (err) => setMoveError(errorText(err)));
    },
  });
  const { boxes } = analysis.chart;
  const errors = (id: string) => analysis.findings.some((f) => f.box === id && f.severity === "error");

  const tree = (parent: string | undefined, depth: number): JSX.Element[] =>
    boxes
      .filter((b: Box) => b.parent === parent)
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
          className={`tree-item ${selection?.kind === "box" && selection.id === b.id ? "active" : ""} ${over === b.id ? "drop-target" : ""} ${dragging === b.id ? "drag-source" : ""}`}
          style={{ paddingLeft: 12 + depth * 14 }}
          onClick={() => onSelect({ kind: "box", id: b.id })}
          title={b.id}
        >
          <span className={`dot ${errors(b.id) ? "dot-error" : "dot-ok"}`} />
          <span className="tree-label">{b.label}</span>
          {b.dragons && <span className="dragons-mark">⚠</span>}
          {b.status === "planned" && (
            <span className="planned-mark" title="Planned: not built yet">
              planned
            </span>
          )}
          <span className="count">{analysis.filesByBox[b.id]?.length ?? 0}</span>
        </button>,
        ...tree(b.id, depth + 1),
      ]);

  return (
    <aside className="sidebar">
      <div className={`section-title section-row ${over === "" ? "drop-target" : ""}`} {...dropProps("")}>
        <span>Boxes</span>
        <button className="icon-button" onClick={onNewBox} title="New box">
          +
        </button>
      </div>
      <nav className="tree">{tree(undefined, 0)}</nav>
      {dragging && <div className="drop-hint tree-hint">Drop on a box to nest it there, or on “Boxes” for the top level.</div>}
      {moveError && <div className="text-error tree-hint">{moveError}</div>}
      <button className="section-title section-toggle" onClick={() => setShowUncharted(!showUncharted)}>
        <span>{showUncharted ? "▾" : "▸"} Uncharted</span>
        <span className="count">{analysis.uncharted.length}</span>
      </button>
      {showUncharted && (
        <div className="uncharted">
          {analysis.uncharted.length === 0 && <div className="empty">Every file is charted.</div>}
          {analysis.uncharted.slice(0, MAX_UNCHARTED).map((f) => (
            <button
              key={f}
              className={`file ${selection?.kind === "file" && selection.file === f ? "active" : ""}`}
              onClick={() => onSelect({ kind: "file", file: f })}
              title={f}
            >
              {f}
            </button>
          ))}
          {analysis.uncharted.length > MAX_UNCHARTED && <div className="empty">… {analysis.uncharted.length - MAX_UNCHARTED} more</div>}
        </div>
      )}
    </aside>
  );
}
