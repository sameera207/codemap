import { useEffect, useState } from "react";
import type { Analysis } from "@codemap/core";
import type { FileChange } from "../shared/state";
import type { Selection } from "./App";

const SHOWN = 100;
const MARK: Record<FileChange["kind"], string> = { new: "+", edited: "●", deleted: "−" };

function ago(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 10) return "now";
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h`;
}

/** Re-render every few seconds so "how long ago" stays right. */
function useNow(every: number): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [every]);
  return now;
}

/**
 * Files written, created or deleted while the map is open, newest first: whoever wrote them (any Claude
 * session, or you). Each shows the component it landed in, or that no component covers it.
 */
export function LiveChanges({ analysis, changes, selection, onSelect }: { analysis: Analysis; changes: FileChange[]; selection: Selection | undefined; onSelect(sel: Selection): void }) {
  const [open, setOpen] = useState(true);
  const now = useNow(5000);
  const label = (id: string) => analysis.map.components.find((b) => b.id === id)?.label ?? id;
  const unmapped = new Set(analysis.unmapped);

  const select = (c: FileChange) => {
    if (c.component && analysis.map.components.some((b) => b.id === c.component)) onSelect({ kind: "component", id: c.component });
    else if (c.kind !== "deleted" && unmapped.has(c.file)) onSelect({ kind: "file", file: c.file });
    else if (c.kind !== "deleted") void window.codemap.revealFile(c.file);
  };

  return (
    <>
      <div className="section-title section-row">
        <button className="section-toggle-inline" onClick={() => setOpen(!open)}>
          {open ? "▾" : "▸"} Live changes
        </button>
        <span className="section-actions">
          <span className="count">{changes.length}</span>
          {changes.length > 0 && (
            <button className="link-button" onClick={() => void window.codemap.clearChanges()} title="Empty this list and the +N badges on the map">
              Clear
            </button>
          )}
        </span>
      </div>
      {open && (
        <div className="live-changes">
          {changes.length === 0 && <div className="empty">Files appear here as they're written, by Claude or anyone else.</div>}
          {changes.slice(0, SHOWN).map((c) => {
            const slash = c.file.lastIndexOf("/");
            const active = (selection?.kind === "component" && selection.id === c.component) || (selection?.kind === "file" && selection.file === c.file);
            return (
              <button key={c.file} className={`live-change kind-${c.kind} ${active ? "active" : ""} ${now - c.at < 15_000 ? "fresh" : ""}`} onClick={() => select(c)} title={`${c.file}\n${c.kind}`}>
                <span className="live-mark">{MARK[c.kind]}</span>
                <span className="live-file">
                  <span className="live-name">{c.file.slice(slash + 1)}</span>
                  {slash > 0 && <span className="live-dir">{c.file.slice(0, slash)}</span>}
                </span>
                <span className={`live-place ${c.component ? "" : c.place === "unmapped" ? "text-error" : ""}`}>{c.component ? label(c.component) : c.place === "unmapped" ? "unmapped" : c.place === "map" ? "map" : ""}</span>
                <span className="count">{ago(now - c.at)}</span>
              </button>
            );
          })}
          {changes.length > SHOWN && <div className="empty">… {changes.length - SHOWN} more</div>}
        </div>
      )}
    </>
  );
}
