import { useEffect, useRef, useState } from "react";
import type { Analysis, Line } from "@codemap/core";
import { FileLink } from "./Inspector";

interface Props {
  analysis: Analysis;
  /** The line that works today. */
  line: Line;
  /** The code that uses it: each reference along it. */
  refs: { from: string; to: string; line?: number; kind: string }[];
  onClose(): void;
  onPlanned(goal: string): void;
}

/** The goal picker's "+ New goal…" entry. */
const NEW_GOAL = "\0new";
const MAX_REFS = 30;

const errorText = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

/**
 * Plan the removal of a line that works today. The code makes it, so removing it is work: a goal on the component it
 * starts from. Shows how it works today (the note and the code behind it), and asks for the goal: what changes, in
 * the engineer's words, starting from today's description. The line stays until the goal is built.
 */
export function RemoveDialog({ analysis, line, refs, onClose, onPlanned }: Props) {
  const component = (id: string) => analysis.map.components.find((b) => b.id === id);
  const source = component(line.from);
  const target = component(line.to);
  const from = source?.label ?? line.from;
  const to = target?.label ?? line.to;
  const goals = source?.goals ?? [];
  const start = line.note ?? "";
  const [goal, setGoal] = useState(NEW_GOAL);
  const [text, setText] = useState(start);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = textRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [goal]);

  const adding = goal === NEW_GOAL;
  // The description has to change: today's says what the line does, the goal says what replaces it.
  const unchanged = adding && text.trim() === start.trim();
  const canSave = !saving && (!adding || (!!text.trim() && !unchanged));
  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(undefined);
    try {
      const id = await window.codemap.planRemoval({ from: line.from, to: line.to, via: line.via }, adding ? { add: { text } } : { id: goal });
      onPlanned(id);
    } catch (e) {
      setError(errorText(e));
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !saving && onClose()}>
      <div className="modal modal-narrow" role="dialog" aria-label="Remove a connection" onKeyDown={(e) => e.key === "Escape" && !saving && onClose()}>
        <header className="modal-head">
          <div className="inspector-title">Remove a connection</div>
          <button className="icon-button" onClick={onClose} disabled={saving} title="Close">
            ✕
          </button>
        </header>
        <div className="modal-body">
          <div className="edit-form">
            <div className="connect-ends">
              <b>{from}</b>
              <span className="connect-arrow">→</span>
              <b>{to}</b>
              {line.via && <span className="field-note">via {line.via}</span>}
            </div>
            <div className="field-note">
              This connection works today: {from}'s code uses {to}. Removing it is a change to {from}'s code, so it's planned as a goal. The line stays on the map until
              the goal is built and the code no longer uses {to}.
            </div>

            <label>How it works today</label>
            <p className={line.note ? "line-note" : "line-note empty-desc"}>{line.note ?? "No note on this line."}</p>
            <label>
              The code that uses it ({refs.length} reference{refs.length === 1 ? "" : "s"})
            </label>
            {refs.length ? (
              <ul className="refs removal-refs">
                {refs.slice(0, MAX_REFS).map((r, i) => (
                  <li key={i}>
                    <FileLink file={r.from} line={r.line} className="file" />
                    <span className="ref-kind">{r.kind}</span>
                    <span className="ref-to">→ {r.to}</span>
                  </li>
                ))}
                {refs.length > MAX_REFS && <li className="field-note">… and {refs.length - MAX_REFS} more</li>}
              </ul>
            ) : (
              <p className="field-note">No code references it right now: building the goal only has to delete the line.</p>
            )}

            {goals.length > 0 && (
              <>
                <label htmlFor="rm-goal">For goal</label>
                <select id="rm-goal" value={goal} onChange={(e) => setGoal(e.target.value)} disabled={saving}>
                  <option value={NEW_GOAL}>+ New goal for {from}…</option>
                  {goals.map((g) => (
                    <option key={g.id} value={g.id}>
                      #{g.id}: {g.text.split("\n")[0]}
                    </option>
                  ))}
                </select>
              </>
            )}
            {adding ? (
              <>
                <label htmlFor="rm-text">Update the description: what changes, and what takes this connection's place?</label>
                <textarea
                  id="rm-text"
                  ref={textRef}
                  rows={3}
                  value={text}
                  placeholder={`e.g. ${from} stops calling ${to} directly and publishes an event instead`}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && void save()}
                  disabled={saving}
                />
                <div className="field-note">
                  {unchanged && start
                    ? "This is how the line works today: rewrite it as the change to make. It becomes the goal Claude builds from."
                    : `It becomes a new goal on ${from}: /codemap:build takes out the references above, and marking the goal built deletes the line.`}
                </div>
              </>
            ) : (
              <div className="goal-text">{goals.find((g) => g.id === goal)?.text}</div>
            )}
            {error && <div className="text-error field-note">{error}</div>}
            <div className="edit-actions">
              <button className="button button-danger" onClick={() => void save()} disabled={!canSave}>
                Plan the removal
              </button>
              <button className="button button-quiet" onClick={onClose} disabled={saving}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
