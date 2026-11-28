import { useEffect, useMemo, useState, type DragEvent, type KeyboardEvent } from "react";
import type { CoverPreview } from "@codemap/core";
import type { CoverResult } from "../shared/state";

interface Props {
  covers: string[];
  onChange(covers: string[]): void;
  /** The component being edited or created, so files it (or a parent/child) already owns don't count as overlaps. */
  componentId?: string;
  /** Unmapped files, offered as one-click suggestions. */
  unmapped: string[];
  disabled?: boolean;
  /** Component ID → label, for naming components in the preview. */
  labels?: Record<string, string>;
  /** Offered when every overlap is with one component: nest the component being created inside it instead. */
  onNestInside?(id: string): void;
  /** Name of the other codebase the component lives in: covers are paths there, so there's no preview or picker. */
  external?: string;
}

const PREVIEW_DEBOUNCE_MS = 200;
const MAX_LISTED = 200;

const errorText = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

/** Unmapped files grouped by folder, most files first. */
function groupByFolder(files: string[]): { folder: string; files: string[] }[] {
  const groups = new Map<string, string[]>();
  for (const f of files) {
    const i = f.lastIndexOf("/");
    const folder = i < 0 ? "" : f.slice(0, i);
    groups.set(folder, [...(groups.get(folder) ?? []), f]);
  }
  return [...groups].map(([folder, fs]) => ({ folder, files: fs })).sort((a, b) => b.files.length - a.files.length || a.folder.localeCompare(b.folder));
}

/**
 * Edit a component's `covers`: type a glob or path, pick files and folders, drop them from Finder, or
 * take unmapped files. Shows a live preview of what the component would own and any overlaps.
 */
