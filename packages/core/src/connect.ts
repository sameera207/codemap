// Planned connections: rhumb lines drawn by hand while planning, each with a note on what it means.
// A line can be drawn only when at least one end is a planned box. Lines between built boxes
// come from the code (soundings show what it actually references), so they aren't drawn here.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMap, isScalar, isSeq, parseDocument, YAMLMap, YAMLSeq, type Document } from "yaml";
import { loadChart } from "./chart.js";
import { loadConfig } from "./config.js";
import { isAncestor } from "./ownership.js";
import { renderChart, writeRendered } from "./render.js";
import type { Chart } from "./types.js";

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/** Which line: the box it starts in, the box it goes to and the port it goes through, if any. */
export interface LineRef {
  from: string;
  to: string;
  via?: string;
}

/** A line is planned while either end is a planned box. */
export function isPlannedLine(chart: Pick<Chart, "boxes">, line: LineRef): boolean {
  return chart.boxes.some((b) => (b.id === line.from || b.id === line.to) && b.status === "planned");
}

const sameLine = (a: LineRef, b: LineRef) => a.from === b.from && a.to === b.to && (a.via || undefined) === (b.via || undefined);

function cleanNote(note: string): string {
  const t = note.trim();
  if (/[\r\n]/.test(t)) throw new Error("the note must be a single line");
  return t;
}

/** Why `from` can't be connected to `to` (via `via`), or undefined if it can. */
export function connectProblem(chart: Chart, line: LineRef): string | undefined {
  const from = chart.boxes.find((b) => b.id === line.from);
  const to = chart.boxes.find((b) => b.id === line.to);
  if (!from) return `no box ${line.from}`;
  if (!to) return `no box ${line.to}`;
  if (from.id === to.id) return "a box can't connect to itself";
  if (isAncestor(from.id, to.id) || isAncestor(to.id, from.id)) return "a box and a box nested in it are already related; they don't need a line";
  if (from.status !== "planned" && to.status !== "planned") {
    return "both boxes are built, so their connections come from the code: soundings show what it references. Connect a planned box instead";
  }
  if (line.via) {
    const known = to.ports.some((p) => p.name === line.via) || from.ports.some((p) => p.name === line.via && p.direction === "outbound");
    if (!known) return `${line.via} is neither a port of ${to.id} nor an outbound port of ${from.id}`;
  }
  if (chart.lines.some((l) => sameLine(l, line))) return `${from.label} already connects to ${to.label}${line.via ? ` via ${line.via}` : ""}`;
  return undefined;
}

/** Edit one box file's frontmatter `lines` list and write it back with the notes intact. */
function editLines(text: string, edit: (lines: YAMLSeq, doc: Document) => void): string {
  const m = FRONTMATTER.exec(text);
  if (!m) throw new Error("box file has no frontmatter");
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

/** The index of the item for `to` (and `via`) in a `lines` list: `- billing` or `- { to: billing, via: X }`. */
function findItem(lines: YAMLSeq, to: string, via: string | undefined): number {
  return lines.items.findIndex((item) => {
    if (isScalar(item)) return item.value === to && !via;
    if (isMap(item)) return item.get("to") === to && ((item.get("via") as string | undefined) || undefined) === (via || undefined);
    return false;
  });
}

function writeBox(root: string, from: string, edit: (text: string) => string): string[] {
  const config = loadConfig(root);
  const box = loadChart(root, config.chartRoot).chart.boxes.find((b) => b.id === from);
  if (!box) throw new Error(`no box ${from}`);
  const path = join(root, box.file);
  const before = readFileSync(path, "utf8");
  const after = edit(before);
  if (after !== before) writeFileSync(path, after);
  const { chart } = loadChart(root, config.chartRoot);
  return [...new Set([...(after !== before ? [box.file] : []), ...writeRendered(root, renderChart(root, chart))])];
}

function loaded(root: string): Chart {
  return loadChart(root, loadConfig(root).chartRoot).chart;
}

/** Why the line can't be added (see `connectProblem`), or undefined. */
export function checkConnect(root: string, line: LineRef): string | undefined {
  return connectProblem(loaded(root), line);
}

/**
 * Add a planned connection: `{ to, via?, note }` in `from`'s `lines`. The note says what the
 * connection means; `/portolan:build` and the briefs pass it on to whoever builds the boxes.
 * Returns the repo-relative files written.
 */
export function connectBoxes(root: string, line: LineRef & { note: string }): string[] {
  const problem = checkConnect(root, line);
  if (problem) throw new Error(problem);
  const note = cleanNote(line.note);
  if (!note) throw new Error("say what the connection means");
  return writeBox(root, line.from, (text) =>
    editLines(text, (lines, doc) => {
      const node = doc.createNode(line.via ? { to: line.to, via: line.via, note } : { to: line.to, note }) as YAMLMap;
      node.flow = !!lines.flow;
      lines.items.push(node);
    }),
  );
}

/** Change (or, with an empty string, remove) the note on any declared line. */
export function setLineNote(root: string, line: LineRef, note: string): string[] {
  const clean = cleanNote(note);
  if (!loaded(root).lines.some((l) => sameLine(l, line))) throw new Error(`no line ${line.from} → ${line.to}${line.via ? ` via ${line.via}` : ""}`);
  return writeBox(root, line.from, (text) =>
    editLines(text, (lines, doc) => {
      const i = findItem(lines, line.to, line.via);
      if (i < 0) throw new Error(`no line to ${line.to} in ${line.from}`);
      let item = lines.items[i];
      if (isScalar(item)) {
        if (!clean) return;
        // `- billing` becomes `- { to: billing, note: … }`, or a block map in a block list.
        item = doc.createNode({ to: line.to }) as YAMLMap;
        if (lines.flow) (item as YAMLMap).flow = true;
        lines.items[i] = item;
      }
      const map = item as YAMLMap;
      if (clean) map.set("note", clean);
      else map.delete("note");
    }),
  );
}

/** Remove a planned connection. Lines between built boxes are left to the code and the chart file. */
export function disconnectBoxes(root: string, line: LineRef): string[] {
  const chart = loaded(root);
  if (!chart.lines.some((l) => sameLine(l, line))) throw new Error(`no line ${line.from} → ${line.to}${line.via ? ` via ${line.via}` : ""}`);
  if (!isPlannedLine(chart, line)) throw new Error("only planned connections are removed here; this line is between built boxes");
  return writeBox(root, line.from, (text) =>
    editLines(text, (lines) => {
      const i = findItem(lines, line.to, line.via);
      if (i >= 0) lines.items.splice(i, 1);
    }),
  );
}

