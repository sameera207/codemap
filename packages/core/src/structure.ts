import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { edgeAt, type Analysis } from "./analyze.js";
import { isAncestor, matcher } from "./ownership.js";
import { MAX_NESTING, nestingDepth, nestingParent } from "./nesting.js";

/**
 * Structure inside one component, from the references its code already has: for describing what's there
 * (`/codemap:describe`), never for redesigning it. `componentStructure` gives the facts; `tryGrouping`
 * checks a proposed set of nested components against them, including the lines it needs so that
 * `codemap check` stays clean once it's written.
 */

export interface FileFacts {
  file: string;
  /** Lines in the file. */
  loc: number;
  /** Files of this component it references. */
  imports: string[];
  /** Files of this component that reference it (tests left out). */
  importedBy: string[];
}

export interface FileRef {
  from: string;
  to: string;
  /** Import statements from one file to the other. */
  count: number;
  /** Every one is a type-only import. */
  typeOnly: boolean;
}

export interface ComponentStructure {
  component: { id: string; label: string; description?: string; covers: string[] };
  /** Code files the component owns directly (not through a nested component), tests left out. */
  files: FileFacts[];
  /** Test files, with the files of this component each one exercises. */
  tests: { file: string; exercises: string[] }[];
  /** Owned files no adapter reads (docs, config): they stay with the component unless a covers glob takes them. */
  other: string[];
  /** Components already nested in this one. */
  nested: { id: string; label: string; fileCount: number }[];
  /** Code files by folder. */
  folders: { folder: string; files: string[] }[];
  /** References between this component's code files (tests left out). */
  references: FileRef[];
  /** Files most of the others depend on: shared types, helpers or an internal surface. */
  hubs: { file: string; importedBy: number }[];
  /** Groups of files that reference each other in a loop: they can't be split without a two-way line. */
  cycles: string[][];
  /**
   * Files by layer: layer 0 references nothing else in the component, layer n builds on layers below it.
   * Files in a loop share a layer.
   */
  layers: string[][];
  /** Files other components (or nested ones) reference: where this component is entered. */
  entryPoints: { file: string; from: { component: string; count: number }[] }[];
  /** Other components this one's files reference, and from which files. */
  uses: { component: string; files: string[]; count: number }[];
  /** Code files with no references to or from the rest of the component. */
  unconnected: string[];
}

const TEST_FILE = /(^|\/)(test|tests|__tests__|spec)\/|\.(test|spec)\.[^./]+$/;

export function isTestFile(file: string): boolean {
  return TEST_FILE.test(file);
}

function codeExtensions(analysis: Analysis): string[] {
  return analysis.adapters.flatMap((a) => a.describe?.extensions ?? []);
}

function countLines(root: string, file: string): number {
  try {
    const text = readFileSync(join(root, file), "utf8");
    return text ? text.split("\n").length - (text.endsWith("\n") ? 1 : 0) : 0;
  } catch {
    return 0;
  }
}

/** Strongly connected groups of more than one file (Tarjan). */
function cyclesOf(nodes: string[], out: Map<string, string[]>): string[][] {
  let index = 0;
  const idx = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const on = new Set<string>();
  const result: string[][] = [];
  const visit = (v: string) => {
    idx.set(v, index);
    low.set(v, index++);
    stack.push(v);
    on.add(v);
    for (const w of out.get(v) ?? []) {
      if (!idx.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (on.has(w)) low.set(v, Math.min(low.get(v)!, idx.get(w)!));
    }
    if (low.get(v) === idx.get(v)) {
      const group: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        on.delete(w);
        group.push(w);
      } while (w !== v);
      if (group.length > 1) result.push(group.sort());
    }
  };
  for (const n of nodes) if (!idx.has(n)) visit(n);
  return result.sort((a, b) => b.length - a.length || a[0].localeCompare(b[0]));
}

