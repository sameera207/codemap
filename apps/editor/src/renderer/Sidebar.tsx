import { useEffect, useMemo, useState, type DragEvent } from "react";
import type { Analysis, Component, Codebase } from "@codemap/core";
import { changeScope, codebaseColor, isExternal } from "./graph";
import type { Selection } from "./App";
import type { FileChange } from "../shared/state";
import { LiveChanges } from "./LiveChanges";
import { containerById, nodeLabel, SYSTEM, systemTree, treePath, unmappedIn, type TreeNode, type View } from "./views";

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
  /** Open Settings → Repos. */
  onManageRepos(): void;
  /** The view on the canvas: the tree expands to its focus and highlights it. */
  view: View;
  /** Go to a view, selecting a node there. */
  onNavigate(view: View, select?: string): void;
  /** Open a container in place on the system canvas (or select it when it's already open). */
  onOpenContainer(id: string): void;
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

/** Indent per tree level (C4 levels spec: 18 px). */
const INDENT = 18;
const rowKey = (n: TreeNode) => `${n.kind}:${n.id}`;

export function Sidebar({ analysis, changes, selection, onSelect, onNewComponent, onMoved, onCodebase, onManageRepos, view, onNavigate, onOpenContainer }: Props) {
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
    if (target === parent) return false;
    // Nesting stops one level below a component (D26): containers aren't a level.
    const depth = components.filter((b) => (b.id === target || target.startsWith(b.id + "/")) && !b.container).length;
    const below = components.some((b) => b.id.startsWith(dragging + "/") && !b.container) ? 1 : 0;
    return !target || depth + below <= 1;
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

  const systemNodes = useMemo(() => systemTree(analysis), [analysis]);
  // Rows shown open. Codebases and containers start open; the path to the current view and the selection always is.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(systemNodes.flatMap((n) => [rowKey(n), ...n.children.filter((c) => c.kind === "container").map(rowKey)])));
  const focusId = view.level === 3 ? view.focus : undefined;
  const selectedId = selection?.kind === "component" || selection?.kind === "container" ? selection.id : undefined;
  useEffect(() => {
    const path = [...(focusId ? treePath(systemNodes, focusId) : []), ...(selectedId ? treePath(systemNodes, selectedId).slice(0, -1) : [])];
    if (path.some((k) => !open.has(k))) setOpen((o) => new Set([...o, ...path]));
  }, [focusId, selectedId, systemNodes]);
  const toggle = (key: string) =>
    setOpen((o) => {
      const next = new Set(o);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  // Where dropping a component on a row moves it: inside a component or virtual container, or to the top level.
  const dropTarget = (n: TreeNode) => (n.kind === "component" || (n.kind === "container" && !n.id.includes(":")) ? n.id : "");

  const click = (n: TreeNode) => {
    if (n.kind === "codebase") {
      // A codebase goes to L2 with its first container selected.
      const first = analysis.containers.find((c) => c.codebase === n.id);
      return onNavigate(SYSTEM, first?.id);
    }
    if (n.kind === "container") return onOpenContainer(n.id);
    onSelect({ kind: "component", id: n.id });
  };

  const rows = (nodes: TreeNode[], depth: number): JSX.Element[] =>
    nodes.flatMap((n) => {
      const key = rowKey(n);
      const component = n.kind === "component" ? components.find((b) => b.id === n.id) : undefined;
      const container = n.kind === "container" ? containerById(analysis, n.id) : undefined;
      const isOpen = open.has(key);
      const current = n.id === focusId && n.kind !== "codebase";
      const active = n.id === selectedId && n.kind !== "codebase";
      const target = dropTarget(n);
      const codebase = n.kind === "codebase" ? analysis.map.codebases.find((c) => c.id === n.id) : undefined;
      const row = (
        <div
          key={key}
          role="treeitem"
          aria-expanded={n.children.length ? isOpen : undefined}
          aria-current={current ? "location" : undefined}
          tabIndex={0}
          draggable={!!component}
          onDragStart={(e) => {
            if (!component) return;
            e.dataTransfer.setData(DRAG_TYPE, n.id);
            e.dataTransfer.effectAllowed = "move";
            setDragging(n.id);
            setMoveError(undefined);
          }}
          onDragEnd={() => {
            setDragging(undefined);
            setOver(undefined);
          }}
          {...dropProps(target)}
          className={["tree-item", `tree-${n.kind}`, active ? "active" : "", current ? "current" : "", over === target && n.kind !== "codebase" && target ? "drop-target" : "", dragging === n.id ? "drag-source" : ""].filter(Boolean).join(" ")}
          style={{ paddingLeft: 12 + depth * INDENT }}
          onClick={() => click(n)}
          onKeyDown={(e) => {
            if (e.key === "Enter") click(n);
            else if (e.key === "ArrowRight" && n.children.length && !isOpen) toggle(key);
            else if (e.key === "ArrowLeft" && isOpen) toggle(key);
            else return;
            e.preventDefault();
          }}
          title={n.kind === "codebase" ? n.label : n.id}
        >
          {n.children.length ? (
            <button
              className={`tree-chevron${isOpen ? " open" : ""}`}
              aria-label={isOpen ? "Collapse" : "Expand"}
              tabIndex={-1}
              onClick={(e) => {
                e.stopPropagation();
                toggle(key);
              }}
            >
              ›
            </button>
          ) : (
            <span className="tree-chevron-space" />
          )}
          {n.kind === "codebase" && <span className="codebase-mark tree-mark" style={{ background: codebase && !codebase.home ? codebaseColor(analysis.map.codebases, codebase.id) : "var(--muted)" }} />}
          {n.kind === "container" && <i className="icon-container" aria-label="virtual container" />}
          {component && <span className={`dot ${errors(n.id) ? "dot-error" : "dot-ok"}`} />}
          <span className={`tree-label${container?.ungrouped ? " tree-ungrouped" : ""}`}>{n.label}</span>
          {component?.dragons && <span className="dragons-mark">⚠</span>}
          {component?.status === "planned" && (
            <span className="planned-mark" title="Planned: not built yet">
              planned
            </span>
          )}
          {codebase?.home || n.id === "." ? <span className="count">this repo</span> : null}
          <span className="count">{component ? (analysis.filesByComponent[n.id]?.length ?? 0) : container ? container.files : ""}</span>
        </div>
      );
      return [row, ...(isOpen ? rows(n.children, depth + 1) : [])];
    });

  // Unmapped is scoped to the view's focus at L3, and to the whole system at L2.
  const unmapped = unmappedIn(analysis, view);
  const scopeLabel = view.level === 3 && unmapped !== analysis.unmapped ? nodeLabel(analysis, view.focus) : undefined;

  return (
    <aside className="sidebar">
      <LiveChanges analysis={analysis} changes={changes} selection={selection} onSelect={onSelect} />
      <div className={`section-title section-row ${over === "" ? "drop-target" : ""}`} {...dropProps("")}>
        <span>System</span>
        <button className="icon-button" onClick={onNewComponent} title={view.level === 2 ? "New component, container or repo" : "New component"}>
          +
        </button>
      </div>
      <nav className="tree" role="tree" aria-label="System">
        {rows(systemNodes, 0)}
      </nav>
      {dragging && <div className="drop-hint tree-hint">Drop on a component or container to move it inside, or on “System” for the top level.</div>}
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
          <button
            key={c.id}
            className="tree-item"
            // A codebase only the workspace shows has nothing in this map to edit: Settings → Repos manages it.
            onClick={() => (c.workspace?.viewOnly ? onManageRepos() : onCodebase(c))}
            title={[c.repo, c.workspace?.root ?? c.resolvedPath, c.workspace?.version].filter(Boolean).join("\n") || c.id}
          >
            <span className="codebase-mark" style={{ background: c.home ? "var(--muted)" : codebaseColor(analysis.map.codebases, c.id) }} />
            <span className="tree-label">{c.name}</span>
            {c.home && <span className="planned-mark">this repo</span>}
            {c.workspace && <span className="count">{c.workspace.status === "planned" ? "planned" : c.workspace.version?.split(" · ")[0]}</span>}
            {!c.home && !c.found && !c.workspace && (
              <span className="count" title={c.resolvedPath ? `${c.resolvedPath} doesn't exist on this machine` : "No local checkout set for this machine"}>
                not here
              </span>
            )}
            <span className="count">{analysis.map.components.filter((b) => b.codebase === c.id).length}</span>
          </button>
        ))}
        <button className="link manage-repos" onClick={onManageRepos}>
          {analysis.workspace ? `Manage repos in ${analysis.workspace.name}…` : "Manage repos…"}
        </button>
      </div>
      <button className="section-title section-toggle" onClick={() => setShowUnmapped(!showUnmapped)}>
        <span>
          {showUnmapped ? "▾" : "▸"} Unmapped{scopeLabel ? ` in ${scopeLabel}` : ""}
        </span>
        <span className="count">{unmapped.length}</span>
      </button>
      {showUnmapped && (
        <div className="unmapped">
          {unmapped.length === 0 && <div className="empty">{scopeLabel ? `Every file here is mapped.` : "Every file is mapped."}</div>}
          {unmapped.slice(0, MAX_UNMAPPED).map((f) => (
            <button
              key={f}
              className={`file ${selection?.kind === "file" && selection.file === f ? "active" : ""}`}
              onClick={() => onSelect({ kind: "file", file: f })}
              title={f}
            >
              {f}
            </button>
          ))}
          {unmapped.length > MAX_UNMAPPED && <div className="empty">… {unmapped.length - MAX_UNMAPPED} more</div>}
        </div>
      )}
    </aside>
  );
}
