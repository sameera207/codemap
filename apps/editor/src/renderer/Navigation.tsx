import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { Analysis } from "@codemap/core";
import { crumbs, jumpTargets, L2_READY, levelCounts, searchTargets, SYSTEM, type JumpTarget, type View } from "./views";

/** Go to a view, selecting a node on arrival. */
export type Navigate = (view: View, select?: string) => void;

/** `System › monolith › Billing › Invoicing`: every part but the last goes to that view; the last is bold. */
export function Breadcrumb({ analysis, view, onNavigate }: { analysis: Analysis; view: View; onNavigate: Navigate }) {
  const parts = crumbs(analysis, view);
  return (
    <nav className="breadcrumb" aria-label="Where you are">
      {parts.map((c, i) => (
        <Fragment key={i}>
          {i > 0 && <span className="crumb-sep">›</span>}
          {i === parts.length - 1 ? (
            <span className="crumb crumb-current" aria-current="page">
              {c.label}
            </span>
          ) : c.view ? (
            <button className="crumb crumb-link" onClick={() => onNavigate(c.view!, c.select)}>
              {c.label}
            </button>
          ) : (
            <span className="crumb" title={L2_READY ? undefined : "The containers view (L2) is on its way"}>
              {c.label}
            </span>
          )}
        </Fragment>
      ))}
    </nav>
  );
}

/** `L2 · Containers` or `L3 · Components`; opens a menu to jump between the levels. */
export function LevelChip({ analysis, view, onNavigate }: { analysis: Analysis; view: View; onNavigate: Navigate }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc, true);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", esc, true);
    };
  }, [open]);
  const counts = levelCounts(analysis, view);
  return (
    <div className="level" ref={ref}>
      <button className="level-chip" onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open}>
        {view.level === 2 ? "L2 · Containers" : "L3 · Components"}
      </button>
      {open && (
        <div className="menu" role="menu">
          <button
            className={`menu-item${view.level === 2 ? " menu-item-current" : ""}`}
            role="menuitem"
            disabled={!L2_READY}
            title={L2_READY ? undefined : "The containers view (L2) is on its way"}
            onClick={() => {
              setOpen(false);
              onNavigate(SYSTEM);
            }}
          >
            <span>L2 · Containers</span>
            <span className="menu-count">{counts.l2}</span>
          </button>
          {counts.l3 && (
            <button className="menu-item menu-item-current" role="menuitem" onClick={() => setOpen(false)}>
              <span>L3 · Components in {counts.l3.label}</span>
              <span className="menu-count">{counts.l3.count}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** ⌘K: type to find any container or component, Enter to go there. */
export function JumpDialog({ analysis, onClose, onJump }: { analysis: Analysis; onClose(): void; onJump(t: JumpTarget): void }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const targets = useMemo(() => jumpTargets(analysis), [analysis]);
  const hits = searchTargets(targets, query);
  useEffect(() => setActive(0), [query]);
  const pick = (t: JumpTarget | undefined) => t && onJump(t);
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="jump" role="dialog" aria-label="Jump to" onMouseDown={(e) => e.stopPropagation()}>
        <input
          autoFocus
          className="jump-input"
          placeholder="Jump to a container or component…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            else if (e.key === "ArrowDown") setActive((i) => Math.min(i + 1, hits.length - 1));
            else if (e.key === "ArrowUp") setActive((i) => Math.max(i - 1, 0));
            else if (e.key === "Enter") pick(hits[active]);
            else return;
            e.preventDefault();
            e.stopPropagation();
          }}
        />
        <div className="jump-list" role="listbox">
          {hits.length === 0 && <div className="menu-empty">Nothing matches.</div>}
          {hits.map((t, i) => (
            <button key={`${t.kind}:${t.id}`} role="option" aria-selected={i === active} className={`menu-item${i === active ? " menu-item-active" : ""}`} onMouseEnter={() => setActive(i)} onClick={() => pick(t)}>
              <span>
                {t.kind === "container" && <i className="icon-container" aria-label="container" />}
                {t.label}
              </span>
              <span className="map-path">{t.where}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