/** Layers over the loop-free graph (a loop's members are one node): layer 0 references nothing, n builds on those below. */
function layersOf(nodes: string[], outgoing: Map<string, string[]>, cycles: string[][]): string[][] {
  const rep = new Map<string, string>();
  for (const c of cycles) for (const f of c) rep.set(f, c[0]);
  const node = (f: string) => rep.get(f) ?? f;
  const members = new Map<string, string[]>();
  for (const f of nodes) members.set(node(f), [...(members.get(node(f)) ?? []), f]);
  const depth = new Map<string, number>();
  const layerOf = (f: string): number => {
    const n = node(f);
    if (depth.has(n)) return depth.get(n)!;
    depth.set(n, 0);
    const below = (members.get(n) ?? [f]).flatMap((m) => outgoing.get(m) ?? []).filter((t) => node(t) !== n);
    const d = below.length ? 1 + Math.max(...below.map(layerOf)) : 0;
    depth.set(n, d);
    return d;
  };
  const layers: string[][] = [];
  for (const f of nodes) (layers[layerOf(f)] ??= []).push(f);
  return layers.filter(Boolean);
}

/** The facts about how a component's own code is organised today. */
export function componentStructure(analysis: Analysis, id: string): ComponentStructure {
  const component = analysis.map.components.find((b) => b.id === id);
  if (!component) throw new Error(`no component ${id}`);
  const owned = analysis.filesByComponent[id] ?? [];
  const exts = codeExtensions(analysis);
  const isCode = (f: string) => (exts.length ? exts.some((e) => f.endsWith(e)) : true);
  const code = owned.filter((f) => isCode(f) && !isTestFile(f));
  const testFiles = owned.filter((f) => isCode(f) && isTestFile(f));
  const own = new Set(code);
  const tests = new Set(testFiles);

  const owner = new Map<string, string>();
  for (const [c, files] of Object.entries(analysis.filesByComponent)) for (const f of files) owner.set(f, c);

  const pairs = new Map<string, FileRef>();
  const exercised = new Map<string, Set<string>>(testFiles.map((t) => [t, new Set()]));
  const entry = new Map<string, Map<string, number>>();
  const uses = new Map<string, { files: Set<string>; count: number }>();
  for (const e of analysis.edges) {
    if (!e.to || e.to === e.from) continue;
    if (own.has(e.from) && own.has(e.to)) {
      const key = `${e.from}\0${e.to}`;
      const p = pairs.get(key) ?? { from: e.from, to: e.to, count: 0, typeOnly: true };
      p.count++;
      if (e.kind !== "type-import") p.typeOnly = false;
      pairs.set(key, p);
    } else if (tests.has(e.from) && own.has(e.to)) {
      exercised.get(e.from)!.add(e.to);
    } else if (own.has(e.to) && !own.has(e.from) && !tests.has(e.from)) {
      const from = owner.get(e.from);
      if (!from || from === id) continue;
      const m = entry.get(e.to) ?? new Map<string, number>();
      m.set(from, (m.get(from) ?? 0) + 1);
      entry.set(e.to, m);
    } else if (own.has(e.from) && !own.has(e.to)) {
      const to = owner.get(e.to);
      if (!to || to === id) continue;
      const u = uses.get(to) ?? { files: new Set<string>(), count: 0 };
      u.files.add(e.from);
      u.count++;
      uses.set(to, u);
    }
  }

  const references = [...pairs.values()].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  const outgoing = new Map<string, string[]>(code.map((f) => [f, []]));
  const incoming = new Map<string, string[]>(code.map((f) => [f, []]));
  for (const r of references) {
    outgoing.get(r.from)!.push(r.to);
    incoming.get(r.to)!.push(r.from);
  }

  // A hub is used by at least 3 files and by at least 40% of the files that take part in any reference.
  const connected = code.filter((f) => outgoing.get(f)!.length || incoming.get(f)!.length);
  const hubMin = Math.max(3, Math.ceil(connected.length * 0.4));
  const hubs = code
    .map((f) => ({ file: f, importedBy: incoming.get(f)!.length }))
    .filter((h) => h.importedBy >= hubMin)
    .sort((a, b) => b.importedBy - a.importedBy || a.file.localeCompare(b.file));

  const cycles = cyclesOf(code, outgoing);
  const layers = layersOf(connected, outgoing, cycles);

  const byFolder = new Map<string, string[]>();
  for (const f of code) {
    const dir = posix.dirname(f);
    byFolder.set(dir, [...(byFolder.get(dir) ?? []), f]);
  }

  return {
    component: { id, label: component.label, ...(component.description ? { description: component.description } : {}), covers: component.covers },
    files: code.map((f) => ({ file: f, loc: countLines(analysis.root, f), imports: outgoing.get(f)!, importedBy: incoming.get(f)! })),
    tests: testFiles.map((t) => ({ file: t, exercises: [...exercised.get(t)!].sort() })),
    other: owned.filter((f) => !isCode(f)),
    nested: analysis.map.components
      .filter((b) => b.parent === id)
      .map((b) => ({ id: b.id, label: b.label, fileCount: Object.entries(analysis.filesByComponent).filter(([c]) => c === b.id || isAncestor(b.id, c)).reduce((n, [, fs]) => n + fs.length, 0) })),
    folders: [...byFolder.entries()].map(([folder, files]) => ({ folder, files })).sort((a, b) => a.folder.localeCompare(b.folder)),
    references,
    hubs,
    cycles,
    layers,
    entryPoints: [...entry.entries()]
      .map(([file, m]) => ({ file, from: [...m.entries()].map(([component, count]) => ({ component, count })).sort((a, b) => a.component.localeCompare(b.component)) }))
      .sort((a, b) => a.file.localeCompare(b.file)),
    uses: [...uses.entries()]
      .map(([component, u]) => ({ component, files: [...u.files].sort(), count: u.count }))
      .sort((a, b) => a.component.localeCompare(b.component)),
    unconnected: code.filter((f) => !connected.includes(f)),
  };
}

