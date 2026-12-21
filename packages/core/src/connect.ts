// Hand-drawn connections, each with a note on what it means: planned connections (at least one end
// is a planned component, or the line is planned for an open goal of the component it starts from) and
// connections to a component in another codebase (code here can't show those).
// Other lines between built components come from the code (checks show what it actually references),
// so they aren't drawn here.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMap, isScalar, isSeq, parseDocument, YAMLMap, YAMLSeq, type Document } from "yaml";
import { loadMap } from "./map.js";
import { loadConfig } from "./config.js";
import { isAncestor } from "./ownership.js";
import { parentLine } from "./nesting.js";
import { isExternalComponent, remoteTarget } from "./codebases.js";
import { renderMap, writeRendered } from "./render.js";
import { editGoal } from "./edit.js";
import type { CodeMap } from "./types.js";

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/**
 * Which line: the component it starts in, the component it goes to, the port it goes through, if any, and the
 * goal it's planned for, if any. A pair can have a line that works today and lines planned for new goals beside it.
 */
export interface LineRef {
  from: string;
  to: string;
  via?: string;
  /** The open goal on `from` the line is planned for; none for a line that works today. */
  goal?: string;
}

/** Whether `from` has an open goal `goal`. */
const hasGoal = (map: Pick<CodeMap, "components">, from: string, goal: string | undefined) =>
  !!goal && !!map.components.find((b) => b.id === from)?.goals?.some((g) => g.id === goal);

/** A line is planned while either end is a planned component, or while the goal it's planned for is open. */
export function isPlannedLine(map: Pick<CodeMap, "components">, line: LineRef): boolean {
  return map.components.some((b) => (b.id === line.from || b.id === line.to) && b.status === "planned") || hasGoal(map, line.from, line.goal);
}

/**
 * A line between components in different codebases where at least one is in another repo: checks here
 * can't see it in the code, so it's drawn by hand, like a planned connection.
 */
export function isCrossCodebaseLine(map: Pick<CodeMap, "components" | "codebases">, line: LineRef): boolean {
  const from = map.components.find((b) => b.id === line.from);
  const to = map.components.find((b) => b.id === line.to);
  if (from && !to && remoteTarget(line.to)) return true;
  if (!from || !to || (from.codebase ?? "") === (to.codebase ?? "")) return false;
  return isExternalComponent(map, from) || isExternalComponent(map, to);
}

/** Drawn by hand rather than observed in code: planned, or to another codebase. */
export function isDrawnLine(map: Pick<CodeMap, "components" | "codebases">, line: LineRef): boolean {
  return isPlannedLine(map, line) || isCrossCodebaseLine(map, line);
}

const sameLine = (a: LineRef, b: LineRef) =>
  a.from === b.from && a.to === b.to && (a.via || undefined) === (b.via || undefined) && (a.goal || undefined) === (b.goal || undefined);

const describe = (line: LineRef) => `${line.from} → ${line.to}${line.via ? ` via ${line.via}` : ""}${line.goal ? ` for goal ${line.goal}` : ""}`;

/**
 * The lines planned for goal `goal` of `from` that a line which works today already covers (same ends and port):
 * once the goal is built each merges into that line, and its note can be folded into the line's note.
 */
export function goalMerges(map: Pick<CodeMap, "lines">, from: string, goal: string): { to: string; via?: string; note?: string; existingNote?: string }[] {
  return map.lines
    .filter((l) => l.from === from && l.goal === goal)
    .flatMap((l) => {
      const twin = map.lines.find((o) => sameLine(o, { from, to: l.to, via: l.via }));
      return twin ? [{ to: l.to, ...(l.via ? { via: l.via } : {}), ...(l.note ? { note: l.note } : {}), ...(twin.note ? { existingNote: twin.note } : {}) }] : [];
    });
}

function cleanNote(note: string): string {
  const t = note.trim();
  if (/[\r\n]/.test(t)) throw new Error("the note must be a single line");
  return t;
}

/**
 * A warning for a connection that links a nested component past its parent (D26), naming the line to draw
 * instead; undefined when it's fine. The connection can still be made: checks warn about it.
 */
export function connectNotice(map: Pick<CodeMap, "components">, line: LineRef): string | undefined {
  const up = parentLine(map.components, line.from, line.to);
  return up && `nested components link through their parents: ${up.from} → ${up.to} covers this, and checks warn about ${line.from} → ${line.to}`;
}

