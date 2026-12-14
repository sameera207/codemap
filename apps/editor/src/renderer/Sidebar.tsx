import { useEffect, useState, type DragEvent } from "react";
import type { Analysis, Component, Codebase } from "@codemap/core";
import { changeScope, codebaseColor, isExternal } from "./graph";
import type { Selection } from "./App";
import type { FileChange } from "../shared/state";
import { LiveChanges } from "./LiveChanges";

interface Props {
  analysis: Analysis;
  /** The Live changes list, newest first. */
  changes: FileChange[];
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

/** Name a new change: an ID (its file name) and a title. The design is written in the change file or by Claude. */
function NewChangeForm({ onCreated, onCancel }: { onCreated(id: string): void; onCancel(): void }) {
  const [title, setTitle] = useState("");
  const [id, setId] = useState("");
  const [idEdited, setIdEdited] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const slug = (t: string) =>
    t
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .split("-")
      .slice(0, 4)
      .join("-");
  useEffect(() => {
    if (!id) return setProblem(undefined);
    let live = true;
    void window.codemap.checkChangeId(id).then((p) => live && setProblem(p));
    return () => {
      live = false;
    };
  }, [id]);
  const save = async () => {
    if (!title.trim() || !id || problem || saving) return;
    setSaving(true);
    try {
      await window.codemap.createChange({ id, title });
      onCreated(id);
    } catch (e) {
      setError(errorText(e));
      setSaving(false);
    }
  };
  return (
    <div className="edit-form change-form" onKeyDown={(e) => (e.key === "Escape" ? onCancel() : e.key === "Enter" && void save())}>
      <input
        autoFocus
        placeholder="Title, e.g. Refunds for cancelled orders"
        value={title}
        onChange={(e) => {
          setTitle(e.target.value);
          if (!idEdited) setId(slug(e.target.value));
        }}
        disabled={saving}
      />
      <input
        placeholder="id"
        value={id}
        onChange={(e) => {
          setId(e.target.value);
          setIdEdited(true);
        }}
        disabled={saving}
      />
      <div className={problem || error ? "text-error field-note" : "field-note"}>{problem ?? error ?? "A design spanning components, before it's built."}</div>
      <div className="edit-actions">
        <button className="button button-small" onClick={() => void save()} disabled={!title.trim() || !id || !!problem || saving}>
          Create
        </button>
        <button className="button button-quiet button-small" onClick={onCancel} disabled={saving}>
          Cancel
        </button>
      </div>
    </div>
  );
}

export function Sidebar({ analysis, changes, selection, onSelect, onNewComponent, onMoved, onCodebase }: Props) {
  const [showUnmapped, setShowUnmapped] = useState(true);
  const [newChange, setNewChange] = useState(false);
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
      <LiveChanges analysis={analysis} changes={changes} selection={selection} onSelect={onSelect} />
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
        <span>Changes</span>
        <button className="icon-button" onClick={() => setNewChange(true)} title="New change: a design spanning components, before it's built">
          +
        </button>
      </div>
      {newChange && (
        <NewChangeForm
          onCancel={() => setNewChange(false)}
          onCreated={(id) => {
            setNewChange(false);
            onSelect({ kind: "change", id });
          }}
        />
      )}
      <div className="change-list">
        {analysis.map.changes.length === 0 && !newChange && <div className="empty">No changes. Design work that spans components as a change; your planner slices it into work.</div>}
        {analysis.map.changes.map((c) => (
          <button
            key={c.id}
            className={`tree-item ${selection?.kind === "change" && selection.id === c.id ? "active" : ""}`}
            onClick={() => onSelect({ kind: "change", id: c.id })}
            title={c.file}
          >
            <span className="tree-label">{c.title}</span>
            <span className="count">{changeScope(components, analysis.map.lines, c.id).goals.length}</span>
          </button>
        ))}
      </div>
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
