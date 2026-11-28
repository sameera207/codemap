import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, posix, relative } from "node:path";
import { isMap, isScalar, isSeq, parseDocument, Pair, Scalar, stringify, YAMLSeq } from "yaml";
import { loadChart } from "./chart.js";
import { loadConfig, STATE_DIR } from "./config.js";
import { listRepoFiles, toPosix } from "./files.js";
import { isAncestor, matcher, resolveOwnership } from "./ownership.js";
import { renderChart, writeRendered } from "./render.js";
import { BOX_KINDS, type BoxKind, type RhumbLine } from "./types.js";

/** Fields of a box the editor can change. Box IDs are folder paths and are not renamed here. */
export interface BoxUpdate {
  label?: string;
  /** An empty string removes the description. */
  description?: string;
  /** Replaces the box's `covers` list. */
  covers?: string[];
  /** Multi-line brief for a planned box; an empty string removes it. */
  goal?: string;
  /** `planned` marks the box as not built yet; null removes the status (the box is built). */
  status?: "planned" | null;
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

function oneLine(name: string, v: string): string {
  const t = v.trim();
  if (/[\r\n]/.test(t)) throw new Error(`${name} must be a single line`);
  return t;
}

/** Set `key` in a frontmatter mapping, keeping its position; new keys go right after `after`. */
function setKey(doc: ReturnType<typeof parseDocument>, key: string, value: string | YAMLSeq | Scalar, after: string): void {
  const map = doc.contents;
  if (!isMap(map)) throw new Error("frontmatter must be a YAML mapping");
  const existing = map.items.find((p) => isScalar(p.key) && p.key.value === key);
  const node = typeof value === "string" ? new Scalar(value) : value;
  if (existing && node instanceof Scalar && typeof value !== "string") {
    existing.value = node;
    return;
  }
  if (existing) {
    if (typeof value === "string" && isScalar(existing.value)) existing.value.value = value;
    else existing.value = node;
    return;
  }
  const i = map.items.findIndex((p) => isScalar(p.key) && p.key.value === after);
  map.items.splice(i >= 0 ? i + 1 : map.items.length, 0, new Pair(new Scalar(key), node));
}

/**
 * Apply `update` to one box file's frontmatter text, leaving comments, key order and the notes
 * intact. A `# Heading` that matched the old label follows the rename.
 */
export function applyBoxUpdate(text: string, update: BoxUpdate): string {
  const m = FRONTMATTER.exec(text);
  if (!m) throw new Error("box file has no frontmatter");
  const doc = parseDocument(m[1]);
  if (doc.errors.length) throw new Error(doc.errors[0].message);
  let body = text.slice(m[0].length);

  if (update.label !== undefined) {
    const label = oneLine("label", update.label);
    if (!label) throw new Error("label cannot be empty");
    const old = doc.get("label");
    setKey(doc, "label", label, "id");
    if (typeof old === "string" && old !== label) {
      const heading = new RegExp(`^# ${old.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[ \\t]*$`, "m");
      body = body.replace(heading, `# ${label}`);
    }
  }
  if (update.description !== undefined) {
    const description = oneLine("description", update.description);
    if (description) setKey(doc, "description", description, "label");
    else doc.delete("description");
  }

  if (update.status !== undefined) {
    if (update.status === "planned") setKey(doc, "status", "planned", doc.has("description") ? "description" : "label");
    else doc.delete("status");
  }
  if (update.goal !== undefined) {
    const goal = cleanGoal(update.goal);
    if (goal) setKey(doc, "goal", goalScalar(goal), doc.has("status") ? "status" : doc.has("description") ? "description" : "label");
    else doc.delete("goal");
  }
  if (update.covers !== undefined) {
    const seq = new YAMLSeq();
    for (const c of normalizeCovers(update.covers)) {
      const item = new Scalar(c);
      item.type = Scalar.QUOTE_DOUBLE;
      seq.items.push(item);
    }
    if (!seq.items.length) seq.flow = true;
    setKey(doc, "covers", seq, "kind");
  }

  const yaml = doc.toString({ lineWidth: 0 }).trimEnd();
  return `---\n${yaml}\n---\n${body}`;
}

/** Update a box's label and/or description on disk, then re-render the chart's Mermaid. */
export function updateBox(root: string, id: string, update: BoxUpdate): string[] {
  const config = loadConfig(root);
  const box = loadChart(root, config.chartRoot).chart.boxes.find((b) => b.id === id);
  if (!box) throw new Error(`no box ${id}`);
  const path = join(root, box.file);
  const before = readFileSync(path, "utf8");
  const after = applyBoxUpdate(before, update);
  if (after !== before) writeFileSync(path, after);
  const { chart } = loadChart(root, config.chartRoot);
  return [...new Set([...(after !== before ? [box.file] : []), ...writeRendered(root, renderChart(root, chart))])];
}

/** Normalise a goal: trim each line's end and the whole text. */
function cleanGoal(goal: string): string {
  return goal
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .join("\n")
    .trim();
}

/** A goal as a YAML literal block (`|`), so multi-line briefs stay readable in the file. */
function goalScalar(goal: string): Scalar {
  const s = new Scalar(goal);
  s.type = goal.includes("\n") ? Scalar.BLOCK_LITERAL : Scalar.PLAIN;
  return s;
}

/** Trim, drop empties and duplicates, and strip a leading `./` from each cover. */
export function normalizeCovers(covers: string[]): string[] {
  const out: string[] = [];
  for (const raw of covers) {
    const c = oneLine("cover", raw).replace(/^(!?)\.\//, "$1");
    if (c && c !== "!" && !out.includes(c)) out.push(c);
  }
  return out;
}

export interface NewBox {
  /** Folder path under the chart root; nested IDs (`a/b`) must sit under an existing box. */
  id: string;
  label: string;
  kind?: BoxKind;
  description?: string;
  covers?: string[];
  /** Create the box as planned: agreed but not built yet. */
  status?: "planned";
  goal?: string;
}

const ID_SEGMENT = /^[a-z0-9][a-z0-9_-]*$/;

/** Problems with a proposed box ID, or undefined if it can be created. */
export function checkNewBoxId(root: string, id: string): string | undefined {
  const config = loadConfig(root);
  const segments = id.split("/");
  if (!id || !segments.every((s) => ID_SEGMENT.test(s))) {
    return "ID must be lowercase letters, digits, - and _, with / between nested boxes";
  }
  if (segments.includes("ports")) return "`ports` is reserved for port files";
  const { chart } = loadChart(root, config.chartRoot);
  if (chart.boxes.some((b) => b.id === id)) return `box ${id} already exists`;
  if (existsSync(join(root, config.chartRoot, id))) return `${config.chartRoot}/${id} already exists`;
  const parent = posix.dirname(id);
  if (parent !== "." && !chart.boxes.some((b) => b.id === parent)) return `parent box ${parent} does not exist`;
  return undefined;
}

/** Create `<chartRoot>/<id>/<name>.md`, then re-render the chart. Returns the files written. */
export function createBox(root: string, spec: NewBox): string[] {
  const problem = checkNewBoxId(root, spec.id);
  if (problem) throw new Error(problem);
  const label = oneLine("label", spec.label);
  if (!label) throw new Error("label cannot be empty");
  const kind = spec.kind ?? "component";
  if (!BOX_KINDS.includes(kind)) throw new Error(`unknown kind ${kind}`);
  const description = spec.description === undefined ? "" : oneLine("description", spec.description);
  const covers = normalizeCovers(spec.covers ?? []);

  const scalar = (v: string) => stringify(v, { lineWidth: 0 }).trimEnd();
  const lines = ["---", "portolan: 1", `id: ${spec.id}`, `label: ${scalar(label)}`];
  if (description) lines.push(`description: ${scalar(description)}`);
  if (spec.status === "planned") lines.push("status: planned");
  const goal = spec.goal === undefined ? "" : cleanGoal(spec.goal);
  if (goal) lines.push(goal.includes("\n") ? `goal: |\n${goal.split("\n").map((l) => (l ? `  ${l}` : "")).join("\n")}` : `goal: ${scalar(goal)}`);
  lines.push(`kind: ${kind}`);
  lines.push(covers.length ? "covers:" : "covers: []", ...covers.map((c) => `  - ${JSON.stringify(c)}`));
  lines.push("---", "", `# ${label}`, "");

  const config = loadConfig(root);
  const file = posix.join(config.chartRoot, spec.id, `${basename(spec.id)}.md`);
  mkdirSync(join(root, config.chartRoot, spec.id), { recursive: true });
  writeFileSync(join(root, file), lines.join("\n"));
  const { chart } = loadChart(root, config.chartRoot);
  return [...new Set([file, ...writeRendered(root, renderChart(root, chart))])];
}

/**
 * Turn a path picked in a file dialog or dropped on the editor into a cover: a folder becomes
 * `folder/**`, a file stays as is. Throws for paths outside the repo.
 */
export function toCover(root: string, path: string): string {
  const abs = isAbsolute(path) ? path : join(root, path);
  const rel = toPosix(relative(root, abs));
  if (rel.startsWith("..") || isAbsolute(rel)) throw new Error(`${path} is outside the repo`);
  if (!existsSync(abs)) throw new Error(`${path} does not exist`);
  if (statSync(abs).isDirectory()) return rel ? `${rel}/**` : "**";
  return rel;
}

export interface CoverPreview {
  /** Per cover: how many charted-candidate files it matches. */
  covers: { glob: string; count: number }[];
  /** Files the box would own. */
  files: string[];
  /** How many of those are uncharted today. */
  newlyCharted: number;
  /** Files an enclosing box owns today; they move to this box, since the deepest box wins. */
  moved: { file: string; from: string }[];
  /** Files another, unrelated box already owns: these would become overlaps. */
  conflicts: { file: string; owner: string }[];
}

/**
 * What a box with these covers would own. `boxId` is the box being edited or created; files owned
 * by that box, its ancestors or its descendants don't conflict (the deepest box wins).
 */
export function previewCovers(root: string, covers: string[], boxId?: string): CoverPreview {
  const config = loadConfig(root);
  const { chart } = loadChart(root, config.chartRoot);
  const all = listRepoFiles(root);
  const excluded = matcher(config.exclude);
  const candidates = all.filter((f) => !excluded(f));
  const { owner } = resolveOwnership(chart, all, config);
  const clean = normalizeCovers(covers);
  const negated = matcher(clean.filter((c) => c.startsWith("!")).map((c) => c.slice(1)));
  const positives = clean.filter((c) => !c.startsWith("!"));
  const test = matcher(positives);
  const matched = candidates.filter((f) => test(f) && !negated(f));
  // Files a box nested inside this one owns stay there: the deepest box wins.
  const files = boxId === undefined ? matched : matched.filter((f) => !isAncestor(boxId, owner.get(f) ?? boxId));
  const conflicts: CoverPreview["conflicts"] = [];
  const moved: CoverPreview["moved"] = [];
  let newlyCharted = 0;
  for (const f of files) {
    const o = owner.get(f);
    if (!o) newlyCharted++;
    else if (o === boxId) continue;
    else if (boxId !== undefined && isAncestor(o, boxId)) moved.push({ file: f, from: o });
    else conflicts.push({ file: f, owner: o });
  }
  return {
    covers: clean.map((glob) => {
      const t = matcher([glob.replace(/^!/, "")]);
      return { glob, count: candidates.filter(t).length };
    }),
    files,
    newlyCharted,
    moved,
    conflicts,
  };
}

/** Remove every rhumb line to `target` from one box file's frontmatter; drops `lines` if it empties. */
export function removeLinesTo(text: string, target: string): string {
  const m = FRONTMATTER.exec(text);
  if (!m) return text;
  const doc = parseDocument(m[1]);
  const lines = doc.get("lines", true);
  if (!isSeq(lines)) return text;
  const before = lines.items.length;
  lines.items = lines.items.filter((item) => {
    if (isScalar(item)) return item.value !== target;
    if (isMap(item)) return item.get("to") !== target;
    return true;
  });
  if (lines.items.length === before) return text;
  if (!lines.items.length) doc.delete("lines");
  return `---\n${doc.toString({ lineWidth: 0 }).trimEnd()}\n---\n${text.slice(m[0].length)}`;
}

export interface DeletePlan {
  id: string;
  label: string;
  /** Chart files that go away with the box folder (box file, ports, anything else in it). */
  chartFiles: string[];
  /** Source files the box owns today; they stay on disk and become uncharted. */
  ownedFiles: number;
  /** Rhumb lines in other boxes that point at this one and will be removed. */
  linesRemoved: RhumbLine[];
  /** Nested boxes; a box with any can't be deleted until they're deleted or moved. */
  nested: string[];
}

/** What deleting box `id` would do, without changing anything. */
export function planDeleteBox(root: string, id: string): DeletePlan {
  const config = loadConfig(root);
  const { chart } = loadChart(root, config.chartRoot);
  const box = chart.boxes.find((b) => b.id === id);
  if (!box) throw new Error(`no box ${id}`);
  const dir = posix.join(config.chartRoot, id);
  const chartFiles: string[] = [];
  const walk = (rel: string) => {
    for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
      const p = posix.join(rel, e.name);
      if (e.isDirectory()) walk(p);
      else chartFiles.push(p);
    }
  };
  walk(dir);
  const { filesByBox } = resolveOwnership(chart, listRepoFiles(root), config);
  return {
    id,
    label: box.label,
    chartFiles: chartFiles.sort(),
    ownedFiles: filesByBox.get(id)?.length ?? 0,
    linesRemoved: chart.lines.filter((l) => l.to === id && l.from !== id),
    nested: chart.boxes.filter((b) => isAncestor(id, b.id)).map((b) => b.id),
  };
}

/**
 * Delete box `id`: remove its chart folder, drop other boxes' rhumb lines to it and its saved
 * layout position, then re-render. Source files are never touched; the box's files become
 * uncharted. Refuses a box that still has nested boxes. Returns the chart files changed or removed.
 */
export function deleteBox(root: string, id: string): string[] {
  const plan = planDeleteBox(root, id);
  if (plan.nested.length) throw new Error(`${id} has nested boxes (${plan.nested.join(", ")}); delete or move them first`);
  const config = loadConfig(root);
  const { chart } = loadChart(root, config.chartRoot);
  const changed: string[] = [];
  for (const from of new Set(plan.linesRemoved.map((l) => l.from))) {
    const file = chart.boxes.find((b) => b.id === from)!.file;
    const before = readFileSync(join(root, file), "utf8");
    const after = removeLinesTo(before, id);
    if (after !== before) {
      writeFileSync(join(root, file), after);
      changed.push(file);
    }
  }
  rmSync(join(root, config.chartRoot, id), { recursive: true, force: true });

  editLayout(root, (layout) => {
    delete layout[id];
  });

  const reloaded = loadChart(root, config.chartRoot).chart;
  return [...new Set([...plan.chartFiles, ...changed, ...writeRendered(root, renderChart(root, reloaded))])];
}

/** Apply `edit` to `.portolan/layout.json` if it exists; writes only when something changed. */
function editLayout(root: string, edit: (layout: Record<string, unknown>) => void): void {
  const path = join(root, STATE_DIR, "layout.json");
  if (!existsSync(path)) return;
  try {
    const before = readFileSync(path, "utf8");
    const layout = JSON.parse(before);
    if (!layout || typeof layout !== "object" || Array.isArray(layout)) return;
    edit(layout);
    const after = JSON.stringify(layout, null, 2) + "\n";
    if (JSON.stringify(JSON.parse(before)) !== JSON.stringify(layout)) writeFileSync(path, after);
  } catch {
    // A broken layout file isn't ours to fix here.
  }
}

/** Box `id`, or one nested in it, mapped to where it lives after `id` becomes `to`. */
function remapId(from: string, to: string, x: string): string {
  return x === from ? to : isAncestor(from, x) ? to + x.slice(from.length) : x;
}

/**
 * Rewrite a box file's frontmatter after box `from` became `to`: its own `id` (if it's the moved
 * box or nested in it), every rhumb line pointing at the moved box or its nested boxes, and
 * kind-specific fields that name boxes.
 */
export function retargetBoxFile(text: string, from: string, to: string): string {
  const m = FRONTMATTER.exec(text);
  if (!m) return text;
  const doc = parseDocument(m[1]);
  let changed = false;
  const id = doc.get("id");
  if (typeof id === "string" && remapId(from, to, id) !== id) {
    doc.set("id", remapId(from, to, id));
    changed = true;
  }
  // Kind-specific fields that name boxes (SPEC §5.2): external `adapter`, database `owner`,
  // queue messages' `publishers` / `consumers`.
  for (const key of ["adapter", "owner"]) {
    const v = doc.get(key);
    if (typeof v === "string" && remapId(from, to, v) !== v) {
      doc.set(key, remapId(from, to, v));
      changed = true;
    }
  }
  const messages = doc.get("messages", true);
  if (isSeq(messages)) {
    for (const msg of messages.items) {
      if (!isMap(msg)) continue;
      for (const key of ["publishers", "consumers"]) {
        const list = msg.get(key, true);
        if (!isSeq(list)) continue;
        for (const item of list.items) {
          if (isScalar(item) && typeof item.value === "string" && remapId(from, to, item.value) !== item.value) {
            item.value = remapId(from, to, item.value);
            changed = true;
          }
        }
      }
    }
  }
  const lines = doc.get("lines", true);
  if (isSeq(lines)) {
    for (const item of lines.items) {
      if (isScalar(item) && typeof item.value === "string" && remapId(from, to, item.value) !== item.value) {
        item.value = remapId(from, to, item.value);
        changed = true;
      } else if (isMap(item)) {
        const t = item.get("to");
        if (typeof t === "string" && remapId(from, to, t) !== t) {
          item.set("to", remapId(from, to, t));
          changed = true;
        }
      }
    }
  }
  return changed ? `---\n${doc.toString({ lineWidth: 0 }).trimEnd()}\n---\n${text.slice(m[0].length)}` : text;
}

/** Where box `id` would end up inside `parent` (undefined = top level). */
export function movedId(id: string, parent: string | undefined): string {
  return parent ? `${parent}/${basename(id)}` : basename(id);
}

/** Why box `id` can't move inside `parent`, or undefined if it can. */
export function checkMoveBox(root: string, id: string, parent: string | undefined): string | undefined {
  const config = loadConfig(root);
  const { chart } = loadChart(root, config.chartRoot);
  if (!chart.boxes.some((b) => b.id === id)) return `no box ${id}`;
  if (parent !== undefined) {
    if (!chart.boxes.some((b) => b.id === parent)) return `no box ${parent}`;
    if (parent === id || isAncestor(id, parent)) return "a box can't move inside itself or a box nested in it";
  }
  const to = movedId(id, parent);
  if (to === id) return parent ? `already inside ${parent}` : "already at the top level";
  if (chart.boxes.some((b) => b.id === to) || existsSync(join(root, config.chartRoot, to))) {
    return `${config.chartRoot}/${to} already exists; rename one of the boxes first`;
  }
  return undefined;
}

/**
 * Move box `id` (and everything nested in it) inside `parent`, or to the top level. The box folder
 * moves to match, and every reference to the old IDs follows: `id` fields, rhumb lines in all boxes,
 * the moved ports' `box`, and saved layout positions. Returns the new ID and the files written.
 */
export function moveBox(root: string, id: string, parent: string | undefined): { id: string; changed: string[] } {
  const problem = checkMoveBox(root, id, parent);
  if (problem) throw new Error(problem);
  const to = movedId(id, parent);
  const config = loadConfig(root);
  const { chart } = loadChart(root, config.chartRoot);
  const remap = (x: string) => remapId(id, to, x);
  const changed = new Set<string>();

  // Rewrite in place first; the folder then moves with the edited files in it.
  for (const box of chart.boxes) {
    const before = readFileSync(join(root, box.file), "utf8");
    const after = retargetBoxFile(before, id, to);
    if (after !== before) {
      writeFileSync(join(root, box.file), after);
      changed.add(remap(box.id) === box.id ? box.file : box.file.replace(`${config.chartRoot}/${id}/`, `${config.chartRoot}/${to}/`));
    }
  }
  for (const port of chart.ports.filter((p) => remap(p.box) !== p.box)) {
    const text = readFileSync(join(root, port.file), "utf8");
    const doc = parseDocument(text);
    if (doc.get("box") === port.box) {
      doc.set("box", remap(port.box));
      writeFileSync(join(root, port.file), doc.toString({ lineWidth: 0 }));
    }
  }
  const src = join(root, config.chartRoot, id);
  const dest = join(root, config.chartRoot, to);
  mkdirSync(dirname(dest), { recursive: true });
  renameSync(src, dest);
  for (const box of chart.boxes.filter((b) => remap(b.id) !== b.id)) {
    changed.add(posix.join(config.chartRoot, remap(box.id), `${basename(box.id)}.md`));
  }

  editLayout(root, (layout) => {
    for (const key of Object.keys(layout)) {
      if (remap(key) !== key) {
        layout[remap(key)] = layout[key];
        delete layout[key];
      }
    }
  });

  const reloaded = loadChart(root, config.chartRoot).chart;
  for (const f of writeRendered(root, renderChart(root, reloaded))) changed.add(f);
  return { id: to, changed: [...changed] };
}
