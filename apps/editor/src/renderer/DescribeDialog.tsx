import { useEffect, useMemo, useState } from "react";
import type { Analysis, ComponentStructure, GroupingResult } from "@codemap/core";
import type { DescribeGroup, EditorState } from "../shared/state";
import { slug } from "./NewComponentDialog";

/**
 * Describe a component (D21): group the files it owns today into nested components. Files stay where they are; the
 * lines between groups come from the code's references, so writing it keeps `codemap check` clean. Claude can send a
 * proposal (`/codemap:describe` → `codemap open --describe`), which the engineer adjusts here before writing it.
 */

interface Group {
  key: string;
  name: string;
  nameEdited: boolean;
  label: string;
  description: string;
  /** As proposed by Claude: its covers stay as written until its files change. */
  proposed?: { covers: string[]; files: string[] };
}

interface Props {
  analysis: Analysis;
  component: string;
  /** Claude's proposal, if this dialog was opened for one. */
  proposal?: EditorState["describe"];
  onClose(): void;
  onWritten(): void;
}

const COLORS = ["#2f6fdf", "#d9822b", "#2e9e6b", "#a54ec8", "#d6454f", "#1d9aa8", "#8a6d3b", "#5c6bc0"];
const CHECK_MS = 200;
const errorText = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
let nextKey = 0;
const newKey = () => `g${nextKey++}`;
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));


function commonFolder(files: string[]): string {
  if (!files.length) return "";
  let prefix = files[0].slice(0, files[0].lastIndexOf("/") + 1);
  for (const f of files) while (prefix && !f.startsWith(prefix)) prefix = prefix.slice(0, prefix.slice(0, -1).lastIndexOf("/") + 1);
  return prefix;
}

/** A folder in the file tree: single-child folders with no files of their own are folded into one row. */
interface Folder {
  /** Path relative to the dialog's common folder, ending in `/` ("" for the top). */
  path: string;
  /** What the row shows: the path below its parent row. */
  name: string;
  folders: Folder[];
  /** Files directly in it (full paths). */
  files: string[];
  /** Every file under it (full paths). */
  all: string[];
}

/** Lists start collapsed past this many files, so a big component opens at its top folders. */
const EXPAND_ALL_UP_TO = 40;

function buildTree(files: string[], prefix: string): Folder {
  const root: Folder = { path: "", name: "", folders: [], files: [], all: [] };
  const byPath = new Map<string, Folder>([["", root]]);
  for (const f of files) {
    const parts = f.slice(prefix.length).split("/");
    let at = root;
    at.all.push(f);
    for (let i = 0; i < parts.length - 1; i++) {
      const path = parts.slice(0, i + 1).join("/") + "/";
      let next = byPath.get(path);
      if (!next) {
        next = { path, name: parts[i] + "/", folders: [], files: [], all: [] };
        byPath.set(path, next);
        at.folders.push(next);
      }
      next.all.push(f);
      at = next;
    }
    at.files.push(f);
  }
  const fold = (d: Folder): Folder => {
    let x = d;
    while (x !== root && !x.files.length && x.folders.length === 1) x = { ...x.folders[0], name: x.name + x.folders[0].name };
    return { ...x, folders: x.folders.map(fold).sort((a, b) => a.name.localeCompare(b.name)), files: [...x.files].sort() };
  };
  return fold(root);
}

/** Each file's chain of rows from the top: the folder rows it sits under, then the file. */
function chains(tree: Folder): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const walk = (d: Folder, above: string[]) => {
    const here = d.path ? [...above, d.path] : above;
    for (const f of d.files) out.set(f, [...here, f]);
    for (const c of d.folders) walk(c, here);
  };
  walk(tree, []);
  return out;
}