/** Shorten paths by the folder every file of the component shares. */
function shortener(files: string[]): (f: string) => string {
  const prefix = commonFolder(files);
  return (f) => (prefix && f.startsWith(prefix) ? f.slice(prefix.length) : f);
}

/** The folder every one of the files sits in (with a trailing `/`), or "". */
export function commonFolder(files: string[]): string {
  if (!files.length) return "";
  let prefix = posix.dirname(files[0]) + "/";
  if (prefix === "./") return "";
  for (const f of files) while (prefix && !f.startsWith(prefix)) prefix = prefix.slice(0, prefix.slice(0, -1).lastIndexOf("/") + 1);
  return prefix;
}

/** One folder `depth` levels below the component's common folder, or a file that sits above that depth. */
export interface FolderNode {
  /** The folder (ending in `/`) or the file. */
  path: string;
  /** Code files in it (tests left out). */
  files: number;
  tests: number;
  /** Non-code files (docs, config). */
  other: number;
  /** Lines of its code files. */
  loc: number;
  /** Other folders (or files) of this view its code references, with the reference count. */
  uses: { to: string; count: number }[];
  /** Other folders (or files) of this view that reference it. */
  usedBy: { from: string; count: number }[];
  /** Hub files inside it. */
  hubs: string[];
  /** Other components that reference files inside it. */
  entry: { component: string; count: number }[];
}

export interface FolderView {
  /** The folder every code file of the component shares. */
  base: string;
  depth: number;
  nodes: FolderNode[];
  /** Folders that reference each other in a loop: they can't sit in different groups without a two-way line. */
  cycles: string[][];
  /** Folder layers: 0 references no other folder here, n builds on those below. */
  layers: string[][];
  /** File-level reference loops whose files sit in more than one folder of this view. */
  crossCycles: string[][];
}

/** Code files at which a component is too big to list one by one: the brief rolls them up into folders. */
export const FOLDER_VIEW_OVER = 60;

