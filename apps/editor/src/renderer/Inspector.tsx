import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { Analysis, Box, Codebase, Finding, PortField } from "@codemap/core";
import type { BoxEdit, EditorState } from "../shared/state";
import type { Selection } from "./App";
import { KIND_LABEL } from "./BoxNode";
import { CoversEditor } from "./CoversEditor";
import type { NewBoxSeed } from "./NewBoxDialog";
import { codebaseColor, covers, isCross, isExternal, isPlanned, type LineStatus } from "./graph";

interface Props {
  onNewBox(seed: NewBoxSeed): void;
  onDelete(id: string): void;
  editing: boolean;
  setEditing(v: boolean): void;
  state: EditorState;
  analysis: Analysis;
  selection: Selection | undefined;
  onSelect(sel: Selection): void;
}

const STATUS_LABEL: Record<LineStatus, string> = {
  present: "declared · present in code",
  declared: "declared · not yet in code",
  planned: "planned connection · not built yet",
  cross: "connection to another codebase · not checked here",
  violation: "undeclared · violation",
  uses: "library use",
};

function field(name: string, f: PortField): string {
  const type = f.enum ? `enum(${f.enum.join(" | ")})` : f.type;
  return `${name}${f.optional ? "?" : ""}: ${type}`;
}

function FindingList({ findings, onSelect }: { findings: Finding[]; onSelect(sel: Selection): void }) {
  if (!findings.length) return <div className="empty">Nothing to report.</div>;
  return (
    <ul className="findings">
      {findings.map((f, i) => (
        <li key={i} className={`finding finding-${f.severity}`}>
          <span className="finding-check">{f.check}</span>
          <span className="finding-msg">{f.message}</span>
          {f.target && (
            <button className="link" onClick={() => onSelect({ kind: "box", id: f.target! })}>
              → {f.target}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Box title + description, with an inline form that writes `label` / `description` to the frontmatter. */
function BoxHeader({
  box,
  files,
  editing,
  setEditing,
  onDelete,
  boxes,
  codebases,
  mapRoot,
  onMoved,
}: {
  codebases: Codebase[];
  box: Box;
  files: number;
  editing: boolean;
  setEditing(v: boolean): void;
  onDelete(id: string): void;
  boxes: Box[];
  mapRoot: string;
  onMoved(id: string): void;
}) {
  const [label, setLabel] = useState(box.label);
  const [parent, setParent] = useState(box.parent ?? "");
  const [planned, setPlanned] = useState(box.status === "planned");
  const [goal, setGoal] = useState(box.goal ?? "");
  const [codebase, setCodebase] = useState(box.codebase ?? "");
  const [copied, setCopied] = useState<"build" | "brief">();
  const [moveProblem, setMoveProblem] = useState<string>();
  const moving = parent !== (box.parent ?? "");
  const newId = parent ? `${parent}/${box.id.split("/").pop()}` : box.id.split("/").pop()!;
  const [description, setDescription] = useState(box.description ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const labelRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) return;
    setLabel(box.label);
    setDescription(box.description ?? "");
    setParent(box.parent ?? "");
    setPlanned(box.status === "planned");
    setGoal(box.goal ?? "");
    setCodebase(box.codebase ?? "");
    setError(undefined);
    labelRef.current?.select();
  }, [editing]);

  useEffect(() => {
    if (!moving) return setMoveProblem(undefined);
    let live = true;
    void window.codemap.checkMoveBox(box.id, parent || undefined).then((p) => live && setMoveProblem(p));
    return () => {
      live = false;
    };
  }, [parent, moving, box.id]);

  const save = async () => {
    const update: BoxEdit = {};
    if (label.trim() !== box.label) update.label = label;
    if (description.trim() !== (box.description ?? "")) update.description = description;
    if (planned !== (box.status === "planned")) update.status = planned ? "planned" : null;
    if (goal.trim() !== (box.goal ?? "")) update.goal = goal;
    // Only a box at the top level picks its codebase; inside another box it takes that box's.
    if (!parent && codebase !== (box.codebase ?? "")) update.codebase = codebase || null;
    if (!Object.keys(update).length && !moving) return setEditing(false);
    if (moving && moveProblem) return;
    setSaving(true);
    try {
      // Move first, so the label/description edit lands on the box's new file.
      const id = moving ? await window.codemap.moveBox(box.id, parent || undefined) : box.id;
      if (Object.keys(update).length) await window.codemap.updateBox(id, update);
      setEditing(false);
      if (id !== box.id) onMoved(id);
    } catch (e) {
      // Electron prefixes IPC errors with the channel; keep just the message.
      setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
    } finally {
      setSaving(false);
    }
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") setEditing(false);
    // The goal is multi-line: Enter adds a line there; Cmd/Ctrl+Enter saves.
    const inGoal = (e.target as HTMLElement).id === "box-goal";
    if (e.key === "Enter" && !e.shiftKey && (!inGoal || e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void save();
    }
  };

  if (editing) {
    return (
      <header className="inspector-head">
        <div className="edit-form" onKeyDown={onKey}>
          <label htmlFor="box-label">Label</label>
          <input id="box-label" ref={labelRef} value={label} onChange={(e) => setLabel(e.target.value)} disabled={saving} />
          <label htmlFor="box-desc">Description</label>
          <textarea
            id="box-desc"
            value={description}
            placeholder="One line: what this box is for"
            onChange={(e) => setDescription(e.target.value.replace(/\s*\n\s*/g, " "))}
            disabled={saving}
          />
          <label className="check-row">
            <input type="checkbox" checked={planned} onChange={(e) => setPlanned(e.target.checked)} disabled={saving} />
            <span>
              <b>Planned</b>: not built yet
            </span>
          </label>
          {(planned || goal) && (
            <>
              <label htmlFor="box-goal">Goal</label>
              <textarea
                id="box-goal"
                className="goal-input"
                rows={5}
                value={goal}
                placeholder="What should this box do? What should it offer other boxes, and what should it use?"
                onChange={(e) => setGoal(e.target.value)}
                disabled={saving}
              />
            </>
          )}
          <label htmlFor="box-parent">Inside</label>
          <select id="box-parent" value={parent} onChange={(e) => setParent(e.target.value)} disabled={saving}>
            <option value="">Top level</option>
            {boxes
              .filter((b) => b.id !== box.id && !b.id.startsWith(box.id + "/"))
              .map((b) => (
                <option key={b.id} value={b.id}>
                  {"  ".repeat(b.id.split("/").length - 1)}
                  {b.label}
                </option>
              ))}
          </select>
          <label htmlFor="box-codebase">Codebase</label>
          {parent ? (
            <div className="field-note">
              Same as {boxes.find((b) => b.id === parent)?.label ?? parent}:{" "}
              <b>{codebases.find((c) => c.id === boxes.find((b) => b.id === parent)?.codebase)?.name ?? "this repo"}</b>. Nested boxes use their
              parent's codebase.
            </div>
          ) : (
            <CodebaseSelect id="box-codebase" codebases={codebases} value={codebase} onChange={setCodebase} disabled={saving} />
          )}
          {moving && (
            <div className={moveProblem ? "text-error field-note" : "field-note"}>
              {moveProblem ?? (
                <>
                  Moves to <code>{mapRoot}/{newId}/</code>; its ID becomes <code>{newId}</code>, and nested boxes, ports and other boxes' lines
                  follow.
                </>
              )}
            </div>
          )}
          <div className="edit-actions">
            <button className="button" onClick={() => void save()} disabled={saving || !label.trim() || (moving && !!moveProblem)}>
              {saving ? "Saving…" : "Save"}
            </button>
            <button className="button button-quiet" onClick={() => setEditing(false)} disabled={saving}>
              Cancel
            </button>
            {error && <span className="text-error">{error}</span>}
          </div>
          {!moving && (
            <div className="inspector-sub">
              ID <code>{box.id}</code> stays the same; saved to <code>{box.file}</code>.
            </div>
          )}
        </div>
      </header>
    );
  }
  return (
    <header className="inspector-head">
      <div className="inspector-title-row">
        <div className="inspector-title">
          {box.label}
          {box.dragons && <span className="dragons-mark"> ⚠ here be dragons</span>}
        </div>
        <button className="button button-quiet" onClick={() => setEditing(true)} title="Rename or describe this box">
          Edit
        </button>
        <button className="button button-quiet button-danger-quiet" onClick={() => onDelete(box.id)} title="Delete this box (source files stay)">
          Delete
        </button>
      </div>
      <div className="inspector-sub">
        <code>{box.id}</code> · {KIND_LABEL[box.kind]} · {isExternal(codebases, box) ? "other repo" : `${files} file${files === 1 ? "" : "s"}`}
      </div>
      {box.codebase && <CodebaseLine codebases={codebases} box={box} />}
      <div className={`inspector-desc ${box.description ? "" : "empty-desc"}`}>{box.description ?? "No description."}</div>
      {box.status === "planned" && (
        <div className="planned-panel">
          <div className="planned-head">
            <span className="planned-badge">planned</span>
            <span className="field-note">Not built yet</span>
          </div>
          {box.goal ? <div className="goal-text">{box.goal}</div> : <div className="empty-desc">No goal yet. Click Edit to describe what to build.</div>}
          <div className="edit-actions">
            <button
              className="button"
              disabled={!box.goal}
              onClick={async () => {
                await window.codemap.copyText(`/codemap:build ${box.id}`);
                setCopied("build");
                setTimeout(() => setCopied(undefined), 2500);
              }}
              title="Copies /codemap:build: Claude proposes a plan from the goal, then builds it after you approve"
            >
              Build with Codemap
            </button>
            <button
              className="button button-quiet"
              onClick={async () => {
                await window.codemap.copyBrief(box.id);
                setCopied("brief");
                setTimeout(() => setCopied(undefined), 2500);
              }}
              title="Copies the brief (goal, location, ports it can use, rules) to give to an epic planner or any other skill"
            >
              Copy brief
            </button>
          </div>
          <div className="field-note planned-note">
            {copied === "build" ? (
              <>
                Copied <code>/codemap:build {box.id}</code>: paste it into Claude Code.
              </>
            ) : copied === "brief" ? (
              <>Copied the brief: paste it into your planner, or run <code>codemap brief {box.id}</code>.</>
            ) : (
              <>
                Build it with Codemap, or hand the brief to another skill. Claude also gets it when a prompt names this box. To say how it
                works with other boxes, drag from its right edge to another box (or from another box to it) and describe the connection.
              </>
            )}
          </div>
        </div>
      )}
      {box.status !== "planned" && box.goal && (
        <details className="goal-details">
          <summary>Goal</summary>
          <div className="goal-text">{box.goal}</div>
        </details>
      )}
    </header>
  );
}

/** "This repo" plus each declared codebase. */
export function CodebaseSelect({
  id,
  codebases,
  value,
  onChange,
  disabled,
}: {
  id: string;
  codebases: Codebase[];
  value: string;
  onChange(v: string): void;
  disabled?: boolean;
}) {
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
      <option value="">This repo</option>
      {codebases
        .filter((c) => !c.home)
        .map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      {codebases
        .filter((c) => c.home)
        .map((c) => (
          <option key={c.id} value={c.id}>
            {c.name} (this repo)
          </option>
        ))}
    </select>
  );
}

/** Where a box's code lives when it names a codebase: its name, repo URL and local checkout. */
function CodebaseLine({ codebases, box }: { codebases: Codebase[]; box: Box }) {
  const c = codebases.find((x) => x.id === box.codebase);
  if (!c) return null;
  return (
    <div className="inspector-sub codebase-chip">
      <span className="codebase-mark" style={{ margin: 0, background: c.home ? "var(--muted)" : codebaseColor(codebases, c.id) }} />
      <span>
        {c.home ? "In" : "Code lives in"} <b>{c.name}</b>
        {c.home ? " (this repo)" : ""}
        {c.repo ? <> · <code>{c.repo}</code></> : null}
        {!c.home &&
          (c.found ? (
            <> · checked out at <code>{c.localPath}</code></>
          ) : c.localPath ? (
            <> · <code>{c.localPath}</code> not found on this machine</>
          ) : (
            " · not checked out on this machine"
          ))}
      </span>
    </div>
  );
}

function BoxInspector({
  state,
  analysis,
  id,
  onSelect,
  editing,
  setEditing,
  onNewBox,
  onDelete,
}: {
  onNewBox(seed: NewBoxSeed): void;
  onDelete(id: string): void;
  state: EditorState;
  analysis: Analysis;
  id: string;
  onSelect(sel: Selection): void;
  editing: boolean;
  setEditing(v: boolean): void;
}) {
  const [tab, setTab] = useState<"files" | "ports" | "health">("files");
  const [draftCovers, setDraftCovers] = useState<string[]>();
  const [savingCovers, setSavingCovers] = useState(false);
  const [coversError, setCoversError] = useState<string>();
  const box = analysis.map.boxes.find((b) => b.id === id);
  if (!box) return <div className="empty">Box {id} no longer exists.</div>;
  const files = analysis.filesByBox[id] ?? [];
  const externalName = isExternal(analysis.map.codebases, box) ? (analysis.map.codebases.find((c) => c.id === box.codebase)?.name ?? box.codebase) : undefined;
  const own = analysis.findings.filter((f) => f.box === id);
  const incoming = analysis.findings.filter((f) => f.target === id && f.box !== id);
  const outLines = analysis.map.lines.filter((l) => l.from === id);
  const inLines = analysis.map.lines.filter((l) => l.to === id);
  const lineStatus = (from: string, to: string) => {
    const l = analysis.map.lines.find((x) => x.from === from && x.to === to)!;
    return analysis.observed.some((o) => covers(l, o))
      ? "present"
      : isPlanned(analysis.map.boxes, l)
        ? "planned"
        : isCross(analysis.map.boxes, analysis.map.codebases, l)
          ? "cross"
          : "declared";
  };

  return (
    <>
      <BoxHeader
        box={box}
        files={files.length}
        editing={editing}
        setEditing={setEditing}
        onDelete={onDelete}
        boxes={analysis.map.boxes}
        codebases={analysis.map.codebases}
        mapRoot={analysis.config.mapRoot}
        onMoved={(newId) => onSelect({ kind: "box", id: newId })}
      />
      <div className="tabs">
        {(["files", "ports", "health"] as const).map((t) => (
          <button key={t} className={`tab ${tab === t ? "active" : ""}`} onClick={() => setTab(t)}>
            {t === "files" ? "Files" : t === "ports" ? `Ports (${box.ports.length})` : `Health (${own.length + incoming.length})`}
          </button>
        ))}
      </div>
      <div className="tab-body">
        {tab === "files" && (
          <>
            <div className="label label-row">
              <span>Covers</span>
              {!draftCovers && (
                <button className="link" onClick={() => setDraftCovers(box.covers)}>
                  Edit
                </button>
              )}
            </div>
            {draftCovers ? (
              <>
                <CoversEditor
                  covers={draftCovers}
                  onChange={setDraftCovers}
                  external={externalName}
                  boxId={id}
                  unmapped={analysis.unmapped}
                  disabled={savingCovers}
                  labels={Object.fromEntries(analysis.map.boxes.map((b) => [b.id, b.label]))}
                />
                <div className="edit-actions">
                  <button
                    className="button"
                    disabled={savingCovers}
                    onClick={async () => {
                      setSavingCovers(true);
                      setCoversError(undefined);
                      try {
                        await window.codemap.updateBox(id, { covers: draftCovers });
                        setDraftCovers(undefined);
                      } catch (e) {
                        setCoversError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
                      } finally {
                        setSavingCovers(false);
                      }
                    }}
                  >
                    {savingCovers ? "Saving…" : "Save covers"}
                  </button>
                  <button className="button button-quiet" onClick={() => setDraftCovers(undefined)} disabled={savingCovers}>
                    Cancel
                  </button>
                  {coversError && <span className="text-error">{coversError}</span>}
                </div>
              </>
            ) : (
              <>
                {box.covers.length === 0 && <div className="empty">No covers: a grouping box.</div>}
                {externalName && box.covers.length > 0 && <div className="field-note">Paths in the {externalName} repo; not checked from here.</div>}
                <ul className="covers">
                  {(state.coverStats[id] ?? []).map((c) => (
                    <li key={c.glob} className={c.count === 0 && box.status !== "planned" && !externalName ? "stale" : ""}>
                      <code>{c.glob}</code>
                      {!externalName && <span className="count">{c.glob.startsWith("!") ? `excludes ${c.count}` : c.count}</span>}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <button className="button button-quiet nested-button" onClick={() => onNewBox({ parent: id })}>
              + Nested box inside {box.label}
            </button>
            <div className="label">Lines</div>
            {outLines.length + inLines.length === 0 && <div className="empty">None declared.</div>}
            <ul className="lines">
              {outLines.map((l) => (
                <li key={`o${l.to}${l.via}`}>
                  <button className="link" onClick={() => onSelect({ kind: "line", from: l.from, to: l.to })}>
                    → {l.to}
                  </button>
                  {l.via && <code>{l.via}</code>}
                  <span className={`status status-${lineStatus(l.from, l.to)}`}>{lineStatus(l.from, l.to)}</span>
                  {l.note && <div className="line-item-note">{l.note}</div>}
                </li>
              ))}
              {inLines.map((l) => (
                <li key={`i${l.from}${l.via}`}>
                  <button className="link" onClick={() => onSelect({ kind: "line", from: l.from, to: l.to })}>
                    ← {l.from}
                  </button>
                  {l.via && <code>{l.via}</code>}
                  <span className={`status status-${lineStatus(l.from, l.to)}`}>{lineStatus(l.from, l.to)}</span>
                  {l.note && <div className="line-item-note">{l.note}</div>}
                </li>
              ))}
            </ul>
            <div className="label">Owned files ({files.length})</div>
            <ul className="file-list">
              {files.map((f) => (
                <li key={f}>
                  <button className="file" onClick={() => window.codemap.revealFile(f)} title="Reveal in Finder">
                    {f}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        {tab === "ports" && (
          <>
            {box.ports.length === 0 && <div className="empty">No ports. Other boxes reach this one only through lines.</div>}
            {box.ports.map((p) => (
              <section key={p.name} className="port-card">
                <div className="port-title">
                  <span>{p.name}</span>
                  <span className={`pill pill-${p.direction}`}>{p.direction}</span>
                  {p.version && <span className="pill">v{p.version}</span>}
                </div>
                <div className="port-file">
                  <code>{p.file}</code>
                </div>
                {Object.entries(p.implementedBy).map(([lang, sym]) => (
                  <div key={lang} className="port-impl">
                    {lang}: <code>{sym}</code>
                  </div>
                ))}
                {p.operations.map((op) => (
                  <div key={op.name} className="op">
                    <code className="op-sig">
                      {op.name}({Object.entries(op.input).map(([k, f]) => field(k, f)).join(", ")})
                    </code>
                    <code className="op-out">→ {`{ ${Object.entries(op.output).map(([k, f]) => field(k, f)).join(", ")} }`}</code>
                    {op.errors.length > 0 && <div className="op-errors">raises {op.errors.join(", ")}</div>}
                  </div>
                ))}
              </section>
            ))}
          </>
        )}
        {tab === "health" && (
          <>
            <div className="label">Findings in {box.label}</div>
            <FindingList findings={own} onSelect={onSelect} />
            <div className="label">Violations into {box.label}</div>
            <FindingList findings={incoming} onSelect={onSelect} />
          </>
        )}
      </div>
    </>
  );
}

function LineInspector({ analysis, from, to, onSelect }: { analysis: Analysis; from: string; to: string; onSelect(sel: Selection): void }) {
  const line = analysis.map.lines.find((l) => l.from === from && l.to === to);
  const observed = line ? analysis.observed.filter((o) => covers(line, o)) : analysis.observed.filter((o) => o.from === from && o.to === to);
  const target = analysis.map.boxes.find((b) => b.id === to);
  const status: LineStatus = line
    ? observed.length
      ? "present"
      : isPlanned(analysis.map.boxes, line)
        ? "planned"
        : isCross(analysis.map.boxes, analysis.map.codebases, line)
          ? "cross"
          : "declared"
    : observed.some((o) => !o.declared)
      ? "violation"
      : "uses";
  const refs = observed.flatMap((o) => o.refs);
  // Drawn by hand (planned, or across codebases): its note can be required and it can be removed here.
  const planned = !!line && (isPlanned(analysis.map.boxes, line) || isCross(analysis.map.boxes, analysis.map.codebases, line));

  return (
    <>
      <header className="inspector-head">
        <div className="inspector-title">
          <button className="link" onClick={() => onSelect({ kind: "box", id: from })}>
            {from}
          </button>{" "}
          →{" "}
          <button className="link" onClick={() => onSelect({ kind: "box", id: to })}>
            {to}
          </button>
        </div>
        <div className="inspector-sub">
          {line?.via && (
            <>
              via <code>{line.via}</code> ·{" "}
            </>
          )}
          <span className={`status status-${status}`}>{STATUS_LABEL[status]}</span>
        </div>
      </header>
      <div className="tab-body">
        {status === "violation" && (
          <p className="hint">
            {from} references {to}
            {target?.ports.length ? `, but not through a declared line to one of its ports` : ""}. Refactor through a declared line, or
            propose adding <code>{`{ to: ${to} }`}</code> to {from}'s lines.
          </p>
        )}
        {status === "declared" && <p className="hint">Declared in the map; no code references it yet.</p>}
        {status === "cross" && <p className="hint">One end is in another codebase, so checks here can't see this connection in the code. The note describes it.</p>}
        {line && <LineNote key={`${from}>${to}>${line.via ?? ""}`} from={from} to={to} via={line.via} note={line.note} planned={planned} cross={status === "cross"} onRemoved={() => onSelect({ kind: "box", id: from })} />}
        <div className="label">References ({refs.length})</div>
        <ul className="refs">
          {refs.map((r, i) => (
            <li key={i}>
              <button className="file" onClick={() => window.codemap.revealFile(r.from)}>
                {r.from}:{r.line}
              </button>
              <span className="ref-kind">{r.kind}</span>
              <span className="ref-to">→ {r.to}</span>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}

/** What a line means: shown, edited in place, and (for planned connections) removable. */
function LineNote({
  from,
  to,
  via,
  note,
  planned,
  cross,
  onRemoved,
}: {
  from: string;
  to: string;
  via?: string;
  note?: string;
  planned: boolean;
  cross?: boolean;
  onRemoved(): void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(note ?? "");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const line = { from, to, via };
  const run = async (action: () => Promise<void>, after?: () => void) => {
    setBusy(true);
    setError(undefined);
    try {
      await action();
      after?.();
    } catch (e) {
      setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
    } finally {
      setBusy(false);
    }
  };
  const save = () => run(() => window.codemap.setLineNote(line, draft), () => setEditing(false));

  return (
    <>
      <div className="label">What it means</div>
      {editing ? (
        <div className="edit-form">
          <input
            aria-label="What the connection means"
            value={draft}
            autoFocus
            placeholder={`e.g. ${from} asks ${to} to …`}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void save();
              if (e.key === "Escape") setEditing(false);
            }}
            disabled={busy}
          />
          <div className="edit-actions">
            <button className="button" onClick={() => void save()} disabled={busy || (planned && !draft.trim())}>
              Save
            </button>
            <button className="button button-quiet" onClick={() => setEditing(false)} disabled={busy}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <>
          <p className={note ? "line-note" : "line-note empty-desc"}>{note ?? "No note yet."}</p>
          <div className="edit-actions">
            <button
              className="button button-quiet button-small"
              onClick={() => {
                setDraft(note ?? "");
                setEditing(true);
              }}
            >
              {note ? "Edit note" : "Add note"}
            </button>
            {planned && (
              <button className="button button-quiet button-small button-danger-quiet" disabled={busy} onClick={() => void run(() => window.codemap.disconnectBoxes(line), onRemoved)}>
                Remove connection
              </button>
            )}
          </div>
        </>
      )}
      {planned && !editing && !cross && <p className="field-note">Planned: building the planned box makes this connection real in the code, as the note says.</p>}
      {error && <div className="text-error field-note">{error}</div>}
    </>
  );
}

function Overview({ analysis, onSelect }: { analysis: Analysis; onSelect(sel: Selection): void }) {
  const errors = analysis.findings.filter((f) => f.severity === "error");
  const warnings = analysis.findings.filter((f) => f.severity === "warning");
  return (
    <>
      <header className="inspector-head">
        <div className="inspector-title">{analysis.map.systemLabel}</div>
        <div className="inspector-sub">
          {analysis.map.boxes.length} boxes · {analysis.map.lines.length} lines · {analysis.map.ports.length} ports
        </div>
      </header>
      <div className="tab-body">
        <div className="label">Adapters</div>
        <ul className="adapters">
          {analysis.adapters.length === 0 && <li className="empty">None configured.</li>}
          {analysis.adapters.map((p) => (
            <li key={p.name}>
              <code>{p.name}</code> {p.error ? <span className="status status-violation">{p.error}</span> : <span>{p.describe?.commands.join(", ")} · {p.source}</span>}
            </li>
          ))}
        </ul>
        <div className="label">Errors ({errors.length})</div>
        <FindingList findings={errors} onSelect={onSelect} />
        <div className="label">Warnings ({warnings.length})</div>
        <FindingList findings={warnings} onSelect={onSelect} />
      </div>
    </>
  );
}

export function Inspector({ state, analysis, selection, onSelect, editing, setEditing, onNewBox, onDelete }: Props) {
  return (
    <aside className="inspector">
      {!selection && <Overview analysis={analysis} onSelect={onSelect} />}
      {selection?.kind === "box" && <BoxInspector key={selection.id} state={state} analysis={analysis} id={selection.id} onSelect={onSelect} editing={editing} setEditing={setEditing} onNewBox={onNewBox} onDelete={onDelete} />}
      {selection?.kind === "line" && <LineInspector analysis={analysis} from={selection.from} to={selection.to} onSelect={onSelect} />}
      {selection?.kind === "file" && (
        <>
          <header className="inspector-head">
            <div className="inspector-title">Unmapped file</div>
            <div className="inspector-sub">
              <code>{selection.file}</code>
            </div>
          </header>
          <div className="tab-body">
            <p className="hint">No box covers this file. Start a new box with it, or open a box and edit its covers.</p>
            <div className="unmapped-actions">
              <button className="button" onClick={() => onNewBox({ covers: [selection.file] })}>
                New box with this file
              </button>
              {selection.file.includes("/") && (
                <button className="button button-quiet" onClick={() => onNewBox({ covers: [`${selection.file.slice(0, selection.file.lastIndexOf("/"))}/**`] })}>
                  New box with its folder
                </button>
              )}
              <button className="button button-quiet" onClick={() => window.codemap.revealFile(selection.file)}>
                Reveal in Finder
              </button>
            </div>
          </div>
        </>
      )}
    </aside>
  );
}
