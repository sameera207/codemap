import { useState } from "react";
import type { Analysis, Box } from "@portolan/core";
import type { Selection } from "./App";

interface Props {
  analysis: Analysis;
  selection: Selection | undefined;
  onSelect(sel: Selection): void;
}

const MAX_UNCHARTED = 300;

export function Sidebar({ analysis, selection, onSelect }: Props) {
  const [showUncharted, setShowUncharted] = useState(true);
  const { boxes } = analysis.chart;
  const errors = (id: string) => analysis.findings.some((f) => f.box === id && f.severity === "error");

  const tree = (parent: string | undefined, depth: number): JSX.Element[] =>
    boxes
      .filter((b: Box) => b.parent === parent)
      .flatMap((b) => [
        <button
          key={b.id}
          className={`tree-item ${selection?.kind === "box" && selection.id === b.id ? "active" : ""}`}
          style={{ paddingLeft: 12 + depth * 14 }}
          onClick={() => onSelect({ kind: "box", id: b.id })}
          title={b.id}
        >
          <span className={`dot ${errors(b.id) ? "dot-error" : "dot-ok"}`} />
          <span className="tree-label">{b.label}</span>
          {b.dragons && <span className="dragons-mark">⚠</span>}
          <span className="count">{analysis.filesByBox[b.id]?.length ?? 0}</span>
        </button>,
        ...tree(b.id, depth + 1),
      ]);

  return (
    <aside className="sidebar">
      <div className="section-title">Boxes</div>
      <nav className="tree">{tree(undefined, 0)}</nav>
      <button className="section-title section-toggle" onClick={() => setShowUncharted(!showUncharted)}>
        <span>{showUncharted ? "▾" : "▸"} Uncharted</span>
        <span className="count">{analysis.uncharted.length}</span>
      </button>
      {showUncharted && (
        <div className="uncharted">
          {analysis.uncharted.length === 0 && <div className="empty">Every file is charted.</div>}
          {analysis.uncharted.slice(0, MAX_UNCHARTED).map((f) => (
            <button
              key={f}
              className={`file ${selection?.kind === "file" && selection.file === f ? "active" : ""}`}
              onClick={() => onSelect({ kind: "file", file: f })}
              title={f}
            >
              {f}
            </button>
          ))}
          {analysis.uncharted.length > MAX_UNCHARTED && <div className="empty">… {analysis.uncharted.length - MAX_UNCHARTED} more</div>}
        </div>
      )}
    </aside>
  );
}