/** The component's files rolled up into the folders `depth` levels below the folder they all share. */
export function folderView(s: ComponentStructure, depth: number): FolderView {
  // Start where the code is: tests and other files outside that folder sit in their own folders.
  const base = commonFolder(s.files.length ? s.files.map((f) => f.file) : [...s.tests.map((t) => t.file), ...s.other]);
  const nodeOf = (f: string) => {
    if (!f.startsWith(base)) return posix.dirname(f) === "." ? f : posix.dirname(f) + "/";
    const parts = f.slice(base.length).split("/");
    return parts.length > depth ? base + parts.slice(0, depth).join("/") + "/" : f;
  };
  const nodes = new Map<string, FolderNode>();
  const at = (f: string) => {
    const path = nodeOf(f);
    if (!nodes.has(path)) nodes.set(path, { path, files: 0, tests: 0, other: 0, loc: 0, uses: [], usedBy: [], hubs: [], entry: [] });
    return nodes.get(path)!;
  };
  for (const f of s.files) {
    const n = at(f.file);
    n.files++;
    n.loc += f.loc;
  }
  for (const t of s.tests) at(t.file).tests++;
  for (const o of s.other) at(o).other++;
  for (const h of s.hubs) at(h.file).hubs.push(h.file);
  for (const e of s.entryPoints) {
    const n = at(e.file);
    for (const x of e.from) {
      const have = n.entry.find((y) => y.component === x.component);
      if (have) have.count += x.count;
      else n.entry.push({ ...x });
    }
  }
  const pairs = new Map<string, number>();
  for (const r of s.references) {
    const from = nodeOf(r.from);
    const to = nodeOf(r.to);
    if (from !== to) pairs.set(`${from}\0${to}`, (pairs.get(`${from}\0${to}`) ?? 0) + r.count);
  }
  const outgoing = new Map<string, string[]>();
  for (const [key, count] of pairs) {
    const [from, to] = key.split("\0");
    nodes.get(from)!.uses.push({ to, count });
    nodes.get(to)!.usedBy.push({ from, count });
    outgoing.set(from, [...(outgoing.get(from) ?? []), to]);
  }
  const list = [...nodes.values()].sort((a, b) => a.path.localeCompare(b.path));
  for (const n of list) {
    n.uses.sort((a, b) => b.count - a.count || a.to.localeCompare(b.to));
    n.usedBy.sort((a, b) => b.count - a.count || a.from.localeCompare(b.from));
    n.entry.sort((a, b) => a.component.localeCompare(b.component));
  }
  const code = list.filter((n) => n.files).map((n) => n.path);
  const cycles = cyclesOf(code, outgoing);
  const connected = code.filter((p) => outgoing.has(p) || nodes.get(p)!.usedBy.length);
  return {
    base,
    depth,
    nodes: list,
    cycles,
    layers: layersOf(connected, outgoing, cycles),
    crossCycles: s.cycles.filter((c) => new Set(c.map(nodeOf)).size > 1),
  };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * The structure as markdown, for Claude to describe a component from. File by file, or (`depth`, and by default
 * past FOLDER_VIEW_OVER code files) rolled up into the folders that many levels below the shared folder.
 */
export function structureBrief(s: ComponentStructure, opts: { depth?: number | "files" } = {}): string {
  const depth = opts.depth ?? (s.files.length > FOLDER_VIEW_OVER ? 1 : "files");
  if (depth !== "files") return folderBrief(s, folderView(s, Math.max(1, depth)), opts.depth === undefined);
  const all = [...s.files.map((f) => f.file), ...s.tests.map((t) => t.file), ...s.other];
  const short = shortener(all);
  const common = all.length && short(all[0]) !== all[0] ? all[0].slice(0, all[0].length - short(all[0]).length) : "";
  const out = [`# Inside ${s.component.label} (\`${s.component.id}\`)`, ""];
  out.push(
    `What the code references today, for describing how it's organised. ${s.files.length} code file${s.files.length === 1 ? "" : "s"}, ${s.tests.length} test${s.tests.length === 1 ? "" : "s"}, ${s.other.length} other.${common ? ` Paths below are relative to \`${common}\`.` : ""}`,
  );
  if (s.nested.length) {
    out.push("", "Already nested (their files aren't counted here):", ...s.nested.map((n) => `- **${n.label}** \`${n.id}\` (${n.fileCount} files)`));
  }

  out.push("", "## Files", "", "Each code file: lines, what it references in this component (→) and what references it (←).", "");
  for (const f of s.files) {
    out.push(`- \`${short(f.file)}\` (${f.loc} lines)${f.imports.length ? ` → ${f.imports.map(short).join(", ")}` : ""}${f.importedBy.length ? ` ← ${f.importedBy.map(short).join(", ")}` : ""}`);
  }
  const typeOnly = s.references.filter((r) => r.typeOnly);
  if (typeOnly.length) out.push("", `Type-only references: ${typeOnly.map((r) => `${short(r.from)} → ${short(r.to)}`).join(", ")}.`);

  if (s.folders.length > 1) {
    out.push("", "## Folders", "", ...s.folders.map((f) => `- \`${short(f.folder + "/x").slice(0, -1) || "./"}\`: ${f.files.length} file${f.files.length === 1 ? "" : "s"}`));
  }

  out.push("", "## Shape", "");
  out.push(s.hubs.length ? `- Hubs (used by most other files): ${s.hubs.map((h) => `\`${short(h.file)}\` (${h.importedBy})`).join(", ")}. Whatever group a hub sits in, most others will need a line to it.` : "- No hubs: no file is used by most of the others.");
  out.push(
    s.cycles.length
      ? `- Reference loops (files that can't sit in different groups without a two-way line): ${s.cycles.map((c) => c.map((f) => `\`${short(f)}\``).join(", ")).join("; ")}.`
      : "- No reference loops.",
  );
  if (s.layers.length > 1) {
    out.push(`- Layers (0 references nothing else here; each builds on the ones below):`);
    s.layers.forEach((l, i) => out.push(`  ${i}. ${l.map((f) => `\`${short(f)}\``).join(", ")}`));
  }
  if (s.unconnected.length) out.push(`- Not connected to the rest: ${s.unconnected.map((f) => `\`${short(f)}\``).join(", ")}.`);

  out.push("", "## Edges of the component", "");
  out.push(
    s.entryPoints.length
      ? `- Entered through: ${s.entryPoints.map((e) => `\`${short(e.file)}\` (from ${e.from.map((f) => `${f.component} ×${f.count}`).join(", ")})`).join("; ")}.`
      : "- No other component references its files.",
  );
  out.push(
    s.uses.length
      ? `- Uses: ${s.uses.map((u) => `${u.component} ×${u.count} (from ${u.files.map((f) => `\`${short(f)}\``).join(", ")})`).join("; ")}.`
      : "- Uses no other component.",
  );

  if (s.tests.length) {
    out.push("", "## Tests", "", ...s.tests.map((t) => `- \`${short(t.file)}\`${t.exercises.length ? ` exercises ${t.exercises.map(short).join(", ")}` : " (references nothing here directly)"}`));
  }
  if (s.other.length) out.push("", "## Other files", "", s.other.map((f) => `\`${short(f)}\``).join(", "));
  return out.join("\n") + "\n";
}

