import { useEffect, useRef, useState } from "react";
import type { Analysis, Codebase } from "@codemap/core";
import { slug } from "./NewComponentDialog";

interface Props {
  analysis: Analysis;
  /** The codebase to edit; undefined adds a new one. */
  codebase?: Codebase;
  onClose(): void;
}

const errorText = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

/**
 * Add or edit a codebase: a name and git URL (shared, in system.md) and where it's checked out on
 * this machine (in .codemap/local.yaml, not committed). The ID is fixed once created, like a component's.
 */
export function CodebaseDialog({ analysis, codebase, onClose }: Props) {
  const editing = !!codebase;
  const [name, setName] = useState(codebase?.name ?? "");
  const [id, setId] = useState(codebase?.id ?? "");
  const [idEdited, setIdEdited] = useState(editing);
  const [repo, setRepo] = useState(codebase?.repo ?? "");
  const [localPath, setLocalPath] = useState(codebase?.localPath ?? "");
  const [idProblem, setIdProblem] = useState<string>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => nameRef.current?.focus(), []);
  useEffect(() => {
    if (!idEdited) setId(slug(name));
  }, [name, idEdited]);
  useEffect(() => {
    if (editing || !id) return setIdProblem(undefined);
    let live = true;
    void window.codemap.checkCodebaseId(id).then((p) => live && setIdProblem(p));
    return () => {
      live = false;
    };
  }, [id, editing]);

  const users = codebase ? analysis.map.components.filter((b) => b.codebase === codebase.id) : [];
  const canSave = !!name.trim() && !!id && !idProblem && !saving;

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(undefined);
    try {
      await window.codemap.saveCodebase({ id, name, repo, localPath });
      onClose();
    } catch (e) {
      setError(errorText(e));
      setSaving(false);
    }
  };
  const remove = async () => {
    if (!codebase) return;
    setSaving(true);
    setError(undefined);
    try {
      await window.codemap.removeCodebase(codebase.id);
      onClose();
    } catch (e) {
      setError(errorText(e));
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !saving && onClose()}>
      <div
        className="modal modal-narrow"
        role="dialog"
        aria-label={editing ? "Edit codebase" : "New codebase"}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !saving) onClose();
          if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") void save();
        }}
      >
        <header className="modal-head">
          <div className="inspector-title">{editing ? codebase.name : "New codebase"}</div>
          <button className="icon-button" onClick={onClose} disabled={saving} title="Close">
            ✕
          </button>
        </header>
        <div className="modal-body">
          <div className="edit-form">
            <label htmlFor="cb-name">Name</label>
            <input id="cb-name" ref={nameRef} value={name} placeholder="e.g. Billing service" onChange={(e) => setName(e.target.value)} disabled={saving} />
            <label htmlFor="cb-id">ID</label>
            <input
              id="cb-id"
              value={id}
              onChange={(e) => {
                setId(e.target.value);
                setIdEdited(true);
              }}
              disabled={saving || editing}
            />
            <div className={idProblem ? "text-error field-note" : "field-note"}>
              {idProblem ?? (editing ? "Components refer to it by this ID, so it doesn't change." : "Components refer to it by this ID (their `codebase:` field).")}
            </div>
            <label htmlFor="cb-repo">Repo</label>
            <input id="cb-repo" value={repo} placeholder="git@github.com:acme/billing.git" onChange={(e) => setRepo(e.target.value)} disabled={saving} />
            <div className="field-note">The git URL. It's saved in the map, so everyone who uses it sees it.</div>
            <label htmlFor="cb-path">Checked out at</label>
            <div className="cover-add">
              <input id="cb-path" value={localPath} placeholder="../billing (optional)" onChange={(e) => setLocalPath(e.target.value)} disabled={saving} />
              <button
                className="button button-quiet"
                onClick={() => void window.codemap.pickFolder().then((p) => p && setLocalPath(p))}
                disabled={saving}
              >
                Choose…
              </button>
            </div>
            <div className="field-note">
              Where it is on this machine. Saved in <code>.codemap/local.yaml</code>, which isn't committed, since it differs per machine.
              {codebase?.home && <> This is the repo the map lives in, so its components are checked like any other.</>}
              {codebase?.localPath && !codebase.found && <span className="text-warning"> {codebase.resolvedPath} doesn't exist on this machine.</span>}
            </div>
            {editing && (
              <div className="field-note">
                {users.length ? (
                  <>
                    Used by {users.length} component{users.length === 1 ? "" : "es"}: {users.map((b) => b.label).join(", ")}.
                  </>
                ) : (
                  "No components use it yet."
                )}
              </div>
            )}
          </div>
        </div>
        {editing && !codebase.home && codebase.found && codebase.hasMap && users.some((b) => !b.parent) && (
          <div className="field-note move-offer">
            {codebase.name} has its own map now. This map keeps {users.filter((b) => !b.parent).length} component{users.filter((b) => !b.parent).length === 1 ? "" : "s"} for it as labels:{" "}
            <button
              className="link"
              disabled={saving}
              onClick={() =>
                void (async () => {
                  setSaving(true);
                  setError(undefined);
                  try {
                    const plan = await window.codemap.planMove(codebase.id);
                    const ok = window.confirm(
                      `Move ${plan.components.join(", ")} into ${plan.target}?\n\n${plan.linesHere} line(s) here will point at ${codebase.id}:…, and ${plan.linesBack} line(s) back to this repo will be re-pointed there.${plan.dropped.length ? `\nDropped (other codebases' labels): ${plan.dropped.join(", ")}` : ""}\n\nCommit both repos afterwards.`,
                    );
                    if (ok) {
                      await window.codemap.moveToRepo(codebase.id);
                      onClose();
                      return;
                    }
                  } catch (e) {
                    setError(errorText(e));
                  }
                  setSaving(false);
                })()
              }
            >
              Move them into its map…
            </button>
          </div>
        )}
        {editing && codebase.found && codebase.resolvedPath && (
          <div className="modal-actions-row">
            <button className="button button-quiet button-small" onClick={() => void window.codemap.openFolder(codebase.resolvedPath!)}>
              Show in Finder
            </button>
            {codebase.hasMap && !codebase.home && (
              <button
                className="button button-quiet button-small"
                title="Open that repo's own Codemap map in this window"
                onClick={() => {
                  onClose();
                  void window.codemap.openMap(codebase.resolvedPath!);
                }}
              >
                Open its map
              </button>
            )}
          </div>
        )}
        <footer className="modal-foot">
          {editing && (
            <button
              className="button button-quiet button-danger-quiet"
              onClick={() => void remove()}
              disabled={saving || users.some((b) => !b.parent)}
              title={users.length ? "Move its components to another codebase first" : "Remove this codebase from the map"}
            >
              Remove
            </button>
          )}
          {error && <span className="text-error">{error}</span>}
          <span className="spacer" />
          <button className="button button-quiet" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button className="button" onClick={() => void save()} disabled={!canSave}>
            {saving ? "Saving…" : editing ? "Save" : "Add codebase"}
          </button>
        </footer>
      </div>
    </div>
  );
}
