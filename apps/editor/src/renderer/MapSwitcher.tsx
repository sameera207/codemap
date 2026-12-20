import { useEffect, useRef, useState } from "react";
import type { RecentMap } from "../shared/state";

interface Props {
  /** The open map's name (system.md's label) and its repo root. */
  label: string;
  root: string;
  mapRoot: string;
}

/** Last two folders of a path, e.g. `workspace/codemap`, to tell same-named maps apart. */
const shortPath = (p: string) => p.split("/").filter(Boolean).slice(-2).join("/");

/**
 * The open map's name in the top bar. Clicking it lists recently opened maps and "Open map…",
 * so switching maps lives in one place instead of a button that's rarely needed.
 */
export function MapSwitcher({ label, root, mapRoot, compact }: Props & { compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const [recent, setRecent] = useState<RecentMap[]>([]);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    void window.codemap.recentMaps().then(setRecent);
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);

  const others = recent.filter((m) => m.root !== root);

  return (
    <div className="map-switcher" ref={ref}>
      {compact ? (
        // Beside the breadcrumb: the map's name is already its first part.
        <button className="map-switcher-button map-switcher-compact" onClick={() => setOpen(!open)} title={`Switch map · ${root}/${mapRoot}`} aria-label="Switch map" aria-haspopup="menu" aria-expanded={open}>
          <span className="caret">▾</span>
        </button>
      ) : (
        <button className="map-switcher-button" onClick={() => setOpen(!open)} title={`${root}/${mapRoot}`} aria-haspopup="menu" aria-expanded={open}>
          <span className="map-name">{label}</span>
          <span className="map-path">{shortPath(root)}</span>
          <span className="caret">▾</span>
        </button>
      )}
      {open && (
        <div className="menu" role="menu">
          <div className="menu-section">Recent maps</div>
          {others.length === 0 && <div className="menu-empty">No other maps opened yet.</div>}
          {others.map((m) => (
            <button
              key={m.root}
              className="menu-item"
              role="menuitem"
              title={m.root}
              onClick={() => {
                setOpen(false);
                void window.codemap.openMap(m.root);
              }}
            >
              <span>{m.label}</span>
              <span className="map-path">{shortPath(m.root)}</span>
            </button>
          ))}
          <div className="menu-divider" />
          <button
            className="menu-item"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              void window.codemap.openRepo();
            }}
          >
            Open map…
          </button>
          <button
            className="menu-item"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              void window.codemap.openFolder(root);
            }}
          >
            Show in Finder
          </button>
        </div>
      )}
    </div>
  );
}
