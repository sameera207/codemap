import { useEffect, useState } from "react";
import type { Analysis, OwnershipGuess, RegisteredWorkspace, WorkspaceSummary } from "@codemap/core";
import type { EditorState } from "../shared/state";
import { slug } from "./NewComponentDialog";

const errorText = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

type Repo = WorkspaceSummary["repos"][number];

const STATUS: Record<Repo["status"], string> = {
  "checked-out": "checked out",
  "no-map": "no map yet",
  "not-found": "path not found",
  fetched: "fetched only",
  "remote-only": "not fetched",
  planned: "planned: no repo yet",
};

function ago(at?: number): string {
  if (!at) return "";
  const s = Math.round((Date.now() - at) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(at).toLocaleDateString();
}

/** Add or edit one repo of the workspace: a git URL, a local path, both, or "not yet". */
function RepoForm({ repo, taken, onDone }: { repo?: Repo; taken: string[]; onDone(): void }) {
  const [name, setName] = useState(repo?.name ?? "");
  const [id, setId] = useState(repo?.id ?? "");
  const [url, setUrl] = useState(repo?.status === "planned" ? "" : (repo?.repo ?? ""));
  const [path, setPath] = useState(repo?.path ?? "");
  const [notYet, setNotYet] = useState(repo?.status === "planned");
  const [mine, setMine] = useState<boolean | undefined>(repo?.mine);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!repo) setId(slug(name));
  }, [name, repo]);
  const idProblem = !repo && taken.includes(id) ? `${id} is already in this workspace` : undefined;
  const canSave = !!name.trim() && !!id && !idProblem && (notYet || !!url.trim() || !!path.trim()) && !saving;
  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(undefined);
    try {
      await window.codemap.saveWorkspaceRepo({ id, name, ...(notYet ? { repo: "not-yet" } : { repo: url, path }), mine: mine ?? null });
      onDone();
    } catch (e) {
      setError(errorText(e));
      setSaving(false);
    }
  };
  return (
    <div className="edit-form repo-form" onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT" && void save()}>
      <label htmlFor="repo-name">Name</label>
      <input id="repo-name" autoFocus value={name} placeholder="e.g. Billing service" onChange={(e) => setName(e.target.value)} disabled={saving} />
      <label htmlFor="repo-id">ID</label>
      <input id="repo-id" value={id} onChange={(e) => setId(e.target.value)} disabled={saving || !!repo} />
      {idProblem && <div className="text-error field-note">{idProblem}</div>}
      <label className="check-row">
        <input type="checkbox" checked={notYet} onChange={(e) => setNotYet(e.target.checked)} disabled={saving} /> Not yet: a new repo to come. Its planned components stay in the workspace until it's linked.
      </label>
      {!notYet && (
        <>
          <label htmlFor="repo-url">Git URL</label>
          <input id="repo-url" value={url} placeholder="git@github.com:acme/billing.git (any git host)" onChange={(e) => setUrl(e.target.value)} disabled={saving} />
          <label htmlFor="repo-path">Checked out at</label>
          <div className="cover-add">
            <input id="repo-path" value={path} placeholder="/Users/me/code/billing (optional)" onChange={(e) => setPath(e.target.value)} disabled={saving} />
            <button className="button button-quiet" onClick={() => void window.codemap.pickFolder().then((p) => p && setPath(p))} disabled={saving}>
              Choose…
            </button>
          </div>
          <div className="field-note">With only a URL its map files are fetched, read-only. With a checkout you can change its map. With both, its git remote has to match the URL.</div>
        </>
      )}
      <label>Whose repo is it?</label>
      <div className="segmented" role="group">
        <button type="button" aria-pressed={mine === true} onClick={() => setMine(true)} disabled={saving}>
          Mine
        </button>
        <button type="button" aria-pressed={mine === false} onClick={() => setMine(false)} disabled={saving}>
          Another team's
        </button>
        <button type="button" aria-pressed={mine === undefined} onClick={() => setMine(undefined)} disabled={saving}>
          Ask when it matters
        </button>
      </div>
      <div className="field-note">For another team's repo, Claude suggests handing work over as a goal in its map rather than changing its code.</div>
      {error && <div className="text-error field-note">{error}</div>}
      <div className="modal-actions-row">
        <button className="button" onClick={() => void save()} disabled={!canSave}>
          {repo ? "Save" : "Add repo"}
        </button>
        <button className="button button-quiet" onClick={onDone} disabled={saving}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/**
 * Settings → Repos (spec §7): the one place to manage the workspace's repos. Without a workspace, it offers to
 * make one (with this repo in it) or to show this repo in one already on this machine.
 */
export function SettingsDialog({ state, analysis, onClose }: { state: EditorState; analysis: Analysis; onClose(): void }) {
  const ws = analysis.workspace;
  const [editing, setEditing] = useState<Repo | "new">();
  const [known, setKnown] = useState<RegisteredWorkspace[]>([]);
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const [failed, setFailed] = useState<Record<string, string>>({});
  const [guess, setGuess] = useState<Record<string, OwnershipGuess>>({});
  useEffect(() => {
    void window.codemap.workspaces().then(setKnown);
  }, [state.workspace]);

  const run = async (what: string, f: () => Promise<unknown>) => {
    setBusy(what);
    setError(undefined);
    try {
      await f();
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(undefined);
  };

  const others = known.filter((w) => w.path !== state.workspace);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal settings" role="dialog" aria-label="Settings" onKeyDown={(e) => e.key === "Escape" && !busy && !editing && onClose()}>
        <header className="modal-head">
          <div className="inspector-title">Settings · Repos</div>
          <button className="icon-button" onClick={onClose} disabled={!!busy} title="Close">
            ✕
          </button>
        </header>
        <div className="modal-body">
          {!ws && (
            <>
              <p className="hint">
                This repo is shown on its own. A <b>workspace</b> shows several repos together, each with its own map, kept in its own repo. The workspace is a folder outside any repo; it only lists the repos and
                where they are.
              </p>
              <div className="modal-actions-row">
                <button className="button" disabled={!!busy} onClick={() => void run("create", () => window.codemap.createWorkspace())}>
                  Create a workspace…
                </button>
              </div>
              {others.length > 0 && (
                <>
                  <div className="label">Or show it in a workspace on this machine</div>
                  <ul className="plain-list">
                    {others.map((w) => (
                      <li key={w.path} className="list-row">
                        <button className="link" disabled={!!busy} onClick={() => void run("use", () => window.codemap.useWorkspace(w.path))}>
                          {w.name}
                        </button>
                        <span className="map-path">{w.path}</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
          {ws && (
            <>
              <div className="settings-ws">
                <span>
                  Workspace <b>{ws.name}</b> <span className="map-path">{ws.dir}</span>
                </span>
                <span className="spacer" />
                {others.length > 0 && (
                  <select className="button-small" value="" disabled={!!busy} onChange={(e) => e.target.value && void run("use", () => window.codemap.useWorkspace(e.target.value === "-" ? null : e.target.value))}>
                    <option value="">Switch…</option>
                    {others.map((w) => (
                      <option key={w.path} value={w.path}>
                        {w.name}
                      </option>
                    ))}
                    <option value="-">This repo on its own</option>
                  </select>
                )}
                {others.length === 0 && (
                  <button className="button button-quiet button-small" disabled={!!busy} onClick={() => void run("use", () => window.codemap.useWorkspace(null))}>
                    Show this repo on its own
                  </button>
                )}
              </div>
              {ws.messages.length > 0 && (
                <ul className="plain-list">
                  {ws.messages.map((m) => (
                    <li key={m} className="text-warning field-note">
                      {m}
                    </li>
                  ))}
                </ul>
              )}
              <table className="repo-table">
                <thead>
                  <tr>
                    <th>Repo</th>
                    <th>Status</th>
                    <th>Showing</th>
                    <th>Whose</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {ws.repos.map((r) => (
                    <tr key={r.id} className={r.id === ws.home ? "repo-home" : undefined}>
                      <td>
                        <div>{r.name}</div>
                        <div className="map-path" title={[r.repo, r.path].filter(Boolean).join("\n")}>
                          {r.id === ws.home ? "this repo · " : ""}
                          {r.repo ?? r.path ?? ""}
                        </div>
                      </td>
                      <td>
                        <span className={`repo-status repo-${r.status}`}>{STATUS[r.status]}</span>
                        {failed[r.id] && <div className="text-error field-note">{failed[r.id]}</div>}
                      </td>
                      <td className="map-path">
                        {r.version ?? "—"}
                        {r.fetchedAt ? <div>fetched {ago(r.fetchedAt)}</div> : null}
                      </td>
                      <td className="map-path">
                        {r.mine === true ? "mine" : r.mine === false ? "another team's" : "not asked"}
                        {r.mine === undefined && r.status !== "planned" && r.root && (
                          <div>
                            <button className="link" disabled={!!busy} onClick={() => void run(r.id, async () => setGuess({ ...guess, [r.id]: await window.codemap.guessMine(r.id) }))} title="From its CODEOWNERS (and gh, to know who you are)">
                              Suggest
                            </button>
                          </div>
                        )}
                        {guess[r.id] && (
                          <div className="field-note">
                            {guess[r.id].mine === true ? "Looks like yours" : guess[r.id].mine === false ? "Looks like another team's" : "Can't tell"}: {guess[r.id].reason}
                            {guess[r.id].mine !== undefined && (
                              <>
                                {" "}
                                <button className="link" disabled={!!busy} onClick={() => void run(r.id, () => window.codemap.saveWorkspaceRepo({ id: r.id, name: r.name, repo: r.repo ?? "", path: r.path ?? "", mine: guess[r.id].mine }))}>
                                  Use this
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="repo-actions">
                        {(r.status === "fetched" || r.status === "remote-only") && (
                          <button className="button button-quiet button-small" disabled={!!busy} onClick={() => void run(r.id, async () => setFailed(await window.codemap.fetchWorkspace([r.id])))}>
                            {busy === r.id ? "Fetching…" : r.status === "fetched" ? "Refresh" : "Fetch"}
                          </button>
                        )}
                        {(r.status === "fetched" || r.status === "remote-only" || r.status === "not-found") && r.repo && (
                          <button className="button button-quiet button-small" disabled={!!busy} onClick={() => void run(r.id, () => window.codemap.cloneRepo(r.id))}>
                            Clone…
                          </button>
                        )}
                        {r.status !== "planned" && r.status !== "checked-out" && (
                          <button className="button button-quiet button-small" disabled={!!busy} onClick={() => void run(r.id, () => window.codemap.locateRepo(r.id))}>
                            Locate…
                          </button>
                        )}
                        {r.status === "no-map" && r.root && (
                          <button className="button button-quiet button-small" disabled={!!busy} onClick={() => void run(r.id, () => window.codemap.setUpMap(r.root!))} title="Writes .codemap/ and docs/arch/ into that repo">
                            Set up a map
                          </button>
                        )}
                        {r.status === "checked-out" && r.id !== ws.home && r.root && (
                          <button className="button button-quiet button-small" disabled={!!busy} onClick={() => void window.codemap.openMap(r.root!).then(onClose)}>
                            Open its map
                          </button>
                        )}
                        <button className="button button-quiet button-small" disabled={!!busy} onClick={() => setEditing(r)}>
                          Edit
                        </button>
                        {r.id !== ws.home && (
                          <button className="button button-quiet button-small button-danger-quiet" disabled={!!busy} onClick={() => void run(r.id, () => window.codemap.removeWorkspaceRepo(r.id))} title="Take it out of this workspace; its own map is untouched">
                            Remove
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {editing ? (
                <RepoForm key={editing === "new" ? "new" : editing.id} repo={editing === "new" ? undefined : editing} taken={ws.repos.map((r) => r.id)} onDone={() => setEditing(undefined)} />
              ) : (
                <div className="modal-actions-row">
                  <button className="button" disabled={!!busy} onClick={() => void run("add", () => window.codemap.addRepoFolder())}>
                    Add a repo's folder…
                  </button>
                  <button className="button button-quiet" disabled={!!busy} onClick={() => setEditing("new")}>
                    Add by URL, or one to come…
                  </button>
                  <span className="spacer" />
                  <button className="button button-quiet" disabled={!!busy} onClick={() => void run("fetch", async () => setFailed(await window.codemap.fetchWorkspace()))}>
                    {busy === "fetch" ? "Fetching…" : "Refresh all"}
                  </button>
                </div>
              )}
            </>
          )}
          {error && <div className="text-error field-note">{error}</div>}
        </div>
      </div>
    </div>
  );
}