/** The structure rolled up into folders: for components too big to read file by file. */
function folderBrief(s: ComponentStructure, v: FolderView, auto: boolean): string {
  const short = (p: string) => (v.base && p.startsWith(v.base) ? p.slice(v.base.length) : p) || "./";
  const name = (p: string) => `\`${short(p)}\``;
  const out = [`# Inside ${s.component.label} (\`${s.component.id}\`)`, ""];
  out.push(
    `What the code references today, for describing how it's organised. ${plural(s.files.length, "code file")}, ${plural(s.tests.length, "test")}, ${s.other.length} other, ` +
      `rolled up into the folders ${v.depth === 1 ? "one level" : `${v.depth} levels`} below ${v.base ? `\`${v.base}\`` : "the repo root"}${v.base ? " (paths below are relative to it)" : ""}.` +
      ` ${auto ? "There are too many files to list one by one. " : ""}\`--depth <n>\` goes deeper; \`--depth files\` lists every file.`,
  );
  if (s.nested.length) {
    out.push("", "Already nested (their files aren't counted here):", ...s.nested.map((n) => `- **${n.label}** \`${n.id}\` (${n.fileCount} files)`));
  }

  out.push("", "## Folders", "", "Each folder (or a file that sits above this depth): code files and lines, what it references among these (→, with reference counts) and what references it (←).", "");
  for (const n of v.nodes) {
    const size = !n.path.endsWith("/")
      ? n.files ? `${n.loc} lines` : n.tests ? "test" : "not code"
      : [n.files ? `${plural(n.files, "file")}, ${n.loc} lines` : "", n.tests ? plural(n.tests, "test") : "", n.other ? `${n.other} other` : ""].filter(Boolean).join(", ");
    const parts = [`- ${name(n.path)}${size ? ` (${size})` : ""}`];
    if (n.uses.length) parts.push(`→ ${n.uses.map((u) => `${short(u.to)} ×${u.count}`).join(", ")}`);
    if (n.usedBy.length) parts.push(`← ${n.usedBy.map((u) => `${short(u.from)} ×${u.count}`).join(", ")}`);
    if (n.entry.length) parts.push(`· entered from ${n.entry.map((e) => `${e.component} ×${e.count}`).join(", ")}`);
    if (n.hubs.length) parts.push(`· hub${n.hubs.length === 1 ? "" : "s"}: ${n.hubs.map((h) => `\`${short(h)}\``).join(", ")}`);
    out.push(parts.join(" "));
  }

  out.push("", "## Shape", "");
  out.push(
    v.cycles.length
      ? `- Loops (folders or files above this depth that reference each other, so they can't sit in different groups without a two-way line): ${v.cycles.map((c) => c.map(name).join(", ")).join("; ")}.`
      : "- No loops between folders: they reference each other one way.",
  );
  if (v.crossCycles.length) {
    const shown = v.crossCycles.slice(0, 10);
    out.push(
      `- File loops across folders (${v.crossCycles.length}): ${shown.map((c) => c.map(name).join(", ")).join("; ")}${v.crossCycles.length > shown.length ? "; …" : ""}. Splitting these folders apart needs a two-way line.`,
    );
  }
  if (v.layers.length > 1) {
    out.push(`- Folder layers (0 references no other folder here; each builds on the ones below):`);
    v.layers.forEach((l, i) => out.push(`  ${i}. ${l.map(name).join(", ")}`));
  }
  out.push(
    s.hubs.length ? `- Hub files (used by most other files): ${s.hubs.map((h) => `${name(h.file)} (${h.importedBy})`).join(", ")}.` : "- No hub files: no file is used by most of the others.",
  );

  out.push("", "## Edges of the component", "");
  out.push(s.uses.length ? `- Uses: ${s.uses.map((u) => `${u.component} ×${u.count} (from ${plural(u.files.length, "file")})`).join("; ")}.` : "- Uses no other component.");
  if (!s.entryPoints.length) out.push("- No other component references its files.");
  return out.join("\n") + "\n";
}