export function CoversEditor({ covers, onChange, componentId, unmapped, disabled, labels = {}, onNestInside, external }: Props) {
  const [draft, setDraft] = useState("");
  const [preview, setPreview] = useState<CoverPreview>();
  const [errors, setErrors] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const [filter, setFilter] = useState("");

  useEffect(() => {
    if (external) return setPreview(undefined);
    let live = true;
    const t = setTimeout(() => {
      window.codemap
        .previewCovers(covers, componentId)
        .then((p) => live && setPreview(p))
        .catch((e) => live && setErrors([errorText(e)]));
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [covers.join("\n"), componentId, external]);

  const add = (more: string[]) => {
    const next = [...covers];
    for (const c of more.map((m) => m.trim()).filter(Boolean)) if (!next.includes(c)) next.push(c);
    onChange(next);
  };
  const take = (r: CoverResult) => {
    add(r.covers);
    setErrors(r.errors);
  };
  const addDraft = () => {
    if (!draft.trim()) return;
    add([draft]);
    setDraft("");
    setErrors([]);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      addDraft();
    }
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (disabled || external) return;
    const files = [...e.dataTransfer.files];
    if (files.length) void window.codemap.dropCovers(files).then(take, (err) => setErrors([errorText(err)]));
  };

  const count = (glob: string) => preview?.covers.find((c) => c.glob === glob)?.count;
  // Suggest only unmapped files the current covers don't already take.
  const taken = new Set(preview?.files ?? []);
  const groups = useMemo(
    () => groupByFolder(unmapped.filter((f) => !taken.has(f) && f.toLowerCase().includes(filter.toLowerCase()))),
    [unmapped, preview, filter],
  );
  const conflictOwners = [...new Set(preview?.conflicts.map((c) => c.owner) ?? [])];
  const movedFrom = [...new Set(preview?.moved.map((m) => m.from) ?? [])];
  const name = (id: string) => labels[id] ?? id;

  return (
    <div
      className={`covers-editor ${dragging ? "dragging" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        if (!disabled) setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={onDrop}
    >
      <ul className="covers covers-edit">
        {covers.length === 0 && <li className="empty">No covers yet. A component without covers only groups nested components.</li>}
        {covers.map((c) => (
          <li key={c} className={count(c) === 0 ? "stale" : ""}>
            <code>{c}</code>
            {!external && <span className="count">{count(c) === undefined ? "…" : c.startsWith("!") ? `excludes ${count(c)}` : count(c)}</span>}
            <button className="icon-button" title="Remove" onClick={() => onChange(covers.filter((x) => x !== c))} disabled={disabled}>
              ✕
            </button>
          </li>
        ))}
      </ul>

      <div className="cover-add">
        <input
          value={draft}
          placeholder="Glob or path, e.g. src/billing/** or !**/*.test.ts"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKey}
          disabled={disabled}
        />
        <button className="button button-quiet" onClick={addDraft} disabled={disabled || !draft.trim()}>
          Add
        </button>
      </div>
      {external ? (
        <div className="field-note">
          Paths in the <b>{external}</b> repo, relative to its root. Codemap doesn't check that repo from here yet, so there's no file preview.
        </div>
      ) : (
      <div className="cover-actions">
        <button className="button button-quiet" onClick={() => void window.codemap.pickCovers().then(take, (e) => setErrors([errorText(e)]))} disabled={disabled}>
          Choose files or folders…
        </button>
        <span className="drop-hint">or drop from Finder</span>
      </div>
      )}
      {errors.length > 0 && (
        <ul className="cover-errors">
          {errors.map((e) => (
            <li key={e} className="text-error">
              {e}
            </li>
          ))}
        </ul>
      )}

      {preview && (
        <div className="cover-summary">
          Owns <b>{preview.files.length}</b> file{preview.files.length === 1 ? "" : "s"}
          {preview.newlyMapped > 0 && <> · {preview.newlyMapped} newly mapped</>}
          {preview.moved.length > 0 && (
            <div className="text-move">
              ↳ {preview.moved.length} file{preview.moved.length === 1 ? "" : "s"} move{preview.moved.length === 1 ? "s" : ""} here from{" "}
              {movedFrom.map(name).join(", ")}: a nested component takes its files from the component around it.
            </div>
          )}
          {preview.conflicts.length > 0 && (
            <div className="text-warning">
              ⚠ {preview.conflicts.length} file{preview.conflicts.length === 1 ? " is" : "s are"} already owned by{" "}
              {conflictOwners.map(name).join(", ")} and would overlap.{" "}
              {onNestInside && conflictOwners.length === 1 ? (
                <>
                  To move {preview.conflicts.length === 1 ? "it" : "them"} into this component instead,{" "}
                  <button className="link" onClick={() => onNestInside(conflictOwners[0])} disabled={disabled}>
                    nest this component inside {name(conflictOwners[0])}
                  </button>
                  .
                </>
              ) : (
                <>
                  Narrow the covers, or add a <code>!negation</code>
                  {conflictOwners.length === 1 ? <> or nest this component inside {name(conflictOwners[0])}</> : null}.
                </>
              )}
            </div>
          )}
          {preview.files.length > 0 && (
            <details className="cover-files">
              <summary>Show files</summary>
              <ul className="file-list">
                {preview.files.slice(0, MAX_LISTED).map((f) => {
                  const conflict = preview.conflicts.find((c) => c.file === f);
                  const move = preview.moved.find((m) => m.file === f);
                  return (
                    <li
                      key={f}
                      className={conflict ? "text-warning" : move ? "text-move" : ""}
                      title={conflict ? `owned by ${name(conflict.owner)}` : move ? `moves from ${name(move.from)}` : undefined}
                    >
                      {f}
                    </li>
                  );
                })}
                {preview.files.length > MAX_LISTED && <li className="empty">… {preview.files.length - MAX_LISTED} more</li>}
              </ul>
            </details>
          )}
        </div>
      )}

      {!external && unmapped.length > 0 && (
        <details className="cover-suggest">
          <summary>Take from unmapped ({unmapped.length - unmapped.filter((f) => taken.has(f)).length})</summary>
          <input className="suggest-filter" value={filter} placeholder="Filter" onChange={(e) => setFilter(e.target.value)} />
          <ul>
            {groups.slice(0, 50).map((g) => (
              <li key={g.folder}>
                <div className="suggest-folder">
                  <code>{g.folder || "(repo root)"}/</code>
                  <span className="count">{g.files.length}</span>
                  {g.folder && (
                    <button className="link" onClick={() => add([`${g.folder}/**`])} disabled={disabled} title={`Add ${g.folder}/**`}>
                      + folder
                    </button>
                  )}
                </div>
                <ul className="suggest-files">
                  {g.files.slice(0, 20).map((f) => (
                    <li key={f}>
                      <button className="link" onClick={() => add([f])} disabled={disabled}>
                        + {f.slice(g.folder ? g.folder.length + 1 : 0)}
                      </button>
                    </li>
                  ))}
                  {g.files.length > 20 && <li className="empty">… {g.files.length - 20} more</li>}
                </ul>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