/** Why `from` can't be connected to `to` (via `via`), or undefined if it can. */
export function connectProblem(map: CodeMap, line: LineRef): string | undefined {
  const from = map.components.find((b) => b.id === line.from);
  if (!from) return `no component ${line.from}`;
  if (from.foreign) return `${from.label} is in ${from.foreign.codebase}'s own map: open that map to connect it`;
  const remote = !map.components.some((b) => b.id === line.to && !b.foreign) ? remoteTarget(line.to) : undefined;
  if (remote) {
    // A component in another repo's own map. Its port is checked against that map (cross-repo check).
    const cb = map.codebases.find((c) => c.id === remote.codebase);
    if (!cb || cb.workspace?.viewOnly) return `declare ${remote.codebase} as a codebase of this repo first`;
    if (cb.home) return `${remote.codebase} is this repo`;
    if (!remote.id) return `name a component in ${remote.codebase}`;
    if (line.goal && !hasGoal(map, from.id, line.goal)) return `${from.label} has no open goal ${line.goal}; a connection is planned for a goal of the component it starts from`;
    if (map.lines.some((l) => sameLine(l, line))) return `${from.label} already connects to ${line.to}${line.via ? ` via ${line.via}` : ""}`;
    return undefined;
  }
  const to = map.components.find((b) => b.id === line.to);
  if (!to) return `no component ${line.to}`;
  if (from.id === to.id) return "a component can't connect to itself";
  if (isAncestor(from.id, to.id) || isAncestor(to.id, from.id)) return "a component and a component nested in it are already related; they don't need a line";
  if (line.goal && !hasGoal(map, from.id, line.goal)) {
    return `${from.label} has no open goal ${line.goal}; a connection is planned for a goal of the component it starts from`;
  }
  if (from.status !== "planned" && to.status !== "planned" && !line.goal && !isCrossCodebaseLine(map, line)) {
    return from.goals?.length
      ? `both components are built, so a new connection between them is planned for a goal: pick which of ${from.label}'s open goals it's for`
      : `both components are built in this repo, so their connections come from the code: checks show what it references. To plan a new one, add a goal to ${from.label} first (the line starts there), or connect a planned component, or one in another codebase`;
  }
  if (line.via) {
    const known = to.ports.some((p) => p.name === line.via) || from.ports.some((p) => p.name === line.via && p.direction === "outbound");
    if (!known) return `${line.via} is neither a port of ${to.id} nor an outbound port of ${from.id}`;
  }
  if (map.lines.some((l) => sameLine(l, line)))
    return line.goal
      ? `${from.label} already has a line to ${to.label}${line.via ? ` via ${line.via}` : ""} planned for goal ${line.goal}`
      : `${from.label} already connects to ${to.label}${line.via ? ` via ${line.via}` : ""}`;
  return undefined;
}

/** Edit one component file's frontmatter `lines` list and write it back with the notes intact. */
function editLines(text: string, edit: (lines: YAMLSeq, doc: Document) => void): string {
  const m = FRONTMATTER.exec(text);
  if (!m) throw new Error("component file has no frontmatter");
  const doc = parseDocument(m[1]);
  if (doc.errors.length) throw new Error(doc.errors[0].message);
  let lines = doc.get("lines", true);
  if (lines === undefined || lines === null) {
    lines = new YAMLSeq();
    doc.set("lines", lines);
  }
  if (!isSeq(lines)) throw new Error("`lines` must be a list");
  edit(lines, doc);
  if (!lines.items.length) doc.delete("lines");
  return `---\n${doc.toString({ lineWidth: 0 }).trimEnd()}\n---\n${text.slice(m[0].length)}`;
}

/** The index of the item for `to` (and `via`, and `goal`) in a `lines` list: `- billing` or `- { to: billing, via: X, goal: Y }`. */
export function findItem(lines: YAMLSeq, to: string, via: string | undefined, goal?: string): number {
  return lines.items.findIndex((item) => {
    if (isScalar(item)) return item.value === to && !via && !goal;
    if (isMap(item))
      return item.get("to") === to && ((item.get("via") as string | undefined) || undefined) === (via || undefined) && ((item.get("goal") as string | undefined) || undefined) === (goal || undefined);
    return false;
  });
}

function writeComponent(root: string, from: string, edit: (text: string) => string): string[] {
  const config = loadConfig(root);
  const component = loadMap(root, config.mapRoot).map.components.find((b) => b.id === from);
  if (!component) throw new Error(`no component ${from}`);
  const path = join(root, component.file);
  const before = readFileSync(path, "utf8");
  const after = edit(before);
  if (after !== before) writeFileSync(path, after);
  const { map } = loadMap(root, config.mapRoot);
  return [...new Set([...(after !== before ? [component.file] : []), ...writeRendered(root, renderMap(root, map))])];
}

function loaded(root: string): CodeMap {
  return loadMap(root, loadConfig(root).mapRoot).map;
}

/** Why the line can't be added (see `connectProblem`), or undefined. */
export function checkConnect(root: string, line: LineRef): string | undefined {
  return connectProblem(loaded(root), line);
}

/**
 * Add a planned connection: `{ to, via?, note }` in `from`'s `lines`. The note says what the
 * connection means; `/codemap:build` and the briefs pass it on to whoever builds the components.
 * Returns the repo-relative files written.
 */
