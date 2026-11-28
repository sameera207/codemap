import { useEffect, useRef, useState } from "react";
import type { DeletePlan } from "@codemap/core";

interface Props {
  id: string;
  onClose(): void;
  onDeleted(): void;
  /** Select a nested component, so the user can delete it first. */
  onSelectComponent(id: string): void;
}

const errorText = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

/** Confirm deleting a component, showing exactly which map files and lines go and that source files stay. */
export function DeleteComponentDialog({ id, onClose, onDeleted, onSelectComponent }: Props) {
  const [plan, setPlan] = useState<DeletePlan>();
  const [error, setError] = useState<string>();
  const [deleting, setDeleting] = useState(false);
  // Focus starts on Cancel, so Enter never deletes by accident.
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    window.codemap.planDeleteComponent(id).then(setPlan, (e) => setError(errorText(e)));
  }, [id]);
  useEffect(() => confirmRef.current?.focus(), [plan]);

  const blocked = !!plan?.nested.length;
  const confirm = async () => {
    if (!plan || blocked || deleting) return;
    setDeleting(true);
    try {
      await window.codemap.deleteComponent(id);
      onDeleted();
    } catch (e) {
      setError(errorText(e));
      setDeleting(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !deleting && onClose()}>
      <div className="modal modal-narrow" role="alertdialog" aria-label="Delete component" onKeyDown={(e) => e.key === "Escape" && !deleting && onClose()}>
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
                <b>{plan.label}</b> has nested components. Delete or move them first:
              </p>
              <ul className="delete-list">
                {plan.nested.map((n) => (
                  <li key={n}>
                    <button className="link" onClick={() => onSelectComponent(n)}>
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
                Removes the component from the map. <b>Source files are not touched</b>
                {plan.ownedFiles > 0 ? (
                  <>
                    : its {plan.ownedFiles} file{plan.ownedFiles === 1 ? "" : "s"} will become unmapped.
                  </>
                ) : (
                  "."
                )}
              </p>
              <div className="label">Map files deleted</div>
              <ul className="delete-list">
                {plan.mapFiles.map((f) => (
                  <li key={f}>
                    <code>{f}</code>
                  </li>
                ))}
              </ul>
              {plan.linesRemoved.length > 0 && (
                <>
                  <div className="label">Lines removed from other components</div>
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
              {deleting ? "Deleting…" : "Delete component"}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
