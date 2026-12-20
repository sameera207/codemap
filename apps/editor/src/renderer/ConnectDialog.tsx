import { useEffect, useRef, useState } from "react";
import type { Analysis } from "@codemap/core";
import { parentLine } from "./graph";

export interface ConnectSeed {
  from: string;
  to: string;
  via?: string;
  /** The open goal on `from` the connection is planned for. */
  goal?: string;
}

interface Props {
  analysis: Analysis;
  seed: ConnectSeed;
  onClose(): void;
  onConnected(line: ConnectSeed): void;
}

const errorText = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

/** Name a planned connection: which way it goes, the port it uses, and what it means. */
export function ConnectDialog({ analysis, seed, onClose, onConnected }: Props) {
  const [from, setFrom] = useState(seed.from);
  const [to, setTo] = useState(seed.to);
  const [via, setVia] = useState(seed.via ?? "");
  const [goal, setGoal] = useState(seed.goal ?? "");
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState<string>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const noteRef = useRef<HTMLInputElement>(null);
  const component = (id: string) => analysis.map.components.find((b) => b.id === id);
  const source = component(from);
  const target = component(to);
  // A line goes via the target's inbound port, or the source's outbound one.
  const ports = [
    ...(target?.ports.filter((p) => p.direction === "inbound").map((p) => ({ name: p.name, on: target.label })) ?? []),
    ...(source?.ports.filter((p) => p.direction === "outbound").map((p) => ({ name: p.name, on: source.label })) ?? []),
  ];

  // Between two built components (in this repo) a connection is planned for one of the starting component's open goals.
  const goals = source?.goals ?? [];
  const needsGoal = source?.status !== "planned" && target?.status !== "planned" && (source?.codebase ?? "") === (target?.codebase ?? "");

  useEffect(() => noteRef.current?.focus(), []);
  useEffect(() => {
    if (via && !ports.some((p) => p.name === via)) setVia("");
    // Reversing changes which component's goals apply; keep the only one, or make the user pick.
    if (!goals.some((g) => g.id === goal)) setGoal(goals.length === 1 && needsGoal ? goals[0].id : "");
  }, [from, to]);
  const line = { from, to, via: via || undefined, goal: needsGoal && goal ? goal : undefined };
  useEffect(() => {
    let live = true;
    void window.codemap.checkConnect(line).then((p) => live && setProblem(p));
    return () => {
      live = false;
    };
  }, [from, to, via, goal]);

  // Nested components link through their parents (D26): offer that line; this one can still be drawn, with a warning.
  const up = parentLine(analysis.map.components, from, to);
  // Why the parents' line can't be drawn as it stands (it may need a goal on the parent), if it can't.
  const [upProblem, setUpProblem] = useState<string>();
  useEffect(() => {
    let live = true;
    setUpProblem(undefined);
    if (up) void window.codemap.checkConnect({ ...up, goal: undefined }).then((p) => live && setUpProblem(p));
    return () => {
      live = false;
    };
  }, [up?.from, up?.to]);
  const canSave = !problem && !!note.trim() && !saving;
  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(undefined);
    try {
      await window.codemap.connectComponents({ ...line, note });
      onConnected(line);
    } catch (e) {
      setError(errorText(e));
      setSaving(false);
    }
  };
  const plannedEnd = source?.status === "planned" ? source : target?.status === "planned" ? target : undefined;

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !saving && onClose()}>
      <div className="modal modal-narrow" role="dialog" aria-label="Connect components" onKeyDown={(e) => e.key === "Escape" && !saving && onClose()}>
        <header className="modal-head">
          <div className="inspector-title">Connect components</div>
          <button className="icon-button" onClick={onClose} disabled={saving} title="Close">
            ✕
          </button>
        </header>
        <div className="modal-body">
          <div className="edit-form">
            <div className="connect-ends">
              <b>{source?.label ?? from}</b>
              <span className="connect-arrow">→</span>
              <b>{target?.label ?? to}</b>
              <button
                className="button button-quiet button-small"
                title="Reverse the direction"
                disabled={saving}
                onClick={() => {
                  setFrom(to);
                  setTo(from);
                }}
              >
                ⇄ Reverse
              </button>
            </div>
            <div className="field-note">
              {source?.label ?? from} uses {target?.label ?? to}. The arrow points at the component being used.
            </div>
            <label htmlFor="cn-note">What does this connection mean?</label>
            <input
              id="cn-note"
              ref={noteRef}
              value={note}
              placeholder={`e.g. ${source?.label ?? from} asks ${target?.label ?? to} to invoice a paid order`}
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void save()}
              disabled={saving}
            />
            {needsGoal && goals.length > 0 && (
              <>
                <label htmlFor="cn-goal">For goal</label>
                <select id="cn-goal" value={goal} onChange={(e) => setGoal(e.target.value)} disabled={saving}>
                  <option value="">Pick one of {source?.label ?? from}'s open goals…</option>
                  {goals.map((g) => (
                    <option key={g.id} value={g.id}>
                      #{g.id}: {g.text.split("\n")[0]}
                    </option>
                  ))}
                </select>
              </>
            )}
            {ports.length > 0 && (
              <>
                <label htmlFor="cn-via">Through port</label>
                <select id="cn-via" value={via} onChange={(e) => setVia(e.target.value)} disabled={saving}>
                  <option value="">No port: any of its code</option>
                  {ports.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.name} ({p.on})
                    </option>
                  ))}
                </select>
              </>
            )}
            {up && (
              <div className="field-note hint-warning">
                {from} → {to} links a nested component past its parent, and checks warn about it. Nested components link through their parents:{" "}
                {upProblem ? (
                  <>
                    {up.from} → {up.to} covers it, but can't be drawn yet: {upProblem}.
                  </>
                ) : (
                  <>
                    <button
                      className="link"
                      disabled={saving}
                      onClick={() => {
                        setFrom(up.from);
                        setTo(up.to);
                      }}
                    >
                      connect {up.from} → {up.to} instead
                    </button>
                    , which covers it.
                  </>
                )}
              </div>
            )}
            <div className={problem ? "text-error field-note" : "field-note"}>
              {problem ??
                (line.goal
                  ? `Planned for goal #${line.goal}: it goes into ${from}'s lines with your note, and building the goal makes it real in the code.`
                  : plannedEnd
                  ? `A planned connection: it goes into ${from}'s lines with your note, and building ${plannedEnd.label} makes it real in the code.`
                  : `A connection to another codebase: it goes into ${from}'s lines with your note. Checks here can't see it in the code (for example an HTTP call or a queue), so the note is what describes it.`)}
            </div>
          </div>
        </div>
        <footer className="modal-foot">
          {error && <span className="text-error">{error}</span>}
          <span className="spacer" />
          <button className="button button-quiet" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button className="button" onClick={() => void save()} disabled={!canSave}>
            {saving ? "Connecting…" : "Connect"}
          </button>
        </footer>
      </div>
    </div>
  );
}