export function DescribeDialog({ analysis, component, proposal, onClose, onWritten }: Props) {
  const parent = analysis.map.components.find((b) => b.id === component);
  const parentLabel = parent?.label ?? component;
  const [structure, setStructure] = useState<ComponentStructure>();
  const [groups, setGroups] = useState<Group[]>([]);
  /** File → group key; a file not here stays in the parent. */
  const [assign, setAssign] = useState<Record<string, string>>({});
  const [parentDescription, setParentDescription] = useState(proposal?.description ?? "");
  const [result, setResult] = useState<GroupingResult>();
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState(false);

  // The facts, and Claude's proposal laid out as files.
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const s = await window.codemap.componentStructure(component);
        if (!live) return;
        setStructure(s);
        if (!proposal?.groups?.length) return;
        const r = await window.codemap.tryGrouping(component, proposal.groups.map((g) => ({ id: g.id, label: g.label, description: g.description, covers: g.covers })));
        if (!live) return;
        const next: Group[] = proposal.groups.map((g, i) => {
          const files = [...r.groups[i].files, ...r.groups[i].tests];
          return { key: newKey(), name: r.groups[i].id.slice(component.length + 1), nameEdited: true, label: g.label, description: g.description ?? "", proposed: { covers: g.covers, files } };
        });
        const a: Record<string, string> = {};
        for (const g of next) for (const f of g.proposed!.files) a[f] = g.key;
        setGroups(next);
        setAssign(a);
      } catch (e) {
        if (live) setError(errorText(e));
      }
    })();
    return () => {
      live = false;
    };
  }, [component, proposal?.at]);

  const filesOf = (key: string) =>
    Object.entries(assign)
      .filter(([, k]) => k === key)
      .map(([f]) => f)
      .sort();
  const toSend = (): DescribeGroup[] =>
    groups.map((g) => {
      const files = filesOf(g.key);
      const base = { id: `${component}/${g.name}`, label: g.label, description: g.description };
      return g.proposed && sameSet(files, g.proposed.files) ? { ...base, covers: g.proposed.covers } : { ...base, files };
    });

  // Check the grouping live as it changes, and again after each check run.
  const sent = JSON.stringify(toSend());
  useEffect(() => {
    if (!structure || !groups.length) {
      setResult(undefined);
      return;
    }
    let live = true;
    setChecking(true);
    const t = setTimeout(() => {
      window.codemap
        .tryGrouping(component, JSON.parse(sent) as DescribeGroup[])
        .then((r) => live && setResult(r))
        .catch((e) => live && setError(errorText(e)))
        .finally(() => live && setChecking(false));
    }, CHECK_MS);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [sent, structure, analysis]);

  const all = useMemo(() => (structure ? [...structure.files.map((f) => f.file), ...structure.tests.map((t) => t.file), ...structure.other] : []), [structure]);
  const prefix = useMemo(() => commonFolder(all), [all]);
  const short = (f: string) => f.slice(prefix.length);
  const facts = useMemo(() => {
    const m = new Map<string, string[]>();
    if (!structure) return m;
    const add = (f: string, tag: string) => m.set(f, [...(m.get(f) ?? []), tag]);
    structure.layers.forEach((l, i) => l.forEach((f) => add(f, `layer ${i}`)));
    for (const h of structure.hubs) add(h.file, `hub ×${h.importedBy}`);
    for (const c of structure.cycles) for (const f of c) add(f, "loop");
    for (const e of structure.entryPoints) add(e.file, `entry from ${e.from.map((x) => x.component).join(", ")}`);
    for (const f of structure.unconnected) add(f, "unconnected");
    for (const t of structure.tests) add(t.file, "test");
    return m;
  }, [structure]);
  const locOf = useMemo(() => new Map(structure?.files.map((f) => [f.file, f.loc]) ?? []), [structure]);
  const tree = useMemo(() => buildTree(all, prefix), [all, prefix]);
  /** A row's name as its own row shows it: a folder (folded ones in full), or a file's name. */
  const rowName = useMemo(() => {
    const names = new Map<string, string>();
    const walk = (d: Folder) => {
      names.set(d.path, d.name);
      d.folders.forEach(walk);
    };
    walk(tree);
    return (id: string) => names.get(id) ?? id.split("/").pop()!;
  }, [tree]);
  /**
   * References between rows that sit side by side in the tree (same parent row), rolled up from the files under
   * them: what a folder uses and what uses it, at the level a group would be drawn.
   */
  const siblingRefs = useMemo(() => {
    const uses = new Map<string, Map<string, number>>();
    const usedBy = new Map<string, Map<string, number>>();
    if (!structure) return { uses, usedBy };
    const chain = chains(tree);
    const add = (m: Map<string, Map<string, number>>, a: string, b: string, n: number) => {
      const inner = m.get(a) ?? new Map<string, number>();
      inner.set(b, (inner.get(b) ?? 0) + n);
      m.set(a, inner);
    };
    for (const r of structure.references) {
      const a = chain.get(r.from);
      const b = chain.get(r.to);
      if (!a || !b) continue;
      let i = 0;
      while (i < a.length && i < b.length && a[i] === b[i]) i++;
      if (i >= a.length || i >= b.length) continue;
      add(uses, a[i], b[i], r.count);
      add(usedBy, b[i], a[i], r.count);
    }
    return { uses, usedBy };
  }, [structure, tree]);
  const [expanded, setExpanded] = useState<Set<string>>();
  useEffect(() => {
    if (!structure) return;
    const open = new Set<string>();
    if (all.length <= EXPAND_ALL_UP_TO) {
      const walk = (d: Folder) => {
        open.add(d.path);
        d.folders.forEach(walk);
      };
      walk(tree);
    }
    setExpanded(open);
  }, [tree]);
  const toggle = (path: string) =>
    setExpanded((e) => {
      const next = new Set(e);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  const setAllExpanded = (open: boolean) => {
    const paths = new Set<string>();
    if (open) {
      const walk = (d: Folder) => {
        paths.add(d.path);
        d.folders.forEach(walk);
      };
      walk(tree);
    }
    setExpanded(paths);
  };
  const folderFacts = useMemo(() => {
    const m = new Map<string, string[]>();
    if (!structure) return m;
    const hubs = new Set(structure.hubs.map((h) => h.file));
    const entries = new Map(structure.entryPoints.map((e) => [e.file, e.from.map((x) => x.component)]));
    const walk = (d: Folder) => {
      const tags: string[] = [];
      const hubCount = d.all.filter((f) => hubs.has(f)).length;
      if (hubCount) tags.push(hubCount === 1 ? "hub inside" : `${hubCount} hubs inside`);
      const from = new Set(d.all.flatMap((f) => entries.get(f) ?? []));
      if (from.size) tags.push(`entry from ${[...from].sort().join(", ")}`);
      const uses = siblingRefs.uses.get(d.path);
      const back = [...(uses?.keys() ?? [])].filter((x) => siblingRefs.uses.get(x)?.has(d.path));
      if (back.length) tags.push(`two-way with ${back.map(rowName).join(", ")}`);
      m.set(d.path, tags);
      d.folders.forEach(walk);
    };
    walk(tree);
    return m;
  }, [structure, tree, siblingRefs, rowName]);
  const codeLoc = (files: string[]) => files.reduce((n, f) => n + (locOf.get(f) ?? 0), 0);

  const colorOf = (key: string) => COLORS[groups.findIndex((g) => g.key === key) % COLORS.length];
  const labelOf = (id: string) => groups.find((g) => `${component}/${g.name}` === id)?.label || id;
  const setGroup = (key: string, patch: Partial<Group>) => setGroups((gs) => gs.map((g) => (g.key === key ? { ...g, ...patch } : g)));
  const assignFiles = (files: string[], key: string) =>
    setAssign((a) => {
      const next = { ...a };
      for (const f of files) {
        if (key) next[f] = key;
        else delete next[f];
      }
      return next;
    });
  const addGroup = () => setGroups((gs) => [...gs, { key: newKey(), name: "", nameEdited: false, label: "", description: "" }]);
  const removeGroup = (key: string) => {
    setGroups((gs) => gs.filter((g) => g.key !== key));
    assignFiles(filesOf(key), "");
  };

  const clean = !!result && result.groups.length === groups.length && !result.problems.length && !result.overlaps.length && !result.emptyCovers.length && !result.outside.length;
  const canWrite = clean && !checking && !saving && groups.length > 0;
  const write = async () => {
    if (!canWrite) return;
    setSaving(true);
    setError(undefined);
    try {
      await window.codemap.writeGrouping(component, toSend(), parent?.description ? undefined : parentDescription);
      onWritten();
    } catch (e) {
      setError(errorText(e));
      setSaving(false);
    }
  };
  const dismiss = async () => {
    await window.codemap.dismissDescribe(component);
    onClose();
  };
  const left = all.filter((f) => !assign[f]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !saving && onClose()}>
      <div className="modal modal-wide" role="dialog" aria-label={`Describe ${parentLabel}`} onKeyDown={(e) => e.key === "Escape" && !saving && onClose()}>
        <header className="modal-head">
          <div>
            <div className="inspector-title">Describe {parentLabel}</div>
            <div className="field-note">Group the files it has today into nested components. Files stay where they are; the lines between groups come from the code.</div>
          </div>
          <button className="icon-button" onClick={onClose} disabled={saving} title="Close">
            ✕
          </button>
        </header>
        {!structure ? (
          <div className="modal-body">{error ? <span className="text-error">{error}</span> : "Reading references…"}</div>
        ) : (
          <div className="modal-body describe-body">
            <section className="describe-files">
              <div className="label label-row">
                <span>
                  Files ({all.length}){prefix && <span className="field-note"> in {prefix}</span>}
                </span>
                {tree.folders.length > 0 && (
                  <span>
                    <button className="link" onClick={() => setAllExpanded(true)}>
                      Expand all
                    </button>{" "}
                    ·{" "}
                    <button className="link" onClick={() => setAllExpanded(false)}>
                      Collapse
                    </button>
                  </span>
                )}
              </div>
              <div className="field-note">Pick a group for a folder to give it everything inside; open a folder to make exceptions.</div>
              <FolderRows
                folder={tree}
                depth={0}
                expanded={expanded ?? new Set()}
                toggle={toggle}
                assign={assign}
                groups={groups}
                parentLabel={parentLabel}
                saving={saving}
                colorOf={colorOf}
                assignFiles={assignFiles}
                facts={facts}
                folderFacts={folderFacts}
                siblingRefs={siblingRefs}
                rowName={rowName}
                locOf={locOf}
                codeLoc={codeLoc}
              />
            </section>
            <section className="describe-side">
              <div className="label label-row">
                <span>Nested components ({groups.length})</span>
                <button className="link" onClick={addGroup} disabled={saving}>
                  + Add
                </button>
              </div>
              {!groups.length && (
                <div className="field-note">
                  Add a group, then pick it for files on the left.{" "}
                  {!proposal?.groups && (
                    <>
                      Or ask Claude for a proposal:{" "}
                      <button
                        className="link"
                        onClick={async () => {
                          await window.codemap.copyText(`/codemap:describe ${component}`);
                          setCopied(true);
                          setTimeout(() => setCopied(false), 2500);
                        }}
                      >
                        {copied ? "copied: paste it into Claude Code" : `copy /codemap:describe ${component}`}
                      </button>
                    </>
                  )}
                </div>
              )}
              {groups.map((g) => {
                const r = result?.groups.find((x) => x.id === `${component}/${g.name}`);
                const n = filesOf(g.key).length;
                return (
                  <div key={g.key} className="describe-group" style={{ borderLeftColor: colorOf(g.key) }}>
                    <div className="describe-group-head">
                      <input
                        value={g.label}
                        placeholder="Name, e.g. Map Model"
                        onChange={(e) => setGroup(g.key, { label: e.target.value, ...(g.nameEdited ? {} : { name: slug(e.target.value) }) })}
                        disabled={saving}
                      />
                      <button className="icon-button" onClick={() => removeGroup(g.key)} disabled={saving} title="Remove: its files stay in the parent">
                        ✕
                      </button>
                    </div>
                    <div className="id-input">
                      <span className="id-prefix">{component}/</span>
                      <input value={g.name} onChange={(e) => setGroup(g.key, { name: e.target.value, nameEdited: true })} disabled={saving} />
                    </div>
                    <input value={g.description} placeholder="One line: what it does" onChange={(e) => setGroup(g.key, { description: e.target.value })} disabled={saving} />
                    <div className="field-note">
                      {n} file{n === 1 ? "" : "s"}
                      {r ? ` · ${r.loc} lines` : ""}
                      {g.proposed && sameSet(filesOf(g.key), g.proposed.files) ? " · as proposed" : ""}
                    </div>
                    {r && r.covers.length > 0 && (
                      <div className="describe-covers" title={r.covers.join("\n")}>
                        {r.covers.length <= 4 ? r.covers.map((c) => (c.startsWith(prefix) ? c.slice(prefix.length) : c)).join(", ") : `${r.covers.length} covers (pick whole folders to make them fewer)`}
                      </div>
                    )}
                  </div>
                );
              })}
              <div className="field-note">
                Stays in {parentLabel}: {left.length} file{left.length === 1 ? "" : "s"}. The parent may use every group.
              </div>
              {!parent?.description && (
                <>
                  <label className="label" htmlFor="describe-desc">
                    Description of {parentLabel}
                  </label>
                  <input id="describe-desc" value={parentDescription} placeholder="One line: what this component is for" onChange={(e) => setParentDescription(e.target.value)} disabled={saving} />
                </>
              )}
              {result && (
                <>
                  <div className="label">Lines the code needs{checking ? " …" : ""}</div>
                  {!result.lines.length && <div className="field-note">None: no group references another.</div>}
                  <ul className="describe-lines">
                    {result.lines.map((l) => (
                      <li key={`${l.from}>${l.to}`} title={l.examples.join("\n")}>
                        {labelOf(l.from)} → {labelOf(l.to)}{" "}
                        <span className={l.count === 1 ? "describe-tag describe-tag-strong" : "describe-tag"}>{l.count === 1 ? "1 reference" : `${l.count} references`}</span>
                        {result.twoWay.some(([a, b]) => (a === l.from && b === l.to) || (a === l.to && b === l.from)) && <span className="describe-tag describe-tag-strong">two-way</span>}
                      </li>
                    ))}
                  </ul>
                  <Problems result={result} short={short} labelOf={labelOf} />
                </>
              )}
              <Facts structure={structure} short={short} />
            </section>
          </div>
        )}
        <footer className="modal-foot">
          {error && <span className="text-error">{error}</span>}
          {!error && proposal?.waiting && (
            <span className="field-note">{proposal.stalled ? 'Claude stopped waiting: after you write or dismiss, type "continue" in Claude Code.' : "Claude is waiting: write or dismiss to hand it back."}</span>
          )}
          <span className="spacer" />
          {proposal && (
            <button className="button button-quiet" onClick={() => void dismiss()} disabled={saving} title="Drop the proposal without writing anything">
              Dismiss proposal
            </button>
          )}
          <button className="button button-quiet" onClick={onClose} disabled={saving}>
            Close
          </button>
          <button className="button" onClick={() => void write()} disabled={!canWrite} title={canWrite ? undefined : "Every group needs a name and files, and no problems"}>
            {saving ? "Writing…" : `Write ${groups.length || ""} nested component${groups.length === 1 ? "" : "s"}`}
          </button>
        </footer>
      </div>
    </div>
  );
}

function FolderRows(props: {
  folder: Folder;
  depth: number;
  expanded: Set<string>;
  toggle(path: string): void;
  assign: Record<string, string>;
  groups: Group[];
  parentLabel: string;
  saving: boolean;
  colorOf(key: string): string;
  assignFiles(files: string[], key: string): void;
  facts: Map<string, string[]>;
  folderFacts: Map<string, string[]>;
  siblingRefs: { uses: Map<string, Map<string, number>>; usedBy: Map<string, Map<string, number>> };
  rowName(id: string): string;
  locOf: Map<string, number>;
  codeLoc(files: string[]): number;
}) {
  const { folder, depth, expanded, toggle, assign, groups, parentLabel, saving, colorOf, assignFiles, facts, folderFacts, siblingRefs, rowName, locOf, codeLoc } = props;
  const indent = { paddingLeft: depth * 14 };
  const refs = (id: string) => {
    const fmt = (m?: Map<string, number>) =>
      [...(m ?? new Map<string, number>()).entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([x, n]) => `${rowName(x)} ${n}`)
        .join(" · ");
    const out = fmt(siblingRefs.uses.get(id));
    const back = fmt(siblingRefs.usedBy.get(id));
    if (!out && !back) return null;
    return (
      <div className="describe-refs" style={{ paddingLeft: depth * 14 + 34 }} title="References to and from the rows beside it, rolled up from the files inside">
        {out && <span>→ {out}</span>}
        {back && <span>← {back}</span>}
      </div>
    );
  };
  return (
    <>
      {folder.folders.map((d) => {
        const keys = new Set(d.all.map((f) => assign[f] ?? ""));
        const one = keys.size === 1 ? [...keys][0] : undefined;
        const open = expanded.has(d.path);
        return (
          <div key={d.path} className="describe-folder">
            <div className="describe-row describe-folder-row" style={indent}>
              <button className="describe-toggle" onClick={() => toggle(d.path)} title={open ? "Collapse" : "Open to pick files one by one"}>
                {open ? "▾" : "▸"}
              </button>
              <i className={`describe-dot ${keys.size > 1 ? "describe-dot-mixed" : ""}`} style={{ background: one ? colorOf(one) : keys.size > 1 ? undefined : "transparent" }} />
              <span className="describe-name" title={d.path} onClick={() => toggle(d.path)}>
                {d.name}
              </span>
              <span className="describe-loc">
                {d.all.length} file{d.all.length === 1 ? "" : "s"} · {codeLoc(d.all)} lines
              </span>
              {(folderFacts.get(d.path) ?? []).map((t) => (
                <span key={t} className={`describe-tag ${t.startsWith("two-way") || t.includes("hub") ? "describe-tag-strong" : ""}`}>
                  {t}
                </span>
              ))}
              <GroupSelect value={one ?? "*"} mixed={keys.size > 1} groups={groups} parentLabel={parentLabel} onChange={(k) => assignFiles(d.all, k)} disabled={saving} />
            </div>
            {refs(d.path)}
            {open && <FolderRows {...props} folder={d} depth={depth + 1} />}
          </div>
        );
      })}
      {folder.files.map((f) => (
        <div key={f}>
          <div className="describe-row" style={indent}>
            <span className="describe-toggle-space" />
            <i className="describe-dot" style={{ background: assign[f] ? colorOf(assign[f]) : "transparent" }} />
            <span className="describe-name" title={f}>
              {f.split("/").pop()}
            </span>
            {locOf.has(f) && <span className="describe-loc">{locOf.get(f)}</span>}
            {(facts.get(f) ?? []).map((t) => (
              <span key={t} className={`describe-tag ${t.startsWith("hub") || t === "loop" ? "describe-tag-strong" : ""}`}>
                {t}
              </span>
            ))}
            <GroupSelect value={assign[f] ?? ""} groups={groups} parentLabel={parentLabel} onChange={(k) => assignFiles([f], k)} disabled={saving} />
          </div>
          {folder.folders.length > 0 && refs(f)}
        </div>
      ))}
    </>
  );
}

function GroupSelect({
  value,
  groups,
  parentLabel,
  onChange,
  mixed,
  disabled,
}: {
  value: string;
  groups: Group[];
  parentLabel: string;
  onChange(key: string): void;
  mixed?: boolean;
  disabled?: boolean;
}) {
  return (
    <select className="describe-select" value={value} onChange={(e) => e.target.value !== "*" && onChange(e.target.value)} disabled={disabled}>
      {mixed && <option value="*">mixed</option>}
      <option value="">stays in {parentLabel}</option>
      {groups.map((g) => (
        <option key={g.key} value={g.key}>
          {g.label || g.name || "(unnamed)"}
        </option>
      ))}
    </select>
  );
}

function Problems({ result, short, labelOf }: { result: GroupingResult; short(f: string): string; labelOf(id: string): string }) {
  const items = [
    ...result.problems.map((p) => p.replace(/`/g, "")),
    ...result.overlaps.map((o) => `${short(o.file)} is taken by ${o.groups.map(labelOf).join(" and ")}`),
    ...result.emptyCovers.map((e) => `${labelOf(e.group)}: ${e.glob} takes no file`),
    ...result.outside.map((o) => `${labelOf(o.group)} would take ${o.file}${o.owner ? `, owned by ${o.owner}` : " (unmapped)"}`),
  ];
  if (!items.length) return <div className="text-ok field-note">Writes cleanly: with these lines, checks stay clear.</div>;
  const MAX = 20;
  return (
    <>
      <div className="label text-error">Problems</div>
      <ul className="describe-problems">
        {items.slice(0, MAX).map((p) => (
          <li key={p} className="text-error">
            {p}
          </li>
        ))}
        {items.length > MAX && <li className="text-error">and {items.length - MAX} more</li>}
      </ul>
    </>
  );
}

function Facts({ structure: s, short }: { structure: ComponentStructure; short(f: string): string }) {
  return (
    <details className="describe-facts">
      <summary className="label">What the code shows</summary>
      <ul>
        <li>{s.hubs.length ? `Hubs: ${s.hubs.map((h) => `${short(h.file)} (${h.importedBy})`).join(", ")}. Whichever group holds a hub, most others need a line to it.` : "No hubs."}</li>
        <li>{s.cycles.length ? `Reference loops (keep together, or the groups depend on each other): ${s.cycles.map((c) => c.map(short).join(", ")).join("; ")}.` : "No reference loops."}</li>
        {s.layers.length > 1 && <li>{s.layers.length} layers: layer 0 references nothing else here; each builds on the ones below.</li>}
        <li>
          {s.entryPoints.length
            ? `Entered through: ${s.entryPoints.map((e) => `${short(e.file)} (from ${e.from.map((f) => `${f.component} ×${f.count}`).join(", ")})`).join("; ")}.`
            : "No other component references its files."}
        </li>
        {s.uses.length > 0 && <li>Uses: {s.uses.map((u) => `${u.component} ×${u.count}`).join(", ")}.</li>}
        {s.nested.length > 0 && <li>Already nested: {s.nested.map((n) => n.label).join(", ")} (their files aren't listed).</li>}
      </ul>
    </details>
  );
}
