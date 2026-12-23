import { useEffect, useRef, useState } from "react";
import type { DeletePlan, NestedChoice } from "@codemap/core";

interface Props {
  id: string;
  onClose(): void;
  onDeleted(): void;
}

const errorText = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** Confirm deleting a component or virtual container, with a choice for the components inside it, showing exactly which map files and lines go and that source files stay. */
export function DeleteComponentDialog({ id, onClose, onDeleted }: Props) {
  // Keeping what's inside is the default: nothing more is lost than what was asked for.
  const [nested, setNested] = useState<NestedChoice>("keep");
  const [plan, setPlan] = useState<DeletePlan & { choice: NestedChoice }>();
  const [error, setError] = useState<string>();
  const [deleting, setDeleting] = useState(false);
  // Focus starts on Cancel, so Enter never deletes by accident.
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let live = true;
    setError(undefined);
    window.codemap.planDeleteComponent(id, nested).then((p) => live && setPlan({ ...p, choice: nested }), (e) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, [id, nested]);
  useEffect(() => confirmRef.current?.focus(), []);

  // Never confirm on a plan for the other choice, still on screen while the new one loads.
  const blocked = !plan || plan.choice !== nested || !!plan.problem;
  const noun = plan?.container ? "container" : "component";
  const confirm = async () => {
    if (blocked || deleting) return;
    setDeleting(true);
    try {
      await window.codemap.deleteComponent(id, nested);
      onDeleted();
    } catch (e) {
      setError(errorText(e));
      setDeleting(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !deleting && onClose()}>
      <div className="modal modal-narrow" role="alertdialog" aria-label={`Delete ${noun}`} onKeyDown={(e) => e.key === "Escape" && !deleting && onClose()}>
        <header className="modal-head">
          <div className="inspector-title">Delete {plan?.label ?? id}?</div>
          <button className="icon-button" onClick={onClose} disabled={deleting} title="Close">
            ✕
          </button>
        </header>
        <div className="modal-body delete-body">
          {!plan && !error && <div className="empty">Checking…</div>}
          {plan && plan.nested.length > 0 && (
            <>
              <p>
                <b>{plan.label}</b> has {plural(plan.nested.length, "component")} inside it:
              </p>
              <div className="segmented" role="group" aria-label="What happens to the components inside">
                <button type="button" aria-pressed={nested === "keep"} onClick={() => setNested("keep")} disabled={deleting}>
                  Keep them
                </button>
                <button type="button" aria-pressed={nested === "delete"} onClick={() => setNested("delete")} disabled={deleting}>
                  Delete them too
                </button>
              </div>
              <ul className="delete-list">
                {nested === "keep"
                  ? plan.moves.map((m) => (
                      <li key={m.from}>
                        <code>{m.from}</code> becomes <code>{m.to}</code>
                      </li>
                    ))
                  : plan.nested.map((n) => (
                      <li key={n}>
                        <code>{n}</code>
                      </li>
                    ))}
              </ul>
              {nested === "keep" && <p className="field-note">Lines to and from {plan.label} itself go, so checks may flag code that relied on them.</p>}
            </>
          )}
          {plan && (
            <>
              <p>
                Removes the {noun} from the map. <b>Source files are not touched</b>
                {plan.ownedFiles > 0 ? (
                  <>
                    : {plural(plan.ownedFiles, "file")} will become unmapped.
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
                      <li key={`${l.from}>${l.to}>${l.via}>${l.goal}`}>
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
          {(error ?? plan?.problem) && <span className="text-error">{error ?? plan?.problem}</span>}
          <span className="spacer" />
          <button ref={confirmRef} className="button button-quiet" onClick={onClose} disabled={deleting}>
            Cancel
          </button>
          <button className="button button-danger" onClick={() => void confirm()} disabled={blocked || deleting}>
            {deleting ? "Deleting…" : plan?.nested.length && nested === "delete" ? `Delete ${noun} and ${plan.nested.length} inside` : `Delete ${noun}`}
          </button>
        </footer>
      </div>
    </div>
  );
}
