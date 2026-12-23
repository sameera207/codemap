import { useContext, useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { Analysis, ChangeNote, ChangeNoteKind, Component, Codebase, Finding, PortField } from "@codemap/core";
import type { ComponentEdit, EditorState } from "../shared/state";
import { CodeActionsContext } from "./CodeActions";
import type { Selection } from "./App";
import { KIND_LABEL } from "./ComponentNode";
import { ENTRY, EntryNoun, entryNoun } from "./nouns";
import { CoversEditor } from "./CoversEditor";
import { RemoveDialog } from "./RemoveDialog";
import type { NewComponentSeed } from "./NewComponentDialog";
import { changeScope, codebaseColor, covers, goalMerges, isCross, isExternal, isPlanned, isTypeOnly, nestingParent, pairLines, parentLine, type LineStatus } from "./graph";

interface Props {
  onNewComponent(seed: NewComponentSeed): void;
  onDelete(id: string): void;
  /** Open the Describe dialog: group a component's files into nested components. */
  onDescribe(id: string): void;
  editing: boolean;
  setEditing(v: boolean): void;
  state: EditorState;
  analysis: Analysis;
  selection: Selection | undefined;
  onSelect(sel: Selection): void;
  /** Containers open in place on the system canvas, and opening or closing one. */
  open: ReadonlySet<string>;
  onToggleOpen(id: string): void;
  /** A virtual container was made a plain component. */
  onMadeComponent(id: string): void;
  /** Show a container on its own (its L3 view). */
  onFocus(id: string): void;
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

/**
 * L4 and drilling in, under a component's description: Open in editor ⌘O (primary), Drill in ↵ when it has nested
 * components. A planned component with no files yet offers Build with Codemap instead.
 */
function CodeButtons({ component, files, nested }: { component: Component; files: number; nested: boolean }) {
  const actions = useContext(CodeActionsContext);
  const [copied, setCopied] = useState(false);
  const unbuilt = component.status === "planned" && files === 0;
  return (
    <div className="inspector-actions">
      {unbuilt ? (
        <button
          className="button"
          onClick={async () => {
            await window.codemap.copyText(`/codemap:build ${component.id}`);
            setCopied(true);
            setTimeout(() => setCopied(false), 2500);
          }}
          title="Copies /codemap:build for Claude Code: it plans from the goal, then builds after you approve"
        >
          {copied ? "Copied /codemap:build" : "Build with Codemap"}
        </button>
      ) : (
        <button className="button" onClick={() => actions.openCode(component.id)} title="Open its code in your editor (⌘O)">
          Open in editor <kbd>⌘O</kbd>
        </button>
      )}
      {nested && (
        <button className="button button-quiet" onClick={() => actions.drill(component.id)} title="Show or hide its nested components (Enter)">
          Nested ↵
        </button>
      )}
    </div>
  );
}

/** A file (at a line, for a violation) that opens in the user's editor; ⌥-click reveals it in Finder instead. */
export function FileLink({ file, line, className = "link" }: { file: string; line?: number; className?: string }) {
  const actions = useContext(CodeActionsContext);
  return (
    <button
      className={className}
      onClick={(e) => (e.altKey ? void window.codemap.revealFile(file) : actions.openFile(file, line))}
      title={`Open in your editor${line ? ` at line ${line}` : ""} (⌥-click: reveal in Finder)`}
    >
      {file}
      {line ? `:${line}` : ""}
    </button>
  );
}

function FindingList({ findings, onSelect }: { findings: Finding[]; onSelect(sel: Selection): void }) {
  if (!findings.length) return <div className="empty">Nothing to report.</div>;
  return (
    <ul className="findings">
      {findings.map((f, i) => (
        <li key={i} className={`finding finding-${f.severity}`}>
          <span className="finding-check">{f.check}</span>
          <span className="finding-msg">{f.message}</span>
          {f.file && f.check !== "unmapped" && <FileLink file={f.file} line={f.line} />}
          {f.target && (
            <button className="link" onClick={() => onSelect({ kind: "component", id: f.target! })}>
              → {f.target}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Component title + description, with an inline form that writes `label` / `description` to the frontmatter. */
function ComponentHeader({
  component,
  files,
  editing,
  setEditing,
  onDelete,
  components,
  codebases,
  mapRoot,
  onMoved,
  changes,
  onSelect,
}: {
  changes: Analysis["map"]["changes"];
  onSelect(sel: Selection): void;
  codebases: Codebase[];
  component: Component;
  files: number;
  editing: boolean;
  setEditing(v: boolean): void;
  onDelete(id: string): void;
  components: Component[];
  mapRoot: string;
  onMoved(id: string): void;
}) {
  const [label, setLabel] = useState(component.label);
  const [parent, setParent] = useState(component.parent ?? "");
  const [planned, setPlanned] = useState(component.status === "planned");
  const [goal, setGoal] = useState(component.goal ?? "");
  const [codebase, setCodebase] = useState(component.codebase ?? "");
  const [change, setChange] = useState(component.change ?? "");
  const [copied, setCopied] = useState<"build" | "brief">();
  const [moveProblem, setMoveProblem] = useState<string>();
  const moving = parent !== (component.parent ?? "");
  const newId = parent ? `${parent}/${component.id.split("/").pop()}` : component.id.split("/").pop()!;
  const [description, setDescription] = useState(component.description ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const labelRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) return;
    setLabel(component.label);
    setDescription(component.description ?? "");
    setParent(component.parent ?? "");
    setPlanned(component.status === "planned");
    setGoal(component.goal ?? "");
    setCodebase(component.codebase ?? "");
    setChange(component.change ?? "");
    setError(undefined);
    labelRef.current?.select();
  }, [editing]);

  useEffect(() => {
    if (!moving) return setMoveProblem(undefined);
    let live = true;
    void window.codemap.checkMoveComponent(component.id, parent || undefined).then((p) => live && setMoveProblem(p));
    return () => {
      live = false;
    };
  }, [parent, moving, component.id]);

  const save = async () => {
    const update: ComponentEdit = {};
    if (label.trim() !== component.label) update.label = label;
    if (description.trim() !== (component.description ?? "")) update.description = description;
    if (planned !== (component.status === "planned")) update.status = planned ? "planned" : null;
    if (goal.trim() !== (component.goal ?? "")) update.goal = goal;
    // Only a planned component is part of a change; building it (unticking Planned) takes it out.
    const nextChange = planned ? change : "";
    if (nextChange !== (component.change ?? "")) update.change = nextChange || null;
    // Only a component at the top level picks its codebase; inside another component it takes that component's.
    if (!parent && codebase !== (component.codebase ?? "")) update.codebase = codebase || null;
    if (!Object.keys(update).length && !moving) return setEditing(false);
    if (moving && moveProblem) return;
    setSaving(true);
    try {
      // Move first, so the label/description edit lands on the component's new file.
      const id = moving ? await window.codemap.moveComponent(component.id, parent || undefined) : component.id;
      if (Object.keys(update).length) await window.codemap.updateComponent(id, update);
      setEditing(false);
      if (id !== component.id) onMoved(id);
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
    const inGoal = (e.target as HTMLElement).id === "component-goal";
    if (e.key === "Enter" && !e.shiftKey && (!inGoal || e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void save();
    }
  };

  if (editing) {
    return (
      <header className="inspector-head">
        <div className="edit-form" onKeyDown={onKey}>
          <label htmlFor="component-label">Label</label>
          <input id="component-label" ref={labelRef} value={label} onChange={(e) => setLabel(e.target.value)} disabled={saving} />
          <label htmlFor="component-desc">Description</label>
          <textarea
            id="component-desc"
            value={description}
            placeholder="One line: what this component is for"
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
              <label htmlFor="component-goal">Goal</label>
              <textarea
                id="component-goal"
                className="goal-input"
                rows={5}
                value={goal}
                placeholder="What should this component do? What should it offer other components, and what should it use?"
                onChange={(e) => setGoal(e.target.value)}
                disabled={saving}
              />
              {planned && changes.length > 0 && (
                <>
                  <label htmlFor="component-change">Part of change</label>
                  <ChangeSelect id="component-change" value={change} onChange={setChange} changes={changes} disabled={saving} />
                </>
              )}
            </>
          )}
          <label htmlFor="component-parent">Inside</label>
          <select id="component-parent" value={parent} onChange={(e) => setParent(e.target.value)} disabled={saving}>
            <option value="">Top level</option>
            {components
              .filter((b) => b.id !== component.id && !b.id.startsWith(component.id + "/"))
              .map((b) => (
                <option key={b.id} value={b.id}>
                  {"  ".repeat(b.id.split("/").length - 1)}
                  {b.label}
                </option>
              ))}
          </select>
          <label htmlFor="component-codebase">Codebase</label>
          {parent ? (
            <div className="field-note">
              Same as {components.find((b) => b.id === parent)?.label ?? parent}:{" "}
              <b>{codebases.find((c) => c.id === components.find((b) => b.id === parent)?.codebase)?.name ?? "this repo"}</b>. Nested components use their
              parent's codebase.
            </div>
          ) : (
            <CodebaseSelect id="component-codebase" codebases={codebases} value={codebase} onChange={setCodebase} disabled={saving} />
          )}
          {moving && (
            <div className={moveProblem ? "text-error field-note" : "field-note"}>
              {moveProblem ?? (
                <>
                  Moves to <code>{mapRoot}/{newId}/</code>; its ID becomes <code>{newId}</code>, and nested components, {entryNoun(component.kind, 2)} and other components' lines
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
              ID <code>{component.id}</code> stays the same; saved to <code>{component.file}</code>.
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
          {component.label}
          {component.dragons && <span className="dragons-mark"> ⚠ here be dragons</span>}
        </div>
        <button className="button button-quiet" onClick={() => setEditing(true)} title="Rename or describe this component">
          Edit
        </button>
        <button className="button button-quiet button-danger-quiet" onClick={() => onDelete(component.id)} title="Delete this component (⌘⌫); source files stay">
          Delete
        </button>
      </div>
      <div className="inspector-sub">
        <code>{component.id}</code> · {KIND_LABEL[component.kind]} · {isExternal(codebases, component) ? "other repo" : `${files} file${files === 1 ? "" : "s"}`}
      </div>
      {component.codebase && <CodebaseLine codebases={codebases} component={component} />}
      <div className={`inspector-desc ${component.description ? "" : "empty-desc"}`}>{component.description ?? "No description."}</div>
      <CodeButtons component={component} files={files} nested={components.some((b) => b.parent === component.id)} />
      {component.status === "planned" && (
        <div className="planned-panel">
          <div className="planned-head">
            <span className="planned-badge">planned</span>
            <span className="field-note">Not built yet</span>
            {component.change && (
              <button className="link change-tag" onClick={() => onSelect({ kind: "change", id: component.change! })} title="Part of this change">
                {changeTitle(changes, component.change)}
              </button>
            )}
          </div>
          {component.goal ? <div className="goal-text">{component.goal}</div> : <div className="empty-desc">No goal yet. Click Edit to describe what to build.</div>}
          <div className="edit-actions">
            <button
              className="button"
              disabled={!component.goal}
              onClick={async () => {
                await window.codemap.copyText(`/codemap:build ${component.id}`);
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
                await window.codemap.copyBrief(component.id);
                setCopied("brief");
                setTimeout(() => setCopied(undefined), 2500);
              }}
              title="Copies the brief (goal, location, what it can call, rules) to give to an epic planner or any other skill"
            >
              Copy brief
            </button>
          </div>
          <div className="field-note planned-note">
            {copied === "build" ? (
              <>
                Copied <code>/codemap:build {component.id}</code>: paste it into Claude Code.
              </>
            ) : copied === "brief" ? (
              <>Copied the brief: paste it into your planner, or run <code>codemap brief {component.id}</code>.</>
            ) : (
              <>
                Build it with Codemap, or hand the brief to another skill. Claude also gets it when a prompt names this component. To say how it
                works with other components, drag from its right edge to another component (or from another component to it) and describe the connection.
              </>
            )}
          </div>
        </div>
      )}
      {component.status !== "planned" && component.goal && (
        <details className="goal-details">
          <summary>Original goal</summary>
          <div className="goal-text">{component.goal}</div>
        </details>
      )}
    </header>
  );
}

const changeTitle = (changes: Analysis["map"]["changes"], id: string) => changes.find((c) => c.id === id)?.title ?? id;

/** Electron prefixes IPC errors with the channel; keep just the message. */
const ipcMessage = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

/**
 * Open goals: agreed changes to this component's architecture, not built yet. Each can be handed to Claude
 * (`/codemap:build <component>#<goal>`), and is removed once built so the list stays short.
 */
function GoalsPanel({ component, components, changes, onSelect }: { component: Component; components: Component[]; changes: Analysis["map"]["changes"]; onSelect(sel: Selection): void }) {
  const goals = component.goals ?? [];
  const [change, setChange] = useState("");
  const label = (id: string) => components.find((b) => b.id === id)?.label ?? id;
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string>();
  const [removing, setRemoving] = useState<string>();
  const [folding, setFolding] = useState<string>();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState<string>();

  useEffect(() => {
    setAdding(false);
    setEditingId(undefined);
    setRemoving(undefined);
    setFolding(undefined);
    setError(undefined);
  }, [component.id]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await action();
      setAdding(false);
      setEditingId(undefined);
      setRemoving(undefined);
      setFolding(undefined);
      setDraft("");
    } catch (e) {
      setError(ipcMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    draft.trim() &&
    void run(async () => {
      if (!editingId) return window.codemap.addGoal(component.id, draft, change || undefined);
      const goal = goals.find((g) => g.id === editingId);
      if (draft !== goal?.text) await window.codemap.updateGoal(component.id, editingId, draft);
      if (change !== (goal?.change ?? "")) await window.codemap.setGoalChange(component.id, editingId, change || null);
    });
  const cancel = () => {
    setAdding(false);
    setEditingId(undefined);
    setError(undefined);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") cancel();
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      save();
    }
  };
  const form = (
    <div className="edit-form goal-form" onKeyDown={onKey}>
      <textarea
        className="goal-input"
        rows={4}
        autoFocus
        value={draft}
        placeholder={`What should change? E.g. a new ${entryNoun(component.kind)} other components call, a connection to another component, or a nested component.`}
        onChange={(e) => setDraft(e.target.value)}
        disabled={busy}
      />
      {changes.length > 0 && <ChangeSelect value={change} onChange={setChange} changes={changes} disabled={busy} />}
      <div className="edit-actions">
        <button className="button" onClick={save} disabled={busy || !draft.trim()}>
          {busy ? "Saving…" : editingId ? "Save" : "Add goal"}
        </button>
        <button className="button button-quiet" onClick={cancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </div>
  );

  return (
    <section className="goals-panel">
      <div className="label label-row">
        <span>Goals{goals.length ? ` (${goals.length})` : ""}</span>
        {!adding && !editingId && (
          <button
            className="link"
            onClick={() => {
              setDraft("");
              setChange("");
              setAdding(true);
            }}
          >
            + Add goal
          </button>
        )}
      </div>
      {!goals.length && !adding && (
        <div className="field-note">
          No open goals. Add one for an agreed change to this component's architecture that isn't built yet: a new {entryNoun(component.kind)}, a connection or a nested
          component. Then drag from this component to another to plan the connections it needs. A goal is removed from the map once built.
        </div>
      )}
      <ul className="goal-list">
        {goals.map((g) => (
          <li key={g.id} className="goal-item">
            <div className="goal-item-head">
              <code>#{g.id}</code>
              {g.change && (
                <button className="link change-tag" onClick={() => onSelect({ kind: "change", id: g.change! })} title="Part of this change">
                  {changeTitle(changes, g.change)}
                </button>
              )}
              {editingId !== g.id && (
                <span className="goal-actions">
                  <button
                    className="link"
                    title="Copies /codemap:build for this goal: Claude proposes a plan, builds it after you approve, then removes the goal"
                    onClick={async () => {
                      await window.codemap.copyText(`/codemap:build ${component.id}#${g.id}`);
                      setCopied(g.id);
                      setTimeout(() => setCopied(undefined), 2500);
                    }}
                  >
                    Build with Codemap
                  </button>
                  <button
                    className="link"
                    onClick={() => {
                      setDraft(g.text);
                      setChange(g.change ?? "");
                      setAdding(false);
                      setEditingId(g.id);
                    }}
                  >
                    Edit
                  </button>
                  <button className="link link-danger" onClick={() => setRemoving(g.id)} title="Remove this goal from the map (it's built, or no longer wanted)">
                    Remove
                  </button>
                </span>
              )}
            </div>
            {editingId === g.id ? form : <div className="goal-text">{g.text}</div>}
            {component.lines.some((l) => l.goal === g.id) && (
              <ul className="goal-lines">
                {component.lines
                  .filter((l) => l.goal === g.id)
                  .map((l) => (
                    <li key={`${l.to}:${l.via ?? ""}`}>
                      <button className="link" onClick={() => onSelect({ kind: "line", from: l.from, to: l.to })}>
                        → {label(l.to)}
                        {l.via ? ` via ${l.via}` : ""}
                      </button>
                      {l.note && <span className="field-note"> {l.note}</span>}
                    </li>
                  ))}
              </ul>
            )}
            {component.lines.some((l) => l.remove === g.id) && (
              <ul className="goal-lines goal-removals">
                {component.lines
                  .filter((l) => l.remove === g.id)
                  .map((l) => (
                    <li key={`${l.to}:${l.via ?? ""}`}>
                      <button className="link" onClick={() => onSelect({ kind: "line", from: l.from, to: l.to })} title="This connection works today; the goal removes it">
                        ✕ {label(l.to)}
                        {l.via ? ` via ${l.via}` : ""}
                      </button>
                      <span className="field-note"> removed</span>
                    </li>
                  ))}
              </ul>
            )}
            {removing === g.id &&
              (() => {
                const n = component.lines.filter((l) => l.goal === g.id).length;
                // Connections the goal removes: built, they go; dropped, they stay as they work today.
                const r = component.lines.filter((l) => l.remove === g.id).length;
                const them = (k: number) => (k === 1 ? "the connection it removes" : `the ${k} connections it removes`);
                const remove = (lines: "keep" | "drop", notes?: "fold" | "keep") => void run(() => window.codemap.removeGoal(component.id, g.id, lines, notes));
                // Lines planned for the goal that a line working today already covers: they merge into it, and the
                // engineer chooses whether the goal's note is folded into that line's note.
                const merges = goalMerges(component.lines, component.id, g.id).filter((m) => m.note);
                if (folding === g.id && merges.length)
                  return (
                    <div className="goal-confirm goal-fold">
                      {merges.map((m) => (
                        <div key={`${m.to}>${m.via ?? ""}`} className="fold-line">
                          <span>
                            {component.id} → {label(m.to)}
                            {m.via ? ` via ${m.via}` : ""} already works. Fold this goal's note into how it works?
                          </span>
                          <div className="fold-notes">
                            <div>
                              <span className="field-note">Today:</span> {m.existingNote ?? <em>no note</em>}
                            </div>
                            <div>
                              <span className="field-note">Goal adds:</span> {m.note}
                            </div>
                          </div>
                        </div>
                      ))}
                      <button className="button" onClick={() => remove("keep", "fold")} disabled={busy}>
                        Fold {merges.length === 1 ? "the note" : "the notes"} in
                      </button>
                      <button className="button button-quiet" onClick={() => remove("keep", "keep")} disabled={busy}>
                        Keep {merges.length === 1 ? "the line's note" : "the lines' notes"}
                      </button>
                      <button className="button button-quiet" onClick={() => setFolding(undefined)} disabled={busy}>
                        Back
                      </button>
                    </div>
                  );
                return (
                  <div className="goal-confirm">
                    <span>Remove this goal from the map?</span>
                    {r ? (
                      <>
                        <button
                          className="button"
                          onClick={() => (merges.length ? setFolding(g.id) : remove("keep"))}
                          disabled={busy}
                          title="Only once the code no longer uses them: run /codemap:build, or mark-built, which checks"
                        >
                          It's built: delete {them(r)}
                        </button>
                        <button className="button button-danger" onClick={() => remove("drop")} disabled={busy} title="The connections it would have removed stay as they are">
                          Drop it: keep {them(r)}
                        </button>
                      </>
                    ) : n ? (
                      <>
                        <button
                          className="button"
                          onClick={() => (merges.length ? setFolding(g.id) : remove("keep"))}
                          disabled={busy}
                          title="Its connections become ordinary lines, checked against the code"
                        >
                          It's built: keep {n === 1 ? "its connection" : `its ${n} connections`}
                        </button>
                        <button className="button button-danger" onClick={() => remove("drop")} disabled={busy}>
                          Drop it and {n === 1 ? "its connection" : `its ${n} connections`}
                        </button>
                      </>
                    ) : (
                      <button className="button button-danger" onClick={() => remove("keep")} disabled={busy}>
                        Remove
                      </button>
                    )}
                    <button className="button button-quiet" onClick={() => { setRemoving(undefined); setFolding(undefined); }} disabled={busy}>
                      Cancel
                    </button>
                  </div>
                );
              })()}
            {copied === g.id && (
              <div className="field-note">
                Copied <code>/codemap:build {component.id}#{g.id}</code>: paste it into Claude Code.
              </div>
            )}
          </li>
        ))}
      </ul>
      {adding && form}
      {error && <div className="text-error">{error}</div>}
    </section>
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

/** Where a component's code lives when it names a codebase: its name, repo URL and local checkout. */
function CodebaseLine({ codebases, component }: { codebases: Codebase[]; component: Component }) {
  const c = codebases.find((x) => x.id === component.codebase);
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

/**
 * A planned repo (spec §6): its components are kept in the workspace until the repo exists, and building any of
 * them needs the repo first. Link offers to pick its checkout or create a folder for it.
 */
/** This repo's own components, and a planned repo's (kept in the workspace), are edited here; another repo's aren't. */
export const editableHere = (analysis: Analysis, id: string) => {
  const f = analysis.map.components.find((c) => c.id === id)?.foreign;
  return !f || !!f.planned;
};

export function PlannedRepoBanner({ analysis, codebase }: { analysis: Analysis; codebase: string }) {
  const cb = analysis.map.codebases.find((c) => c.id === codebase);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string>();
  if (!cb?.workspace || cb.workspace.status !== "planned") return null;
  const link = async () => {
    setBusy(true);
    setNote(undefined);
    try {
      const r = await window.codemap.linkPlanned(cb.workspace!.repoId, url);
      if (r)
        setNote(
          `Moved ${r.moved.length} component${r.moved.length === 1 ? "" : "s"} into ${r.root}${r.branch ? (r.createdBranch ? `, on a new branch ${r.branch}` : `, on ${r.branch}`) : ""}. Commit them when you're ready.`,
        );
    } catch (e) {
      setNote((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
    }
    setBusy(false);
  };
  return (
    <div className="planned-repo-banner">
      <div>
        <b>{cb.name}</b> has no repo yet. Its planned components are kept in the workspace; building one needs the repo first.
      </div>
      <div className="cover-add">
        <input value={url} placeholder="Git URL (optional, any host)" onChange={(e) => setUrl(e.target.value)} disabled={busy} />
        <button className="button button-small" disabled={busy} onClick={() => void link()} title="Pick its checkout, or create an empty folder for a new repo">
          Link a repo…
        </button>
      </div>
      {note && <div className="field-note">{note}</div>}
    </div>
  );
}

/**
 * A component from another repo's own map, joined in by the workspace (docs/specs/multi-repo.md §4): read-only
 * here. Its map is changed in its own repo ("Open its map"); a planned repo's components live in the workspace.
 */
function ForeignInspector({ analysis, id, onSelect }: { analysis: Analysis; id: string; onSelect(sel: Selection): void }) {
  const component = analysis.map.components.find((b) => b.id === id);
  if (!component?.foreign) return <div className="empty">Component {id} no longer exists.</div>;
  const f = component.foreign;
  const codebase = analysis.map.codebases.find((c) => c.id === f.codebase);
  const repo = analysis.workspace?.repos.find((r) => r.id === codebase?.workspace?.repoId);
  const label = (cid: string) => analysis.map.components.find((c) => c.id === cid)?.label ?? cid;
  const outLines = analysis.map.lines.filter((l) => l.from === id);
  const inLines = analysis.map.lines.filter((l) => l.to === id);
  const kids = analysis.map.components.filter((b) => b.parent === id);
  return (
    <>
      <header className="inspector-head">
        <div className="inspector-title">{component.label}</div>
        <div className="inspector-sub">
          <code>{f.id}</code> · {component.kind} · in {codebase?.name ?? f.codebase} · <span className="map-path">{f.version}</span>
        </div>
        {component.description && <div className="inspector-desc">{component.description}</div>}
        <div className="inspector-actions">
          {repo?.status === "checked-out" && repo.root && (
            <button className="button" onClick={() => void window.codemap.openMap(repo.root!)} title="Its map is kept in its own repo: change it there">
              Open its map
            </button>
          )}
          <button className="button button-quiet" onClick={() => void window.codemap.copyText(id)} title="How a line from this repo names it">
            Copy <code>{id}</code>
          </button>
        </div>
      </header>
      <div className="tab-body">
        <p className="hint">
          {f.planned
            ? "Planned, in a repo that doesn't exist yet: it's kept in the workspace until the repo is linked (Settings → Repos)."
            : repo?.status === "fetched"
              ? "From its repo's default branch, fetched read-only. Clone the repo to change its map."
              : "From its repo's own map, read-only here. Open its map to change it."}
        </p>
        {component.status === "planned" && component.goal && (
          <>
            <div className="label">Goal</div>
            <div className="field-note">{component.goal}</div>
          </>
        )}
        {(component.goals?.length ?? 0) > 0 && (
          <>
            <div className="label">Open goals</div>
            <ul className="plain-list">
              {component.goals!.map((g) => (
                <li key={g.id}>{g.text}</li>
              ))}
            </ul>
          </>
        )}
        <div className="label">Ports ({component.ports.length})</div>
        <ul className="plain-list">
          {component.ports.length === 0 && <li className="empty">None.</li>}
          {component.ports.map((p) => (
            <li key={p.name}>
              <b>{p.name}</b>
              {p.version && <span className="map-path"> v{p.version}</span>}
              <span className="map-path"> · {p.operations.map((o) => o.name).join(", ") || "no operations"}</span>
            </li>
          ))}
        </ul>
        {kids.length > 0 && (
          <>
            <div className="label">Nested ({kids.length})</div>
            <ul className="plain-list">
              {kids.map((k) => (
                <li key={k.id}>
                  <button className="link" onClick={() => onSelect({ kind: "component", id: k.id })}>
                    {k.label}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="label">Lines</div>
        <ul className="plain-list">
          {outLines.length + inLines.length === 0 && <li className="empty">None.</li>}
          {outLines.map((l) => (
            <li key={`o${l.to}${l.via ?? ""}`}>
              <button className="link" onClick={() => onSelect({ kind: "line", from: l.from, to: l.to })}>
                → {label(l.to)}
              </button>
              {l.via && <span className="map-path"> via {l.via}</span>}
              {l.note && <div className="field-note">{l.note}</div>}
            </li>
          ))}
          {inLines.map((l) => (
            <li key={`i${l.from}${l.via ?? ""}`}>
              <button className="link" onClick={() => onSelect({ kind: "line", from: l.from, to: l.to })}>
                ← {label(l.from)}
              </button>
              {l.via && <span className="map-path"> via {l.via}</span>}
              {l.note && <div className="field-note">{l.note}</div>}
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}

function ComponentInspector({
  state,
  analysis,
  id,
  onSelect,
  editing,
  setEditing,
  onNewComponent,
  onDelete,
  onDescribe,
}: {
  onNewComponent(seed: NewComponentSeed): void;
  onDelete(id: string): void;
  onDescribe(id: string): void;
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
  const component = analysis.map.components.find((b) => b.id === id);
  if (!component) return <div className="empty">Component {id} no longer exists.</div>;
  const files = analysis.filesByComponent[id] ?? [];
  const nestedKids = analysis.map.components.filter((b) => b.parent === id);
  const externalName = isExternal(analysis.map.codebases, component) ? (analysis.map.codebases.find((c) => c.id === component.codebase)?.name ?? component.codebase) : undefined;
  const own = analysis.findings.filter((f) => f.component === id);
  const incoming = analysis.findings.filter((f) => f.target === id && f.component !== id);
  const outLines = analysis.map.lines.filter((l) => l.from === id);
  const inLines = analysis.map.lines.filter((l) => l.to === id);
  const lineStatus = (from: string, to: string) => {
    const l = analysis.map.lines.find((x) => x.from === from && x.to === to)!;
    return analysis.observed.some((o) => covers(l, o))
      ? "present"
      : isPlanned(analysis.map.components, l)
        ? "planned"
        : isCross(analysis.map.components, analysis.map.codebases, l)
          ? "cross"
          : "declared";
  };

  return (
    <>
      {component.foreign?.planned && <PlannedRepoBanner analysis={analysis} codebase={component.foreign.codebase} />}
      <ComponentHeader
        component={component}
        files={files.length}
        editing={editing}
        setEditing={setEditing}
        onDelete={onDelete}
        components={analysis.map.components}
        codebases={analysis.map.codebases}
        mapRoot={analysis.config.mapRoot}
        onMoved={(newId) => onSelect({ kind: "component", id: newId })}
        changes={analysis.map.changes}
        onSelect={onSelect}
      />
      {/* A planned component is built from its own goal; goals are for changes once it exists. */}
      {!editing && (component.status !== "planned" || !!component.goals?.length) && <GoalsPanel component={component} components={analysis.map.components} changes={analysis.map.changes} onSelect={onSelect} />}
      <div className="tabs">
        {(["files", "ports", "health"] as const).map((t) => (
          <button key={t} className={`tab ${tab === t ? "active" : ""}`} onClick={() => setTab(t)}>
            {t === "files" ? "Files" : t === "ports" ? `${EntryNoun(component.kind, 2)} (${component.ports.length})` : `Health (${own.length + incoming.length})`}
          </button>
        ))}
      </div>
      <div className="tab-body">
        {tab === "files" && (
          <>
            <div className="label label-row">
              <span>Covers</span>
              {!draftCovers && (
                <button className="link" onClick={() => setDraftCovers(component.covers)}>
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
                  componentId={id}
                  unmapped={analysis.unmapped}
                  disabled={savingCovers}
                  labels={Object.fromEntries(analysis.map.components.map((b) => [b.id, b.label]))}
                />
                <div className="edit-actions">
                  <button
                    className="button"
                    disabled={savingCovers}
                    onClick={async () => {
                      setSavingCovers(true);
                      setCoversError(undefined);
                      try {
                        await window.codemap.updateComponent(id, { covers: draftCovers });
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
                {component.covers.length === 0 && <div className="empty">No covers: a grouping component.</div>}
                {externalName && component.covers.length > 0 && <div className="field-note">Paths in the {externalName} repo; not checked from here.</div>}
                <ul className="covers">
                  {(state.coverStats[id] ?? []).map((c) => (
                    <li key={c.glob} className={c.count === 0 && component.status !== "planned" && !externalName ? "stale" : ""}>
                      <code>{c.glob}</code>
                      {!externalName && <span className="count">{c.glob.startsWith("!") ? `excludes ${c.count}` : c.count}</span>}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {state.describe?.component === id && (
              <div className="describe-pending">
                <span>{state.describe.groups ? "Claude proposed nested components for this component." : "Describe was asked for this component."}</span>
                <button className="button" onClick={() => onDescribe(id)}>
                  Review
                </button>
              </div>
            )}
            {/* Nesting stops one level below a component (D26): a nested component's structure is its code. */}
            {nestingParent(analysis.map.components, id) ? (
              <div className="field-note">Nested in {analysis.map.components.find((b) => b.id === nestingParent(analysis.map.components, id))?.label}: components nest one level deep, so its structure is its code.</div>
            ) : (
            <div className="nested-actions">
              <button className="button button-quiet nested-button" onClick={() => onNewComponent({ parent: id })}>
                + Nested component inside {component.label}
              </button>
              {component.status !== "planned" && !externalName && files.length > 1 && (
                <button
                  className="button button-quiet nested-button"
                  onClick={() => onDescribe(id)}
                  title="Group the files it has today into nested components, with the lines the code needs"
                >
                  Describe structure…
                </button>
              )}
            </div>
            )}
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
            {nestedKids.length > 0 && (
              <>
                <div className="label">Nested components ({nestedKids.length})</div>
                <ul className="plain-list">
                  {nestedKids.map((k) => (
                    <li key={k.id} className="list-row">
                      <button className="link" onClick={() => onSelect({ kind: "component", id: k.id })}>
                        {k.label}
                      </button>
                      <span className="map-path">{analysis.filesByComponent[k.id]?.length ?? 0} files</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <div className="label">Owned files ({files.length})</div>
            <ul className="file-list">
              {files.map((f) => (
                <li key={f}>
                  <FileLink file={f} className="file" />
                </li>
              ))}
            </ul>
          </>
        )}
        {tab === "ports" && (
          <>
            {component.ports.length === 0 && <div className="empty">No {entryNoun(component.kind, 2)}. Other components reach this one only through lines.</div>}
            {component.ports.map((p) => (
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
            <div className="label">Findings in {component.label}</div>
            <FindingList findings={own} onSelect={onSelect} />
            <div className="label">Violations into {component.label}</div>
            <FindingList findings={incoming} onSelect={onSelect} />
          </>
        )}
      </div>
    </>
  );
}

/** What a line to another repo's port compares as (spec §4.1), with Accept and Plan the fix. */
function CrossRepoPanel({ analysis, from, to }: { analysis: Analysis; from: string; to: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const lines = analysis.crossRepo?.filter((c) => c.from === from && c.to === to) ?? [];
  if (!lines.length || analysis.map.components.find((c) => c.id === from)?.foreign) return null;
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await f();
    } catch (e) {
      setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
    }
    setBusy(false);
  };
  const TEXT: Record<string, string> = {
    ok: "As recorded when it was built.",
    updated: "Changed since it was recorded, in ways that don't break this line.",
    broken: "Changed since it was recorded, in ways that break this line.",
    moved: "The port is now on another component.",
    removed: "The other repo no longer offers this port.",
    missing: "The other repo has no such component.",
    waiting: "Not built yet in the other repo: the line waits for it.",
    arrived: "The port this line waited for is built.",
    unrecorded: "Nothing records which version of the port this repo was built against.",
    "not-checked": "The other repo's map can't be read here, so this line isn't checked.",
  };
  return (
    <div className="tab-body cross-panel">
      {lines.map((l) => (
        <div key={l.via ?? ""}>
          <div className="label">
            Other repo · {l.codebase}
            {l.version && <span className="map-path"> · {l.version}</span>}
          </div>
          <div className={`field-note${l.status === "broken" || l.status === "removed" || l.status === "missing" ? " text-error" : ""}`}>
            {TEXT[l.status]}
            {(l.recorded || l.current) && (
              <span className="map-path">
                {" "}
                Recorded {l.recorded ?? "—"}, now {l.current ?? "—"}.
              </span>
            )}
          </div>
          {(l.breaking?.length || l.nonBreaking?.length) && (
            <ul className="plain-list">
              {l.breaking?.map((c) => (
                <li key={c} className="text-error">
                  {c}
                </li>
              ))}
              {l.nonBreaking?.map((c) => <li key={c}>{c}</li>)}
            </ul>
          )}
          <div className="modal-actions-row">
            {l.via && ["updated", "moved", "unrecorded", "arrived", "broken"].includes(l.status) && (
              <button className="button button-small" disabled={busy} onClick={() => void run(() => window.codemap.approveUse(`${l.codebase}:${l.via}`))} title={l.status === "broken" ? "Once this repo is adapted to the change" : "Record the port as it is now"}>
                {l.status === "broken" ? "Accept (adapted)" : l.status === "moved" ? "Accept and re-point" : "Accept"}
              </button>
            )}
            {(l.status === "broken" || l.status === "removed" || l.status === "missing") && (
              <button
                className="button button-quiet button-small"
                disabled={busy}
                onClick={() =>
                  void run(() =>
                    window.codemap.addGoal(
                      from,
                      l.status === "broken"
                        ? `Adapt to ${l.codebase}'s change to ${l.via}${l.current ? ` (${l.current})` : ""}: ${l.breaking?.join("; ")}`
                        : `Stop using ${l.to}${l.via ? ` via ${l.via}` : ""}: ${l.codebase} no longer offers it`,
                    ),
                  )
                }
                title="Add a goal to the component this line starts from"
              >
                Plan the fix
              </button>
            )}
          </div>
        </div>
      ))}
      {error && <div className="text-error field-note">{error}</div>}
    </div>
  );
}

function LineInspector({ analysis, from, to, onSelect }: { analysis: Analysis; from: string; to: string; onSelect(sel: Selection): void }) {
  // The line that works today (or, with none, the first one planned), and the lines planned for open goals beside it.
  const pair = pairLines(analysis.map.components, analysis.map.lines, from, to);
  const line = pair.today ?? pair.goals[0];
  const goalLines = pair.goals.filter((l) => l !== line);
  const fromComponent = analysis.map.components.find((b) => b.id === from);
  const observed = line ? analysis.observed.filter((o) => covers(line, o)) : analysis.observed.filter((o) => o.from === from && o.to === to);
  const target = analysis.map.components.find((b) => b.id === to);
  const status: LineStatus = line
    ? observed.length
      ? "present"
      : isPlanned(analysis.map.components, line)
        ? "planned"
        : isCross(analysis.map.components, analysis.map.codebases, line)
          ? "cross"
          : "declared"
    : observed.some((o) => !o.declared)
      ? "violation"
      : "uses";
  const refs = observed.flatMap((o) => o.refs);
  // Drawn by hand (planned, or across codebases): its note can be required and it can be removed here.
  const planned = !!line && (isPlanned(analysis.map.components, line) || isCross(analysis.map.components, analysis.map.codebases, line));
  // Nested components link through their parents (D26): the line to declare, or to draw instead of this one.
  const up = parentLine(analysis.map.components, from, to);
  // A line the code makes is removed by a goal: planned here, it stays until the goal is built.
  const today = pair.today && !planned ? pair.today : undefined;
  const removal = today?.remove ? fromComponent?.goals?.find((g) => g.id === today.remove) : undefined;
  const [removing, setRemoving] = useState(false);
  const [keepError, setKeepError] = useState<string>();

  return (
    <>
      <header className="inspector-head">
        <div className="inspector-title">
          <button className="link" onClick={() => onSelect({ kind: "component", id: from })}>
            {from}
          </button>{" "}
          →{" "}
          <button className="link" onClick={() => onSelect({ kind: "component", id: to })}>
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
      <CrossRepoPanel analysis={analysis} from={from} to={to} />
      <div className="tab-body">
        {status === "violation" && (
          <p className="hint">
            {from} references {to}
            {target?.ports.length ? `, but not through a declared line to one of its ${entryNoun(target.kind, 2)}` : ""}. Refactor through a declared line, or
            propose adding <code>{`{ to: ${up?.to ?? to} }`}</code> to {up?.from ?? from}'s lines
            {up ? " (nested components link through their parents)" : ""}.
          </p>
        )}
        {line && up && (
          <p className="hint hint-warning">
            This line links a nested component past its parent. Draw{" "}
            <button className="link" onClick={() => onSelect({ kind: "component", id: up.from })}>
              {up.from}
            </button>{" "}
            →{" "}
            <button className="link" onClick={() => onSelect({ kind: "component", id: up.to })}>
              {up.to}
            </button>{" "}
            instead: a line covers what's nested in its ends.
          </p>
        )}
        {isTypeOnly(observed) && <p className="hint">Types only: every reference is a type import, so there's no runtime dependency.</p>}
        {status === "declared" && <p className="hint">Declared in the map; no code references it yet.</p>}
        {status === "planned" && line?.goal && (
          <p className="hint">
            Planned for goal{" "}
            <button className="link" onClick={() => onSelect({ kind: "component", id: from })}>
              {from}#{line.goal}
            </button>
            : building the goal makes it real in the code, and it stays as an ordinary line.
          </p>
        )}
        {status === "cross" && <p className="hint">One end is in another codebase, so checks here can't see this connection in the code. The note describes it.</p>}
        {today && removal && (
          <div className="hint hint-removal">
            <div>
              To be removed by goal{" "}
              <button className="link" onClick={() => onSelect({ kind: "component", id: from })}>
                {from}#{removal.id}
              </button>
              : building it takes out the references below, and marking it built deletes this line.
            </div>
            <div className="goal-text">{removal.text}</div>
            <div className="edit-actions">
              <button
                className="button button-quiet button-small"
                onClick={() => {
                  setKeepError(undefined);
                  window.codemap.keepLine({ from, to, via: today.via }).catch((e: Error) => setKeepError(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "")));
                }}
                title="Take the removal off this line; the goal stays open"
              >
                Keep this connection
              </button>
            </div>
            {keepError && <div className="text-error field-note">{keepError}</div>}
          </div>
        )}
        {removing && today && <RemoveDialog analysis={analysis} line={today} refs={refs} onClose={() => setRemoving(false)} onPlanned={() => setRemoving(false)} />}
        {line && (
          <LineNote
            key={`${from}>${to}>${line.via ?? ""}>${line.goal ?? ""}`}
            from={from}
            to={to}
            via={line.via}
            goal={line.goal}
            note={line.note}
            planned={planned}
            cross={status === "cross"}
            label={goalLines.length && pair.today ? "How it works today" : undefined}
            onRemoved={() => onSelect({ kind: "component", id: from })}
            {...(today && !removal ? { onPlanRemoval: () => setRemoving(true) } : {})}
          />
        )}
        {goalLines.length > 0 && (
          <>
            <div className="label label-goals">
              {pair.today ? "Planned on this line" : "Also planned"} ({goalLines.length})
            </div>
            <ul className="line-goals">
              {goalLines.map((g) => (
                <li key={`${g.via ?? ""}>${g.goal}`}>
                  <div className="line-goal-head">
                    <button className="link" onClick={() => onSelect({ kind: "component", id: from })}>
                      {from}#{g.goal}
                    </button>
                    {g.via && (
                      <span className="field-note">
                        {" "}
                        via <code>{g.via}</code>
                      </span>
                    )}
                  </div>
                  <div className="goal-text">{fromComponent?.goals?.find((x) => x.id === g.goal)?.text}</div>
                  <LineNote from={from} to={to} via={g.via} goal={g.goal} note={g.note} planned label="What it adds" onRemoved={() => undefined} />
                </li>
              ))}
            </ul>
            {pair.today && <p className="field-note">Once a goal is built, its line merges into this one; you choose whether its note is folded in.</p>}
          </>
        )}
        <div className="label">References ({refs.length})</div>
        <ul className="refs">
          {refs.map((r, i) => (
            <li key={i}>
              <FileLink file={r.from} line={r.line} className="file" />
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
  goal,
  note,
  planned,
  cross,
  label,
  onRemoved,
  onPlanRemoval,
}: {
  from: string;
  to: string;
  via?: string;
  /** The goal the line is planned for: it tells this line apart from others between the same components. */
  goal?: string;
  note?: string;
  planned: boolean;
  cross?: boolean;
  label?: string;
  onRemoved(): void;
  /** For a line that works today: open the dialog that plans its removal as a goal. */
  onPlanRemoval?(): void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(note ?? "");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const line = { from, to, via, ...(goal ? { goal } : {}) };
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
      <div className="label">{label ?? "What it means"}</div>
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
              <button className="button button-quiet button-small button-danger-quiet" disabled={busy} onClick={() => void run(() => window.codemap.disconnectComponents(line), onRemoved)}>
                Remove connection
              </button>
            )}
            {onPlanRemoval && (
              <button className="button button-quiet button-small button-danger-quiet" onClick={onPlanRemoval} title="The code makes this connection: plan its removal as a goal">
                Remove connection…
              </button>
            )}
          </div>
        </>
      )}
      {planned && !editing && !cross && !goal && <p className="field-note">Planned: building the planned component makes this connection real in the code, as the note says.</p>}
      {error && <div className="text-error field-note">{error}</div>}
    </>
  );
}

const containerLabel = (analysis: Analysis, node: string) =>
  analysis.containers.find((c) => c.id === node)?.label ?? analysis.map.components.find((c) => c.id === node)?.label ?? node;

const ROLLUP_STATUS: Record<string, string> = {
  present: "in code",
  declared: "declared, not yet in code",
  planned: "planned",
  violation: "violation",
  "cross-codebase": "other codebase",
};

/**
 * A container (C4 levels spec, Inspector for a container): what its boundary is, its components with their health,
 * its rolled-up lines, and the live changes inside it.
 */
function ContainerInspector({ state, analysis, id, onSelect, open, onToggleOpen, onFocus, onMadeComponent, onDelete }: { onMadeComponent(id: string): void; onDelete(id: string): void; state: EditorState; analysis: Analysis; id: string; onSelect(sel: Selection): void; open: boolean; onToggleOpen(id: string): void; onFocus(id: string): void }) {
  const container = analysis.containers.find((c) => c.id === id);
  if (!container) return <div className="tab-body field-note">No container {id}.</div>;
  const codebase = container.codebase === "." ? analysis.map.systemLabel : (analysis.map.codebases.find((c) => c.id === container.codebase)?.name ?? container.codebase);
  const home = container.codebase === "." || !!analysis.map.codebases.find((c) => c.id === container.codebase)?.home;
  const description = analysis.map.components.find((c) => c.id === id)?.description;
  const lines = analysis.containerLines.filter((l) => l.from === id || l.to === id);
  // A virtual container lists the components inside it; Ungrouped and a codebase list their top-level ones.
  const components = container.virtual && !container.ungrouped ? analysis.map.components.filter((c) => c.parent === id) : analysis.map.components.filter((c) => container.components.includes(c.id));
  const health = (cid: string) => {
    const mine = analysis.findings.filter((f) => f.component && (f.component === cid || f.component.startsWith(cid + "/")));
    return mine.some((f) => f.severity === "error") ? "dot-error" : mine.length ? "dot-warning" : "dot-ok";
  };
  const changes = (state.changes ?? []).filter((c) => c.component && analysis.containerOf[c.component] === id);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const makeComponent = async () => {
    setSaving(true);
    setError(undefined);
    try {
      await window.codemap.updateComponent(id, { container: false });
      onMadeComponent(id);
    } catch (e) {
      setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
      setSaving(false);
    }
  };
  return (
    <>
      <header className="inspector-head">
        <div className="inspector-title">{container.label}</div>
        <div className="inspector-sub">
          {container.ungrouped ? `Not in a container, in ${codebase}` : container.virtual ? `Virtual container in ${codebase}` : `Codebase · ${home ? "this repo" : "other repo"}`}
        </div>
        {description && <div className="inspector-desc">{description}</div>}
        <div className="inspector-actions">
          <button className="button" onClick={() => onToggleOpen(id)} title="Show or hide its components here, on the system canvas (Enter)">
            {open ? "Close ↵" : "Show components ↵"}
          </button>
          <button className="button button-quiet" onClick={() => onFocus(id)} title="Show just this container, on a canvas of its own">
            Focus
          </button>
          {container.virtual && !container.ungrouped && editableHere(analysis, id) && (
            <button className="button button-quiet" onClick={() => void makeComponent()} disabled={saving} title="Keep it, its files and its lines, as a plain component rather than a container">
              Make it a component
            </button>
          )}
          {container.virtual && !container.ungrouped && (
            <button className="button button-quiet" disabled title="Comes in a later release">
              Extract to codebase…
            </button>
          )}
          {container.virtual && !container.ungrouped && editableHere(analysis, id) && (
            <button className="button button-quiet button-danger-quiet" onClick={() => onDelete(id)} title="Delete this container (⌘⌫); you choose what happens to the components in it">
              Delete…
            </button>
          )}
        </div>
        {error && <div className="text-error field-note">{error}</div>}
      </header>
      <div className="tab-body">
        <div className="label">Boundary</div>
        <div className="field-note">
          {container.ungrouped
            ? "Top-level components not carved into a container yet. Move them into one as carving goes on."
            : container.virtual
              ? "Virtual: a boundary carved inside the codebase and checked like any component boundary. It deploys with the rest of the codebase."
              : "Deployed: a codebase of its own. Lines to it from another codebase are drawn by hand."}
        </div>
        <div className="label">Components ({components.length})</div>
        <ul className="plain-list">
          {components.length === 0 && <li className="empty">None yet.</li>}
          {components.map((c) => (
            <li key={c.id} className="list-row">
              <span className={`dot ${health(c.id)}`} />
              <button className="link" onClick={() => onSelect({ kind: "component", id: c.id })}>
                {c.label}
              </button>
              <span className="map-path">{c.kind}</span>
            </li>
          ))}
        </ul>
        <div className="label">Lines ({lines.length})</div>
        <ul className="plain-list">
          {lines.length === 0 && <li className="empty">None.</li>}
          {lines.map((l) => (
            <li key={`${l.from}>${l.to}`}>
              <button className="link" onClick={() => onSelect({ kind: "rollup", from: l.from, to: l.to })}>
                {l.from === id ? "→ " : "← "}
                {containerLabel(analysis, l.from === id ? l.to : l.from)}
              </button>{" "}
              <span className={`status status-${l.status}`}>{ROLLUP_STATUS[l.status]}</span>
              {l.refs > 0 && <span className="map-path"> · {l.refs} refs</span>}
            </li>
          ))}
        </ul>
        <div className="label">Live changes in this container ({changes.length})</div>
        <ul className="plain-list">
          {changes.length === 0 && <li className="empty">Nothing changed here since the map opened.</li>}
          {changes.map((c) => (
            <li key={c.file}>
              <code>{c.file}</code> <span className="map-path">{c.kind}</span>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}

/** An L2 line: the L3 lines behind it, each a link to that line. */
function RollupInspector({ analysis, from, to, onSelect }: { analysis: Analysis; from: string; to: string; onSelect(sel: Selection): void }) {
  const l = analysis.containerLines.find((x) => x.from === from && x.to === to);
  if (!l) return <div className="tab-body field-note">No line between {from} and {to}.</div>;
  // Line IDs are `line:<from>-><to>:<via>` and `observed:<from>-><to>`.
  const parse = (id: string) => {
    const m = /^(?:line|observed):(.+?)->(.+?)(?::(.*))?$/.exec(id);
    return m ? { from: m[1], to: m[2], via: m[3] || undefined, observed: id.startsWith("observed:") } : undefined;
  };
  const label = (cid: string) => analysis.map.components.find((c) => c.id === cid)?.label ?? cid;
  return (
    <>
      <header className="inspector-head">
        <div className="inspector-title">
          <button className="link" onClick={() => onSelect({ kind: "container", id: from })}>
            {containerLabel(analysis, from)}
          </button>{" "}
          →{" "}
          <button className="link" onClick={() => onSelect({ kind: "container", id: to })}>
            {containerLabel(analysis, to)}
          </button>
        </div>
        <div className="inspector-sub">
          <span className={`status status-${l.status}`}>{ROLLUP_STATUS[l.status]}</span>
          {l.refs > 0 && <> · {l.refs} refs</>}
        </div>
      </header>
      <div className="tab-body">
        <div className="label">Lines behind it ({l.lines.length})</div>
        <ul className="plain-list">
          {l.lines.map((id) => {
            const p = parse(id);
            if (!p) return null;
            return (
              <li key={id}>
                <button className="link" onClick={() => onSelect({ kind: "line", from: p.from, to: p.to })}>
                  {label(p.from)} → {label(p.to)}
                </button>
                {p.via && <span className="map-path"> via {p.via}</span>}
                {p.observed && <span className="map-path"> · in code, undeclared</span>}
              </li>
            );
          })}
        </ul>
      </div>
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
          {analysis.map.components.length} components · {analysis.map.lines.length} lines · {analysis.map.ports.length} {analysis.map.ports.length === 1 ? ENTRY[0] : ENTRY[1]}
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

/** Pick which change something is part of: none, or one of the map's changes. */
function ChangeSelect({ id, value, onChange, changes, disabled }: { id?: string; value: string; onChange(v: string): void; changes: Analysis["map"]["changes"]; disabled?: boolean }) {
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
      <option value="">Not part of a change</option>
      {changes.map((c) => (
        <option key={c.id} value={c.id}>
          {c.title} ({c.id})
        </option>
      ))}
    </select>
  );
}

const NOTE_KIND: Record<ChangeNoteKind, string> = { context: "Context", question: "Question", review: "Review" };

/** A change's notes: tick one off, answer a question, jump to the components it's about. Open ones first. */
function NoteList({ changeId, notes, label, onSelect }: { changeId: string; notes: ChangeNote[]; label(id: string): string; onSelect(sel: Selection): void }) {
  const sorted = [...notes].sort((a, b) => Number(!!a.resolved) - Number(!!b.resolved));
  return (
    <ul className="note-list">
      {sorted.map((n) => (
        <NoteItem key={n.id} changeId={changeId} note={n} label={label} onSelect={onSelect} />
      ))}
    </ul>
  );
}

function NoteItem({ changeId, note, label, onSelect }: { changeId: string; note: ChangeNote; label(id: string): string; onSelect(sel: Selection): void }) {
  const [answering, setAnswering] = useState(false);
  const [answer, setAnswer] = useState(note.answer ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = async (edit: Parameters<typeof window.codemap.editNote>[1]) => {
    setBusy(true);
    setError(undefined);
    try {
      await window.codemap.editNote(changeId, edit);
      setAnswering(false);
    } catch (e) {
      setError(ipcMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const question = note.kind === "question";
  return (
    <li className={`note-item note-${note.kind}${note.resolved ? " note-resolved" : ""}`}>
      <div className="note-head">
        {!question && (
          <input
            type="checkbox"
            id={`note-${changeId}-${note.id}`}
            checked={!!note.resolved}
            disabled={busy}
            onChange={(e) => void run({ resolve: note.id, resolved: e.target.checked })}
            title={note.resolved ? "Reopen" : "Mark as dealt with"}
          />
        )}
        <span className="note-kind">{NOTE_KIND[note.kind]}</span>
        {note.about?.map((a) => (
          <button key={a} className="link note-about" onClick={() => onSelect({ kind: "component", id: a })}>
            {label(a)}
          </button>
        ))}
      </div>
      <label className="note-text" htmlFor={question ? undefined : `note-${changeId}-${note.id}`}>
        {note.text}
      </label>
      {question &&
        (answering ? (
          <div className="edit-form" onKeyDown={(e) => e.key === "Escape" && setAnswering(false)}>
            <textarea id={`answer-${changeId}-${note.id}`} value={answer} onChange={(e) => setAnswer(e.target.value)} disabled={busy} autoFocus rows={2} />
            <div className="edit-actions">
              <button className="button" disabled={busy} onClick={() => void run({ answer: note.id, text: answer })}>
                {answer.trim() ? "Save answer" : "Clear answer"}
              </button>
              <button className="button button-quiet" disabled={busy} onClick={() => setAnswering(false)}>
                Cancel
              </button>
            </div>
          </div>
        ) : note.answer ? (
          <div className="note-answer">
            {note.answer}{" "}
            <button className="link" onClick={() => setAnswering(true)}>
              Edit
            </button>
          </div>
        ) : (
          <button className="link" onClick={() => setAnswering(true)}>
            Answer
          </button>
        ))}
      {error && <div className="text-error">{error}</div>}
    </li>
  );
}

/** A change: its design, its goals (lit up on the canvas) with what each needs, and handing it to a planner. */
/** The other repos a change spans (multi-repo spec §8): each builds its own part; PR state where gh can tell. */
function ChangeRepos({ analysis, repos }: { analysis: Analysis; repos: NonNullable<Analysis["map"]["changes"][number]["repos"]> }) {
  const [states, setStates] = useState<Record<string, string>>({});
  useEffect(() => {
    let live = true;
    for (const r of repos) if (r.pr) void window.codemap.prStatus(r.pr).then((s) => live && s && setStates((m) => ({ ...m, [r.pr!]: s.state })));
    return () => {
      live = false;
    };
  }, [repos.map((r) => r.pr).join(" ")]);
  return (
    <>
      <div className="label">Other repos ({repos.length})</div>
      <ul className="plain-list">
        {repos.map((r) => (
          <li key={r.codebase}>
            {analysis.map.codebases.find((c) => c.id === r.codebase)?.name ?? r.codebase}
            {r.first && <span className="map-path"> · goes first</span>}
            {r.pr ? (
              <>
                {" "}
                ·{" "}
                <a href={r.pr} onClick={(e) => (e.preventDefault(), void window.codemap.openUrl(r.pr!))}>
                  PR
                </a>
                {states[r.pr] && <span className={`map-path pr-${states[r.pr]}`}> {states[r.pr]}</span>}
              </>
            ) : (
              <span className="map-path"> · no PR yet</span>
            )}
          </li>
        ))}
      </ul>
      <div className="field-note">Each repo has its own change file with its own goals; the change is done when every repo's part is built.</div>
    </>
  );
}

function ChangeInspector({ analysis, id, waiting, onSelect }: { analysis: Analysis; id: string; waiting?: { stalled: boolean }; onSelect(sel: Selection): void }) {
  const [handedBack, setHandedBack] = useState(false);
  // Each wait (a new review round) gets a fresh Done.
  const waitingNow = !!waiting && !waiting.stalled;
  useEffect(() => {
    if (waitingNow) setHandedBack(false);
  }, [waitingNow]);
  const change = analysis.map.changes.find((c) => c.id === id);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(change?.title ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // What was copied last: the brief, or `/codemap:build <ref>` for one goal.
  const [copied, setCopied] = useState<{ brief: true } | { build: string }>();
  if (!change) return <div className="tab-body empty">This change is finished: its file is deleted, and git keeps the record.</div>;
  const { goals } = changeScope(analysis.map.components, analysis.map.lines, id);
  const prep = change.notes.filter((n) => n.kind !== "review");
  const review = change.notes.filter((n) => n.kind === "review");
  const label = (cid: string) => analysis.map.components.find((b) => b.id === cid)?.label ?? cid;
  const findings = analysis.findings.filter((f) => f.file === change.file);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await action();
      setEditing(false);
    } catch (e) {
      setError(ipcMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const copy = async (what: { brief: true } | { build: string }) => {
    if ("build" in what) await window.codemap.copyText(`/codemap:build ${what.build}`);
    else await window.codemap.copyChangeBrief(id);
    setCopied(what);
    setTimeout(() => setCopied(undefined), 2500);
  };

  return (
    <>
      <header className="inspector-head">
        {editing ? (
          <div className="edit-form" onKeyDown={(e) => e.key === "Escape" && setEditing(false)}>
            <label htmlFor="ch-title">Title</label>
            <input id="ch-title" value={title} onChange={(e) => setTitle(e.target.value)} disabled={busy} autoFocus />
            <div className="edit-actions">
              <button className="button" disabled={busy || !title.trim()} onClick={() => void run(() => window.codemap.updateChange(id, { title }))}>
                Save
              </button>
              <button className="button button-quiet" onClick={() => setEditing(false)} disabled={busy}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="inspector-title-row">
              <div className="inspector-title">{change.title}</div>
              <button
                className="button button-quiet"
                onClick={() => {
                  setTitle(change.title);
                  setEditing(true);
                }}
              >
                Edit
              </button>
            </div>
            <div className="inspector-sub">
              Change <code>{id}</code> ·{" "}
              <button className="link" onClick={() => window.codemap.revealFile(change.file)}>
                {change.file}
              </button>
            </div>
            {change.source && (
              <div className="inspector-sub">
                From{" "}
                <button className="link" title="Copy where this design came from" onClick={() => void window.codemap.copyText(change.source!)}>
                  {change.source}
                </button>
              </div>
            )}
          </>
        )}
        {error && <div className="text-error">{error}</div>}
      </header>
      {change.repos?.length ? <div className="tab-body"><ChangeRepos analysis={analysis} repos={change.repos} /></div> : null}
      <div className="tab-body">
        {waiting && (
          <div className={`handback${waiting.stalled ? " handback-stalled" : ""}`}>
            {waiting.stalled ? (
              <div>
                <b>Claude stopped waiting</b> (long waits in Claude Code can time out). Your work is safe: finish the design, click Done, then type{" "}
                <b>continue</b> in Claude Code and it will pick up from here.
              </div>
            ) : (
              <div>
                <b>Claude is waiting for your design.</b> Draw it on the canvas, answer the questions below, then hand it back. Closing the editor
                hands it back too. If Claude doesn't pick it up, type <b>continue</b> in Claude Code.
              </div>
            )}
            <button className="button" disabled={handedBack} onClick={() => void window.codemap.designDone(id).then(() => setHandedBack(true))}>
              {handedBack ? (waiting.stalled ? "Done. Now type “continue” in Claude Code" : "Handed back to Claude") : "Done, back to Claude"}
            </button>
          </div>
        )}
        <div className="edit-actions">
          <button className="button button-quiet" onClick={() => void copy({ brief: true })} title="Copies the whole design, self-contained: every goal with what it needs, for your planner to slice">
            Copy brief
          </button>
          {!goals.length && (
            <button className="button button-quiet" disabled={busy} onClick={() => void run(() => window.codemap.finishChange(id))} title="Delete the change file: every goal is built">
              Finish change
            </button>
          )}
        </div>
        {copied && (
          <div className="field-note">
            {"build" in copied ? (
              <>
                Copied <code>/codemap:build {copied.build}</code>: paste it into Claude Code.
              </>
            ) : (
              <>
                Copied the brief for your planner. Or run <code>codemap brief --change {id}</code> (<code>--format json</code> for tools).
              </>
            )}
          </div>
        )}
        {prep.length > 0 && (
          <>
            <div className="label">Before you design</div>
            <div className="field-note">
              {goals.length
                ? "What Claude found while planning: facts to respect and questions to settle."
                : "What Claude found while planning. Draw the design on the canvas: planned components, goals on existing ones and their connections, each picked for this change. Then ask Claude to review it."}
            </div>
            <NoteList changeId={id} notes={prep} label={label} onSelect={onSelect} />
          </>
        )}
        <div className="label">Goals ({goals.length})</div>
        <div className="field-note">The architecture this change needs. How the work is sliced and in what order is up to your planner.</div>
        {!goals.length && (
          <div className="field-note">
            None yet. Add goals to existing components or create planned components, and pick this change for them. Or ask Claude to design it with
            you. Once every goal is built, finish the change.
          </div>
        )}
        <ul className="goal-list">
          {goals.map((s) => (
            <li key={s.ref} className="goal-item">
              <div className="goal-item-head">
                <button className="link" onClick={() => onSelect({ kind: "component", id: s.component.id })}>
                  <code>{s.ref}</code>
                </button>
                <span className="field-note">{s.goal ? `change to ${s.component.label}` : `new component`}</span>
                <button className="link" onClick={() => void copy({ build: s.ref })} title={`Copies /codemap:build ${s.ref}: Claude builds this goal after you approve its plan`}>
                  Build
                </button>
              </div>
              <div className="goal-text">{s.goal ? s.goal.text : (s.component.goal ?? s.component.description ?? "")}</div>
              {s.needs.length > 0 && (
                <div className="field-note">
                  Needs{" "}
                  {s.needs.map((r, i) => (
                    <span key={r}>
                      {i > 0 && ", "}
                      <code>{r}</code>
                    </span>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
        {review.length > 0 && (
          <>
            <div className="label">
              Review ({review.filter((n) => !n.resolved).length} open)
            </div>
            <div className="field-note">Claude's review of your design. Fix it on the canvas or dismiss it, then tick it off.</div>
            <NoteList changeId={id} notes={review} label={label} onSelect={onSelect} />
          </>
        )}
        <div className="label">Design</div>
        {change.body ? <div className="goal-text change-body">{change.body}</div> : <div className="field-note">Nothing written yet. Write the design in {change.file}.</div>}
        {findings.length > 0 && (
          <>
            <div className="label">Problems ({findings.length})</div>
            <FindingList findings={findings} onSelect={onSelect} />
          </>
        )}
      </div>
    </>
  );
}

export function Inspector({ state, analysis, selection, onSelect, open, onToggleOpen, onFocus, editing, setEditing, onNewComponent, onMadeComponent, onDelete, onDescribe }: Props) {
  return (
    <aside className="inspector">
      {!selection && <Overview analysis={analysis} onSelect={onSelect} />}
      {selection?.kind === "component" && !editableHere(analysis, selection.id) && <ForeignInspector key={selection.id} analysis={analysis} id={selection.id} onSelect={onSelect} />}
      {selection?.kind === "component" && editableHere(analysis, selection.id) && <ComponentInspector key={selection.id} state={state} analysis={analysis} id={selection.id} onSelect={onSelect} editing={editing} setEditing={setEditing} onNewComponent={onNewComponent} onDelete={onDelete} onDescribe={onDescribe} />}
      {selection?.kind === "rollup" && <RollupInspector analysis={analysis} from={selection.from} to={selection.to} onSelect={onSelect} />}
      {selection?.kind === "container" && <ContainerInspector key={selection.id} state={state} analysis={analysis} id={selection.id} onSelect={onSelect} open={open.has(selection.id)} onToggleOpen={onToggleOpen} onFocus={onFocus} onMadeComponent={onMadeComponent} onDelete={onDelete} />}
      {selection?.kind === "line" && <LineInspector analysis={analysis} from={selection.from} to={selection.to} onSelect={onSelect} />}
      {selection?.kind === "change" && <ChangeInspector key={selection.id} analysis={analysis} id={selection.id} waiting={state.waiting?.change === selection.id ? state.waiting : undefined} onSelect={onSelect} />}
      {selection?.kind === "file" && (
        <>
          <header className="inspector-head">
            <div className="inspector-title">Unmapped file</div>
            <div className="inspector-sub">
              <code>{selection.file}</code>
            </div>
          </header>
          <div className="tab-body">
            <p className="hint">No component covers this file. Start a new component with it, or open a component and edit its covers.</p>
            <div className="unmapped-actions">
              <button className="button" onClick={() => onNewComponent({ covers: [selection.file] })}>
                New component with this file
              </button>
              {selection.file.includes("/") && (
                <button className="button button-quiet" onClick={() => onNewComponent({ covers: [`${selection.file.slice(0, selection.file.lastIndexOf("/"))}/**`] })}>
                  New component with its folder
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
