import { useEffect, useRef, useState } from "react";
import type { Analysis, ComponentKind } from "@codemap/core";
import { KIND_LABEL } from "./ComponentNode";
import { CoversEditor } from "./CoversEditor";
import { CodebaseSelect } from "./Inspector";
import { isExternal } from "./graph";

export interface NewComponentSeed {
  /** Nest the new component inside this component. */
  parent?: string;
  /** Made on the system canvas: ask whether it's a component, a virtual container or a repo. */
  container?: boolean;
  covers?: string[];
  /** Start the dialog with "Planned" on. */
  planned?: boolean;
  /** Start it as part of this change (planned). */
  change?: string;
  /** For a top-level component: the codebase it starts in (e.g. the repo container it was made in). */
  codebase?: string;
}

interface Props {
  analysis: Analysis;
  seed: NewComponentSeed;
  onClose(): void;
  onCreated(id: string): void;
}

const ID_DEBOUNCE_MS = 150;

/** `"Billing & Invoices"` → `billing-invoices`. */
export function slug(label: string): string {
  return label
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const errorText = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

export function NewComponentDialog({ analysis, seed, onClose, onCreated }: Props) {
  const [label, setLabel] = useState("");
  const [name, setName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const [parent, setParent] = useState(seed.parent ?? "");
  const [kind, setKind] = useState<ComponentKind>("module");
  const [description, setDescription] = useState("");
  const [planned, setPlanned] = useState(!!seed.planned);
  const [goal, setGoal] = useState("");
  const [change, setChange] = useState(seed.change ?? "");
  const [covers, setCovers] = useState<string[]>(seed.covers ?? []);
  const [ownCodebase, setOwnCodebase] = useState(seed.codebase ?? "");
  // On the system canvas: a plain component, a virtual container in this repo, or a repo (spec §6).
  const [what, setWhat] = useState<"component" | "container" | "repo">("component");
  const [repoUrl, setRepoUrl] = useState("");
  const [repoPath, setRepoPath] = useState("");
  const [notYet, setNotYet] = useState(false);
  const [mine, setMine] = useState<boolean | undefined>(true);
  const [setUpMap, setSetUpMap] = useState(true);
  const asRepo = !!seed.container && what === "repo";
  const asContainer = !!seed.container && what === "container";
  const noun = asRepo ? "repo" : asContainer ? "container" : "component";
  const [idProblem, setIdProblem] = useState<string>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const labelRef = useRef<HTMLInputElement>(null);

  useEffect(() => labelRef.current?.focus(), []);
  useEffect(() => {
    if (!nameEdited) setName(slug(label));
  }, [label, nameEdited]);

  const id = parent ? `${parent}/${name}` : name;
  const { codebases, components } = analysis.map;
  // A nested component lives in its parent's codebase; a top-level component picks one.
  const codebase = parent ? (components.find((b) => b.id === parent)?.codebase ?? "") : ownCodebase;
  const codebaseName = codebases.find((c) => c.id === codebase)?.name;
  const external = isExternal(codebases, { codebase: codebase || undefined }) ? codebaseName : undefined;
  // In a planned repo (no repo yet) everything is planned until the repo is linked and it's built.
  const inPlannedRepo = codebases.find((c) => c.id === codebase)?.workspace?.status === "planned" || !!components.find((b) => b.id === parent)?.foreign?.planned;
  useEffect(() => {
    if (inPlannedRepo) setPlanned(true);
  }, [inPlannedRepo]);
  useEffect(() => {
    if (!name) return setIdProblem(undefined);
    if (asRepo) {
      const taken = codebases.some((c) => c.id === name) || analysis.workspace?.repos.some((r) => r.id === name);
      return setIdProblem(taken ? `${name} is already a codebase or a repo in the workspace` : undefined);
    }
    let live = true;
    const t = setTimeout(() => {
      void window.codemap.checkNewComponentId(id, parent ? undefined : codebase || undefined).then((p) => live && setIdProblem(p));
    }, ID_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [id, asRepo, codebase]);

  const repoReady = notYet || !!repoUrl.trim() || !!repoPath.trim();
  const canCreate = !!label.trim() && !!name && !idProblem && !saving && (asRepo ? repoReady : !planned || !!goal.trim());
  const create = async () => {
    if (!canCreate) return;
    setSaving(true);
    setError(undefined);
    if (asRepo) {
      try {
        await window.codemap.addWorkspaceRepo(
          { id: name, name: label, ...(notYet ? { repo: "not-yet" } : { repo: repoUrl, path: repoPath }), ...(mine !== undefined ? { mine } : {}) },
          { setUpMap: !notYet && !!repoPath.trim() && setUpMap },
        );
        onCreated(`codebase:${name}`);
      } catch (e) {
        setError(errorText(e));
        setSaving(false);
      }
      return;
    }
    try {
      await window.codemap.createComponent({
        id,
        label,
        kind,
        description,
        covers,
        ...(planned ? { status: "planned" as const, goal, ...(change ? { change } : {}) } : {}),
        ...(!parent && ownCodebase ? { codebase: ownCodebase } : {}),
        ...(asContainer ? { container: true } : {}),
      });
      onCreated(id);
    } catch (e) {
      setError(errorText(e));
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !saving && onClose()}>
      <div
        className="modal"
        role="dialog"
        aria-label={`New ${noun}`}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !saving) onClose();
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void create();
        }}
      >
        <header className="modal-head">
          <div className="inspector-title">New {noun}</div>
          <button className="icon-button" onClick={onClose} disabled={saving} title="Close">
            ✕
          </button>
        </header>
        <div className="modal-body">
          <div className="edit-form">
            <label htmlFor="nb-label">Name</label>
            <input
              id="nb-label"
              ref={labelRef}
              value={label}
              placeholder="e.g. Billing"
              onChange={(e) => setLabel(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void create()}
              disabled={saving}
            />
            {seed.container && (
              <>
                <label>What is it?</label>
                <div className="segmented" role="group" aria-label="What to create">
                  <button type="button" aria-pressed={what === "component"} onClick={() => setWhat("component")} disabled={saving}>
                    A component
                  </button>
                  <button
                    type="button"
                    aria-pressed={what === "container"}
                    onClick={() => {
                      // Only a top-level module can be a container.
                      setWhat("container");
                      setParent("");
                      setKind("module");
                    }}
                    disabled={saving}
                  >
                    A container
                  </button>
                  <button type="button" aria-pressed={what === "repo"} onClick={() => setWhat("repo")} disabled={saving}>
                    Another repo
                  </button>
                </div>
                <div className="field-note">
                  {asRepo
                    ? "A repo of its own, with its own map. Its components and anything created inside it live in that repo."
                    : what === "component"
                      ? "A part of this repo with its own code: a module, a database, a queue… To group several components, make a container."
                      : "A virtual container: a boundary carved inside this repo, drawn at L2 and checked like any component boundary. Move components into it, or give it files of its own."}
                </div>
              </>
            )}
            {asRepo && (
              <>
                <label htmlFor="nb-repo-id">ID</label>
                <input
                  id="nb-repo-id"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setNameEdited(true);
                  }}
                  disabled={saving}
                />
                <div className={idProblem ? "text-error field-note" : "field-note"}>{idProblem ?? "Lines from other repos name its components as <ID>:<component>."}</div>
                <label>Is there a repo to link it to?</label>
                <label className="check-row">
                  <input type="checkbox" checked={notYet} onChange={(e) => setNotYet(e.target.checked)} disabled={saving} />
                  <span>
                    <b>Not yet</b>: a new repo to come. Its planned components stay in the workspace until it's linked; building one needs the repo.
                  </span>
                </label>
                {!notYet && (
                  <>
                    <label htmlFor="nb-repo-path">Local checkout</label>
                    <div className="cover-add">
                      <input id="nb-repo-path" value={repoPath} placeholder="/Users/me/code/billing" onChange={(e) => setRepoPath(e.target.value)} disabled={saving} />
                      <button className="button button-quiet" onClick={() => void window.codemap.pickFolder().then((p) => p && setRepoPath(p))} disabled={saving}>
                        Choose…
                      </button>
                    </div>
                    <label htmlFor="nb-repo-url">Git URL</label>
                    <input id="nb-repo-url" value={repoUrl} placeholder="git@github.com:acme/billing.git (any git host)" onChange={(e) => setRepoUrl(e.target.value)} disabled={saving} />
                    <div className="field-note">A local path, a URL, or both. With only a URL its map files are fetched read-only.</div>
                  </>
                )}
                <label>Whose repo is it?</label>
                <div className="segmented" role="group">
                  <button type="button" aria-pressed={mine === true} onClick={() => setMine(true)} disabled={saving}>
                    Mine
                  </button>
                  <button type="button" aria-pressed={mine === false} onClick={() => { setMine(false); setSetUpMap(false); }} disabled={saving}>
                    Another team's
                  </button>
                  <button type="button" aria-pressed={mine === undefined} onClick={() => setMine(undefined)} disabled={saving}>
                    Ask when it matters
                  </button>
                </div>
                {!notYet && !!repoPath.trim() && (
                  <label className="check-row">
                    <input type="checkbox" checked={setUpMap} onChange={(e) => setSetUpMap(e.target.checked)} disabled={saving} />
                    <span>If it has no Codemap map, set one up in it (writes .codemap/ and docs/arch/ there)</span>
                  </label>
                )}
                {!analysis.workspace && <div className="field-note">Repos are kept in a workspace. You'll choose a folder for one first, with this repo in it.</div>}
              </>
            )}
            {!asRepo && !asContainer && (
            <div className="form-row">
              <div className="form-col">
                <label htmlFor="nb-parent">Inside</label>
                <select id="nb-parent" value={parent} onChange={(e) => setParent(e.target.value)} disabled={saving}>
                  <option value="">Top level</option>
                  {analysis.map.components.map((b) => (
                    <option key={b.id} value={b.id}>
                      {"  ".repeat(b.id.split("/").length - 1)}
                      {b.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-col">
                <label htmlFor="nb-kind">Kind</label>
                <select id="nb-kind" value={kind} onChange={(e) => setKind(e.target.value as ComponentKind)} disabled={saving}>
                  {Object.entries(KIND_LABEL).map(([k, l]) => (
                    <option key={k} value={k}>
                      {l}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            )}
            {!asRepo && codebases.length > 0 && (
              <>
                <label htmlFor="nb-codebase">Codebase</label>
                {parent ? (
                  <div className="field-note">
                    Same as the component it's inside: <b>{codebaseName ?? "this repo"}</b>.
                  </div>
                ) : (
                  <CodebaseSelect id="nb-codebase" codebases={codebases} value={ownCodebase} onChange={setOwnCodebase} disabled={saving} />
                )}
              </>
            )}
            {!asRepo && (
            <>
            <label htmlFor="nb-id">ID</label>
            <div className="id-input">
              <span className="id-prefix">
                {analysis.config.mapRoot}/{parent ? `${parent}/` : ""}
              </span>
              <input
                id="nb-id"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setNameEdited(true);
                }}
                disabled={saving}
              />
            </div>
            <div className={idProblem ? "text-error field-note" : "field-note"}>
              {idProblem ?? "The folder name for the component. Lines refer to it, so it doesn't change when you rename the component."}
            </div>
            <label htmlFor="nb-desc">Description</label>
            <input id="nb-desc" value={description} placeholder="One line: what this component is for" onChange={(e) => setDescription(e.target.value)} disabled={saving} />
            <label className="check-row">
              <input type="checkbox" checked={planned} onChange={(e) => setPlanned(e.target.checked)} disabled={saving} />
              <span>
                <b>Planned</b>: not built yet. Claude builds it from the goal with <code>/codemap:build</code>.
              </span>
            </label>
            {planned && (
              <>
                <label htmlFor="nb-goal">Goal</label>
                <textarea
                  id="nb-goal"
                  className="goal-input"
                  value={goal}
                  rows={5}
                  placeholder={"What should this component do? What should it offer other components, and what should it use?\ne.g. Generate an invoice when an order is paid. Orders calls it; it uses Payments for refunds."}
                  onChange={(e) => setGoal(e.target.value)}
                  disabled={saving}
                />
                {analysis.map.changes.length > 0 && (
                  <>
                    <label htmlFor="nb-change">Part of change</label>
                    <select id="nb-change" value={change} onChange={(e) => setChange(e.target.value)} disabled={saving}>
                      <option value="">Not part of a change</option>
                      {analysis.map.changes.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.title} ({c.id})
                        </option>
                      ))}
                    </select>
                  </>
                )}
              </>
            )}
            <label>{planned ? "Where the code will go" : "Files"}</label>
            </>
            )}
          </div>
          {!asRepo && (
          <CoversEditor
            covers={covers}
            onChange={setCovers}
            componentId={id || undefined}
            unmapped={analysis.unmapped}
            disabled={saving}
            labels={Object.fromEntries(analysis.map.components.map((b) => [b.id, b.label]))}
            onNestInside={setParent}
            external={external}
          />
          )}
        </div>
        <footer className="modal-foot">
          {error && <span className="text-error">{error}</span>}
          <span className="spacer" />
          <button className="button button-quiet" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button className="button" onClick={() => void create()} disabled={!canCreate}>
            {saving ? "Creating…" : asRepo ? "Add repo" : `Create ${noun}`}
          </button>
        </footer>
      </div>
    </div>
  );
}