export function connectComponents(root: string, line: LineRef & { note: string }): string[] {
  const problem = checkConnect(root, line);
  if (problem) throw new Error(problem);
  const note = cleanNote(line.note);
  if (!note) throw new Error("say what the connection means");
  return writeComponent(root, line.from, (text) =>
    editLines(text, (lines, doc) => {
      const node = doc.createNode({ to: line.to, ...(line.via ? { via: line.via } : {}), ...(line.goal ? { goal: line.goal } : {}), note }) as YAMLMap;
      node.flow = !!lines.flow;
      lines.items.push(node);
    }),
  );
}

/** Change (or, with an empty string, remove) the note on any declared line. */
export function setLineNote(root: string, line: LineRef, note: string): string[] {
  const clean = cleanNote(note);
  if (!loaded(root).lines.some((l) => sameLine(l, line))) throw new Error(`no line ${describe(line)}`);
  return writeComponent(root, line.from, (text) =>
    editLines(text, (lines, doc) => {
      const i = findItem(lines, line.to, line.via, line.goal);
      if (i < 0) throw new Error(`no line to ${line.to} in ${line.from}`);
      let item = lines.items[i];
      if (isScalar(item)) {
        if (!clean) return;
        // `- billing` becomes `- { to: billing, note: … }`, or a block map in a block list.
        item = doc.createNode({ to: line.to }) as YAMLMap;
        if (lines.flow) (item as YAMLMap).flow = true;
        lines.items[i] = item;
      }
      const entry = item as YAMLMap;
      if (clean) entry.set("note", clean);
      else entry.delete("note");
    }),
  );
}

/** Remove a planned or cross-codebase connection. Lines between built components are left to the code and the map file. */
export function disconnectComponents(root: string, line: LineRef): string[] {
  const map = loaded(root);
  const existing = map.lines.find((l) => sameLine(l, line));
  if (!existing) throw new Error(`no line ${describe(line)}`);
  if (!isDrawnLine(map, existing)) throw new Error("only planned connections and connections to another codebase are removed here; this line is between built components in this repo");
  return writeComponent(root, line.from, (text) =>
    editLines(text, (lines) => {
      const i = findItem(lines, line.to, line.via, line.goal);
      if (i >= 0) lines.items.splice(i, 1);
    }),
  );
}


/** The goal a removal is planned for: an open goal of the line's `from`, or a new one added to it. */
export type RemovalGoal = { id: string } | { add: { text: string; id?: string; change?: string } };

/**
 * Plan the removal of a line that works today: mark it `remove: <goal>` with an open goal of `from` (adding the
 * goal first when it's new). The line stays, and stays checked, until the goal is built: `markBuilt` deletes it once
 * the code no longer references `to`. Planned lines and lines to another codebase are removed directly instead
 * (`disconnectComponents`). Resolves to the goal's ID and the files written.
 */
export function planRemoval(root: string, line: LineRef, goal: RemovalGoal): { goal: string; files: string[] } {
  const map = loaded(root);
  const existing = map.lines.find((l) => sameLine(l, line));
  if (!existing || line.goal) throw new Error(`no line ${describe(line)} that works today`);
  if (isDrawnLine(map, existing)) throw new Error("this line isn't in the code yet (or is to another codebase): remove the connection instead of planning its removal");
  if (existing.remove) throw new Error(`${describe(line)} is already to be removed by goal ${line.from}#${existing.remove}`);
  let id: string;
  const files: string[] = [];
  if ("add" in goal) {
    const added = editGoal(root, line.from, { add: goal.add });
    id = added.id;
    files.push(...added.files);
  } else {
    if (!hasGoal(map, line.from, goal.id)) throw new Error(`${line.from} has no open goal ${goal.id}`);
    id = goal.id;
  }
  files.push(...writeComponent(root, line.from, (text) => editLines(text, (lines, doc) => setRemove(lines, doc, line, id))));
  return { goal: id, files: [...new Set(files)] };
}

/** Keep a line whose removal was planned: take its `remove:` off. Its goal stays open. */
export function keepLine(root: string, line: LineRef): string[] {
  const existing = loaded(root).lines.find((l) => sameLine(l, line));
  if (!existing?.remove) throw new Error(`${describe(line)} isn't planned to be removed`);
  return writeComponent(root, line.from, (text) => editLines(text, (lines, doc) => setRemove(lines, doc, line, undefined)));
}

function setRemove(lines: YAMLSeq, doc: Document, line: LineRef, goal: string | undefined) {
  const i = findItem(lines, line.to, line.via);
  if (i < 0) throw new Error(`no line to ${line.to} in ${line.from}`);
  let item = lines.items[i];
  if (isScalar(item)) {
    if (!goal) return;
    item = doc.createNode({ to: line.to }) as YAMLMap;
    if (lines.flow) (item as YAMLMap).flow = true;
    lines.items[i] = item;
  }
  if (goal) (item as YAMLMap).set("remove", goal);
  else (item as YAMLMap).delete("remove");
}