// ---------------------------------------------------------------- trying a grouping

/**
 * Covers for a set of files picked one by one (in the editor): a folder becomes `folder/**` when every file under
 * it is in the set (so the glob takes nothing else, now), the rest stay as file paths.
 */
export function coversForFiles(analysis: Pick<Analysis, "filesByComponent" | "unmapped">, files: string[]): string[] {
  const set = new Set(files);
  const all = [...Object.values(analysis.filesByComponent).flat(), ...analysis.unmapped];
  const whole = new Map<string, boolean>();
  const isWhole = (dir: string) => {
    if (!whole.has(dir)) {
      const under = all.filter((f) => f.startsWith(dir + "/"));
      whole.set(dir, under.length > 1 && under.every((f) => set.has(f)));
    }
    return whole.get(dir)!;
  };
  const out = new Set<string>();
  for (const f of [...set].sort()) {
    const parts = f.split("/").slice(0, -1);
    // The outermost folder that is wholly in the set.
    let cover = f;
    for (let i = 1; i <= parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      if (isWhole(dir)) {
        cover = `${dir}/**`;
        break;
      }
    }
    out.add(cover);
  }
  return [...out];
}

export interface GroupSpec {
  /** The nested component's ID: `<parent>/<name>`, or just `<name>`. */
  id: string;
  label: string;
  description?: string;
  covers: string[];
}

export interface GroupingResult {
  parent: string;
  groups: { id: string; label: string; description?: string; covers: string[]; files: string[]; loc: number; tests: string[] }[];
  /** Code and test files no group takes: they stay in the parent, which may use any group (and be used by any). */
  left: string[];
  /** Files two groups both take: an overlap error once written. */
  overlaps: { file: string; groups: string[] }[];
  /** Covers globs that take no file of the component: a stale-cover warning once written. */
  emptyCovers: { group: string; glob: string }[];
  /** Files outside the component a group's covers would take: they'd move into it, or overlap with their owner. */
  outside: { group: string; file: string; owner?: string }[];
  /** Lines between groups the code needs: without them `codemap check` reports boundary errors. */
  lines: { from: string; to: string; count: number; examples: string[] }[];
  /** Pairs of groups that reference each other both ways. */
  twoWay: [string, string][];
  /** Problems with the IDs. */
  problems: string[];
}

