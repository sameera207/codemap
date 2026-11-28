import { useEffect, useRef, useState } from "react";
import type { Analysis } from "@codemap/core";

export interface ConnectSeed {
  from: string;
  to: string;
  via?: string;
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

  useEffect(() => noteRef.current?.focus(), []);
  useEffect(() => {
    if (via && !ports.some((p) => p.name === via)) setVia("");
  }, [from, to]);
  useEffect(() => {
    let live = true;
    void window.codemap.checkConnect({ from, to, via: via || undefined }).then((p) => live && setProblem(p));
    return () => {
      live = false;
    };
  }, [from, to, via]);

  const canSave = !problem && !!note.trim() && !saving;
  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(undefined);
    try {
      await window.codemap.connectComponents({ from, to, via: via || undefined, note });
      onConnected({ from, to, via: via || undefined });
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
            <div className={problem ? "text-error field-note" : "field-note"}>
              {problem ??
                (plannedEnd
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
