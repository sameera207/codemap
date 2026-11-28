import { useEffect, useRef, useState } from "react";
import type { DeletePlan } from "@portolan/core";

interface Props {
  id: string;
  onClose(): void;
  onDeleted(): void;
  /** Select a nested box, so the user can delete it first. */
  onSelectBox(id: string): void;
}

const errorText = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

/** Confirm deleting a box, showing exactly which chart files and lines go and that source files stay. */
export function DeleteBoxDialog({ id, onClose, onDeleted, onSelectBox }: Props) {
  const [plan, setPlan] = useState<DeletePlan>();
  const [error, setError] = useState<string>();
  const [deleting, setDeleting] = useState(false);
  // Focus starts on Cancel, so Enter never deletes by accident.
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    window.portolan.planDeleteBox(id).then(setPlan, (e) => setError(errorText(e)));
  }, [id]);
  useEffect(() => confirmRef.current?.focus(), [plan]);

  const blocked = !!plan?.nested.length;
  const confirm = async () => {
    if (!plan || blocked || deleting) return;
    setDeleting(true);
    try {
      await window.portolan.deleteBox(id);
      onDeleted();
    } catch (e) {
      setError(errorText(e));
      setDeleting(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !deleting && onClose()}>
      <div className="modal modal-narrow" role="alertdialog" aria-label="Delete box" onKeyDown={(e) => e.key === "Escape" && !deleting && onClose()}>
        <header className="modal-head">
          <div className="inspector-title">Delete {plan?.label ?? id}?</div>
          <button className="icon-button" onClick={onClose} disabled={deleting} title="Close">
            ✕
          </button>
        </header>
        <div className="modal-body delete-body">
          {!plan && !error && <div className="empty">Checking…</div>}
          {plan && blocked && (
            <>
              <p>
                <b>{plan.label}</b> has nested boxes. Delete or move them first:
              </p>
              <ul className="delete-list">
                {plan.nested.map((n) => (
                  <li key={n}>
                    <button className="link" onClick={() => onSelectBox(n)}>
                      {n}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {plan && !blocked && (
            <>
              <p>
                Removes the box from the chart. <b>Source files are not touched</b>
                {plan.ownedFiles > 0 ? (
                  <>
                    : its {plan.ownedFiles} file{plan.ownedFiles === 1 ? "" : "s"} will become uncharted.
                  </>
                ) : (
                  "."
                )}
              </p>
              <div className="label">Chart files deleted</div>
              <ul className="delete-list">
                {plan.chartFiles.map((f) => (
                  <li key={f}>
                    <code>{f}</code>
                  </li>
                ))}
              </ul>
              {plan.linesRemoved.length > 0 && (
                <>
                  <div className="label">Rhumb lines removed from other boxes</div>
                  <ul className="delete-list">
                    {plan.linesRemoved.map((l) => (
                      <li key={`${l.from}${l.via}`}>
                        <code>{l.from}</code> → <code>{l.to}</code>
                        {l.via && (
                          <>
                            {" "}
                            via <code>{l.via}</code>
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
        </div>
        <footer className="modal-foot">
          {error && <span className="text-error">{error}</span>}
          <span className="spacer" />
          <button ref={confirmRef} className="button button-quiet" onClick={onClose} disabled={deleting}>
            {blocked ? "Close" : "Cancel"}
          </button>
          {!blocked && (
            <button className="button button-danger" onClick={() => void confirm()} disabled={!plan || deleting}>
              {deleting ? "Deleting…" : "Delete box"}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