/** Check a proposed set of nested components against the references the code has today. */
export function tryGrouping(analysis: Analysis, parentId: string, specs: GroupSpec[]): GroupingResult {
  const parent = analysis.map.components.find((b) => b.id === parentId);
  if (!parent) throw new Error(`no component ${parentId}`);
  if (nestingDepth(analysis.map.components, parentId) >= MAX_NESTING) {
    throw new Error(`${parentId} is nested in ${nestingParent(analysis.map.components, parentId)!.id}, and nesting stops one level below a component (D26): its structure is code, not more components`);
  }
  const problems: string[] = [];
  const groups = specs.map((g) => {
    const id = g.id.startsWith(parentId + "/") ? g.id : `${parentId}/${g.id}`;
    const name = id.slice(parentId.length + 1);
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(name)) problems.push(`\`${g.id}\`: a nested ID is one segment of lowercase letters, digits, - and _`);
    if (analysis.map.components.some((b) => b.id === id)) problems.push(`\`${id}\` already exists`);
    if (!g.label?.trim()) problems.push(`\`${id}\` has no label`);
    if (!g.covers?.length) problems.push(`\`${id}\` has no covers`);
    const covers = g.covers ?? [];
    return { ...g, id, covers, test: matcher(covers.filter((c) => !c.startsWith("!"))), negated: matcher(covers.filter((c) => c.startsWith("!")).map((c) => c.slice(1))) };
  });
  const seen = new Set<string>();
  for (const g of groups) {
    if (seen.has(g.id)) problems.push(`\`${g.id}\` is proposed twice`);
    seen.add(g.id);
  }
  const takes = (g: (typeof groups)[number], f: string) => g.test(f) && !g.negated(f);

  const own = analysis.filesByComponent[parentId] ?? [];
  const groupOf = new Map<string, string>();
  const overlaps: GroupingResult["overlaps"] = [];
  const left: string[] = [];
  for (const f of own) {
    const hit = groups.filter((g) => takes(g, f)).map((g) => g.id);
    if (hit.length === 1) groupOf.set(f, hit[0]);
    else if (hit.length > 1) overlaps.push({ file: f, groups: hit });
    else left.push(f);
  }
  const outside: GroupingResult["outside"] = [];
  const owned = new Set(own);
  for (const [c, files] of Object.entries(analysis.filesByComponent)) {
    if (c === parentId) continue;
    for (const f of files) for (const g of groups) if (!owned.has(f) && takes(g, f) && !isAncestor(g.id, c)) outside.push({ group: g.id, file: f, owner: c });
  }
  for (const f of analysis.unmapped) for (const g of groups) if (takes(g, f)) outside.push({ group: g.id, file: f });
  // A glob that takes nothing at all (here or elsewhere) is stale; one that takes only outside files is reported above.
  const everywhere = [...Object.values(analysis.filesByComponent).flat(), ...analysis.unmapped];
  const emptyCovers: GroupingResult["emptyCovers"] = [];
  for (const g of groups) {
    for (const glob of g.covers.filter((c) => !c.startsWith("!"))) {
      const m = matcher([glob]);
      if (!everywhere.some((f) => m(f))) emptyCovers.push({ group: g.id, glob });
    }
  }

  const pairs = new Map<string, { from: string; to: string; count: number; examples: string[] }>();
  for (const e of analysis.edges) {
    if (!e.to) continue;
    const from = groupOf.get(e.from);
    const to = groupOf.get(e.to);
    if (!from || !to || from === to) continue;
    const key = `${from}\0${to}`;
    const p = pairs.get(key) ?? { from, to, count: 0, examples: [] };
    p.count++;
    if (p.examples.length < 3) p.examples.push(`${edgeAt(e)} → ${e.to}`);
    pairs.set(key, p);
  }
  const lines = [...pairs.values()].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  const twoWay: [string, string][] = lines.filter((l) => l.from < l.to && pairs.has(`${l.to}\0${l.from}`)).map((l) => [l.from, l.to]);

  return {
    parent: parentId,
    groups: groups.map((g) => {
      const files = own.filter((f) => groupOf.get(f) === g.id);
      return {
        id: g.id,
        label: g.label,
        ...(g.description ? { description: g.description } : {}),
        covers: g.covers,
        files: files.filter((f) => !isTestFile(f)),
        loc: files.filter((f) => !isTestFile(f)).reduce((n, f) => n + countLines(analysis.root, f), 0),
        tests: files.filter(isTestFile),
      };
    }),
    left,
    overlaps,
    emptyCovers,
    outside,
    lines,
    twoWay,
    problems,
  };
}

/** Whether writing the grouping keeps the map valid and `codemap check` clean (given its lines). */
export function groupingClean(r: GroupingResult): boolean {
  return !r.problems.length && !r.overlaps.length && !r.emptyCovers.length && !r.outside.length;
}

/** Files listed one by one, or past LIST_FILES_UP_TO counted by folder. */
const LIST_FILES_UP_TO = 30;
function listOrFolders(files: string[], short: (f: string) => string, quote = ""): string {
  if (files.length <= LIST_FILES_UP_TO) return files.map((f) => `${quote}${short(f)}${quote}`).join(", ");
  const byDir = new Map<string, number>();
  for (const f of files) {
    const dir = short(posix.dirname(f) + "/") || "./";
    byDir.set(dir, (byDir.get(dir) ?? 0) + 1);
  }
  const dirs = [...byDir.entries()].sort(([a], [b]) => a.localeCompare(b));
  const shown = dirs.slice(0, LIST_FILES_UP_TO);
  return `${files.length} files, in ${shown.map(([d, n]) => `${quote}${d}${quote} (${n})`).join(", ")}${dirs.length > shown.length ? `, and ${dirs.length - shown.length} more folders` : ""}`;
}

export function groupingBrief(r: GroupingResult): string {
  const short = shortener([...r.groups.flatMap((g) => [...g.files, ...g.tests]), ...r.left]);
  const out = [`# Trying ${r.groups.length} nested component${r.groups.length === 1 ? "" : "s"} in \`${r.parent}\``, ""];
  out.push(groupingClean(r) ? "Writes cleanly: with the lines below, `codemap check` stays clean." : "**Not clean yet**: fix the problems below before proposing it.");
  if (r.problems.length) out.push("", "## Problems", "", ...r.problems.map((p) => `- ${p}`));
  if (r.overlaps.length) out.push("", "## Taken by more than one", "", ...r.overlaps.map((o) => `- \`${short(o.file)}\`: ${o.groups.join(", ")}`));
  if (r.emptyCovers.length) out.push("", "## Covers that take nothing", "", ...r.emptyCovers.map((e) => `- ${e.group}: \`${e.glob}\``));
  if (r.outside.length) {
    out.push("", "## Files outside the component", "", "Covers must only take files the component owns today:", ...r.outside.map((o) => `- ${o.group}: \`${o.file}\`${o.owner ? ` (owned by ${o.owner})` : " (unmapped)"}`));
  }
  out.push("", "## Groups", "");
  for (const g of r.groups) {
    out.push(`- **${g.label}** \`${g.id}\`: ${g.files.length} file${g.files.length === 1 ? "" : "s"}, ${g.loc} lines${g.tests.length ? `, ${g.tests.length} test${g.tests.length === 1 ? "" : "s"}` : ""}${g.description ? ` — ${g.description}` : ""}`);
    out.push(`  covers: ${g.covers.map((c) => `\`${c}\``).join(", ")}`);
    if (g.files.length) out.push(`  files: ${listOrFolders(g.files, short)}`);
  }
  out.push("", `Stay in \`${r.parent}\`: ${r.left.length ? listOrFolders(r.left, short, "`") : "nothing"}.`);
  out.push("", "## Lines the code needs", "");
  if (!r.lines.length) out.push("None: no group references another.");
  for (const l of r.lines) out.push(`- ${l.from} → ${l.to} (${l.count} reference${l.count === 1 ? "" : "s"}, e.g. ${l.examples.map((e) => `\`${e}\``).join(", ")})`);
  if (r.twoWay.length) out.push("", `Two-way: ${r.twoWay.map(([a, b]) => `${a} ↔ ${b}`).join(", ")}. Say so plainly: these groups depend on each other.`);
  return out.join("\n") + "\n";
}
