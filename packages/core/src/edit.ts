import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, posix, relative } from "node:path";
import { isMap, isScalar, isSeq, parseDocument, Pair, Scalar, stringify, YAMLMap, YAMLSeq } from "yaml";
import { CHANGES_DIR, GOAL_ID, loadMap } from "./map.js";
import { changeGoals } from "./change.js";
import { loadConfig, STATE_DIR } from "./config.js";
import { listRepoFiles, toPosix } from "./files.js";
import { isAncestor, matcher, resolveOwnership } from "./ownership.js";
import { tooDeep } from "./nesting.js";
import { renderMap, writeRendered } from "./render.js";
import { remapLayout } from "./layout.js";
import { CHANGE_NOTE_KINDS, COMPONENT_KINDS, type ChangeNoteKind, type ComponentKind, type Line } from "./types.js";

/** Fields of a component the editor can change. Component IDs are folder paths and are not renamed here. */
export interface ComponentUpdate {
  label?: string;
  /** An empty string removes the description. */
  description?: string;
  /** Replaces the component's `covers` list. */
  covers?: string[];
  /** Multi-line brief for a planned component; an empty string removes it. */
  goal?: string;
  /** `planned` marks the component as not built yet; null removes the status (the component is built). */
  status?: "planned" | null;
  /** Codebase ID for a top-level component; null puts it back in this repo. Nested components inherit theirs. */
  codebase?: string | null;
  /** For a planned component: the change it's part of; null takes it out. */
  change?: string | null;
  /** True makes a top-level module a virtual container (C4 levels spec); false or null makes it a plain component. */
  container?: boolean | null;
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

function oneLine(name: string, v: string): string {
  const t = v.trim();
  if (/[\r\n]/.test(t)) throw new Error(`${name} must be a single line`);
  return t;
}

/** Set `key` in a frontmatter mapping, keeping its position; new keys go right after `after`. */
function setKey(doc: ReturnType<typeof parseDocument>, key: string, value: string | YAMLSeq | Scalar, after: string): void {
  const contents = doc.contents;
  if (!isMap(contents)) throw new Error("frontmatter must be a YAML mapping");
  const existing = contents.items.find((p) => isScalar(p.key) && p.key.value === key);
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
  const i = contents.items.findIndex((p) => isScalar(p.key) && p.key.value === after);
  contents.items.splice(i >= 0 ? i + 1 : contents.items.length, 0, new Pair(new Scalar(key), node));
}

/**
 * Apply `update` to one component file's frontmatter text, leaving comments, key order and the notes
 * intact. A `# Heading` that matched the old label follows the rename.
 */
export function applyComponentUpdate(text: string, update: ComponentUpdate): string {
  const m = FRONTMATTER.exec(text);
  if (!m) throw new Error("component file has no frontmatter");
  const doc = parseDocument(m[1]);
  if (doc.errors.length) throw new Error(doc.errors[0].message);
  let body = text.slice(m[0].length);
  // The default kind used to be called `component`; bring the file up to date while it's open.
  if (doc.get("kind") === "component") doc.set("kind", "module");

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
  if (update.codebase !== undefined) {
    if (update.codebase) setKey(doc, "codebase", update.codebase, doc.has("description") ? "description" : "label");
    else doc.delete("codebase");
  }
  if (update.change !== undefined) {
    if (update.change) setKey(doc, "change", update.change, doc.has("status") ? "status" : doc.has("description") ? "description" : "label");
    else doc.delete("change");
  }
  if (update.container !== undefined) {
    if (update.container) setKey(doc, "container", new Scalar(true), "kind");
    else doc.delete("container");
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

/** Update a component's label and/or description on disk, then re-render the map's Mermaid. */
export function updateComponent(root: string, id: string, update: ComponentUpdate): string[] {
  const config = loadConfig(root);
  const component = loadMap(root, config.mapRoot).map.components.find((b) => b.id === id);
  if (!component) throw new Error(`no component ${id}`);
  if (update.codebase !== undefined) checkCodebaseChoice(root, component.parent, update.codebase);
  if (update.change) checkChangeExists(root, update.change);
  if (update.container) checkContainerChoice(component.parent, component.kind);
  const path = join(root, component.file);
  const before = readFileSync(path, "utf8");
  const after = applyComponentUpdate(before, update);
  if (after !== before) writeFileSync(path, after);
  const { map } = loadMap(root, config.mapRoot);
  return [...new Set([...(after !== before ? [component.file] : []), ...writeRendered(root, renderMap(root, map))])];
}

/** Only a top-level module can be a container. */
function checkContainerChoice(parent: string | undefined, kind: ComponentKind): void {
  if (parent) throw new Error("Containers sit at the top level; move it out first.");
  if (kind !== "module") throw new Error(`a container's kind must be module, not ${kind}`);
}

/** A top-level component can name any declared codebase; a nested component always uses its parent's. */
function checkCodebaseChoice(root: string, parent: string | undefined, codebase: string | null | undefined): void {
  if (!codebase) {
    if (parent && codebase === null) throw new Error("a nested component uses its parent's codebase; move it to the top level to change it");
    return;
  }
  const { map } = loadMap(root, loadConfig(root).mapRoot);
  if (!map.codebases.some((c) => c.id === codebase)) throw new Error(`no codebase ${codebase}; add it under Codebases first`);
  if (parent) {
    const inherited = map.components.find((b) => b.id === parent)?.codebase;
    if (inherited !== codebase) throw new Error(`a nested component uses its parent's codebase (${inherited ?? "this repo"})`);
  }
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

function checkChangeExists(root: string, id: string): void {
  const { map } = loadMap(root, loadConfig(root).mapRoot);
  if (!map.changes.some((c) => c.id === id)) throw new Error(`no change ${id}; create it first`);
}

/** Why `id` can't be used for a new change, or undefined if it can. */
export function checkChangeId(root: string, id: string): string | undefined {
  if (!GOAL_ID.test(id)) return "a change ID is lowercase words joined by hyphens, e.g. refunds";
  const config = loadConfig(root);
  if (existsSync(join(root, config.mapRoot, CHANGES_DIR, `${id}.md`))) return `change ${id} already exists`;
  return undefined;
}

export interface NewChange {
  id: string;
  title: string;
  /** The design so far, markdown; anything another workflow produced can go here. Defaults to empty sections to fill in. */
  body?: string;
  /** Where the design came from: a spec, epic or proposal (URL or repo path). */
  source?: string;
}

const CHANGE_SECTIONS = "## Problem\n\n## Decisions\n\n## Out of scope\n\n## Open questions\n";

/** Create `<mapRoot>/changes/<id>.md`, then re-render. Returns the files written. */
export function createChange(root: string, spec: NewChange): string[] {
  const problem = checkChangeId(root, spec.id);
  if (problem) throw new Error(problem);
  const title = oneLine("title", spec.title);
  if (!title) throw new Error("a change needs a title");
  const config = loadConfig(root);
  const file = posix.join(config.mapRoot, CHANGES_DIR, `${spec.id}.md`);
  mkdirSync(join(root, config.mapRoot, CHANGES_DIR), { recursive: true });
  const scalar = (v: string) => stringify(v, { lineWidth: 0 }).trimEnd();
  const body = spec.body?.trim() ? spec.body.trim() + "\n" : CHANGE_SECTIONS;
  const source = spec.source?.trim() ? `source: ${scalar(oneLine("source", spec.source))}\n` : "";
  writeFileSync(join(root, file), `---\ncodemap: 1\nid: ${spec.id}\ntitle: ${scalar(title)}\n${source}---\n\n# ${title}\n\n${body}`);
  const { map } = loadMap(root, config.mapRoot);
  return [...new Set([file, ...writeRendered(root, renderMap(root, map))])];
}

/** Rename a change, or set (empty: remove) where its design came from. */
export function updateChange(root: string, id: string, update: { title?: string; source?: string }): string[] {
  const config = loadConfig(root);
  const change = loadMap(root, config.mapRoot).map.changes.find((c) => c.id === id);
  if (!change) throw new Error(`no change ${id}`);
  const path = join(root, change.file);
  const before = readFileSync(path, "utf8");
  const m = FRONTMATTER.exec(before);
  if (!m) throw new Error("change file has no frontmatter");
  const doc = parseDocument(m[1]);
  if (doc.errors.length) throw new Error(doc.errors[0].message);
  let body = before.slice(m[0].length);
  if (update.title !== undefined) {
    const title = oneLine("title", update.title);
    if (!title) throw new Error("a change needs a title");
    const old = doc.get("title");
    setKey(doc, "title", title, "id");
    if (typeof old === "string" && old !== title) body = body.replace(new RegExp(`^# ${old.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[ \\t]*$`, "m"), `# ${title}`);
  }
  if (update.source !== undefined) {
    const source = oneLine("source", update.source);
    if (source) setKey(doc, "source", source, "title");
    else doc.delete("source");
  }
  const after = `---\n${doc.toString({ lineWidth: 0 }).trimEnd()}\n---\n${body}`;
  if (after !== before) writeFileSync(path, after);
  const { map } = loadMap(root, config.mapRoot);
  return [...new Set([...(after !== before ? [change.file] : []), ...writeRendered(root, renderMap(root, map))])];
}

/**
 * Record another repo the change spans (docs/specs/multi-repo.md §8), its PR once there is one, and whether its
 * part goes first; or (`remove`) take it off. Each repo keeps its own change file with its own goals.
 */
export function setChangeRepo(root: string, id: string, repo: { codebase: string; pr?: string; first?: boolean; remove?: boolean }): string[] {
  const config = loadConfig(root);
  const { map } = loadMap(root, config.mapRoot);
  const change = map.changes.find((c) => c.id === id);
  if (!change) throw new Error(`no change ${id}`);
  const cb = map.codebases.find((c) => c.id === repo.codebase);
  if (!repo.remove && (!cb || cb.home)) throw new Error(`${repo.codebase} isn't another repo this map declares; add it under \`codebases\` in system.md first`);
  const path = join(root, change.file);
  const before = readFileSync(path, "utf8");
  const m = FRONTMATTER.exec(before);
  if (!m) throw new Error("change file has no frontmatter");
  const doc = parseDocument(m[1]);
  if (doc.errors.length) throw new Error(doc.errors[0].message);
  const list = (change.repos ?? []).filter((r) => r.codebase !== repo.codebase);
  if (!repo.remove) {
    const old = change.repos?.find((r) => r.codebase === repo.codebase);
    const pr = repo.pr !== undefined ? oneLine("pr", repo.pr) : old?.pr;
    const first = repo.first ?? old?.first;
    list.push({ codebase: repo.codebase, ...(pr ? { pr } : {}), ...(first ? { first: true } : {}) });
  }
  if (list.length) doc.set("repos", doc.createNode(list));
  else doc.delete("repos");
  const after = `---\n${doc.toString({ lineWidth: 0 }).trimEnd()}\n---\n${before.slice(m[0].length)}`;
  if (after !== before) writeFileSync(path, after);
  return after !== before ? [change.file] : [];
}

/**
 * What to do to a change's `notes`: add one (its ID is made from the text), answer a question (an
 * answer resolves it; an empty one reopens it), resolve or reopen one, remove one, or clear every note
 * of a kind (e.g. the last review, before reviewing again).
 */
export type NoteEdit =
  | { add: { kind: ChangeNoteKind; text: string; about?: string[] } }
  | { answer: string; text: string }
  | { resolve: string; resolved: boolean }
  | { remove: string }
  | { clear: ChangeNoteKind };

/** Apply `edit` to a change file's `notes` list, leaving the rest of the file intact. */
export function applyNoteEdit(text: string, edit: NoteEdit): { text: string; id?: string } {
  const m = FRONTMATTER.exec(text);
  if (!m) throw new Error("change file has no frontmatter");
  const doc = parseDocument(m[1]);
  if (doc.errors.length) throw new Error(doc.errors[0].message);
  let seq = doc.get("notes", true);
  if (seq === undefined || seq === null) {
    seq = new YAMLSeq();
    setKey(doc, "notes", seq as YAMLSeq, doc.has("source") ? "source" : "title");
  }
  if (!isSeq(seq)) throw new Error("`notes` must be a list");
  const items = seq.items as YAMLMap[];
  const idOf = (item: YAMLMap) => String(item.get("id"));
  const find = (nid: string) => {
    const item = items.find((i) => idOf(i) === nid);
    if (!item) throw new Error(`no note ${nid}`);
    return item;
  };
  let id: string | undefined;
  if ("add" in edit) {
    if (!CHANGE_NOTE_KINDS.includes(edit.add.kind)) throw new Error(`a note's kind is one of ${CHANGE_NOTE_KINDS.join(", ")}`);
    const noteText = cleanGoal(edit.add.text);
    if (!noteText) throw new Error("a note needs text");
    id = goalIdFor(noteText, items.map(idOf));
    const item = new YAMLMap();
    item.set("id", id);
    item.set("kind", edit.add.kind);
    const about = (edit.add.about ?? []).map((a) => a.trim()).filter(Boolean);
    if (about.length === 1) item.set("about", about[0]);
    else if (about.length > 1) item.set("about", about);
    item.set("text", goalScalar(noteText));
    seq.items.push(item);
  } else if ("answer" in edit) {
    id = edit.answer;
    const item = find(id);
    if (item.get("kind") !== "question") throw new Error(`note ${id} isn't a question`);
    const answer = cleanGoal(edit.text);
    if (answer) {
      item.set("answer", goalScalar(answer));
      item.set("resolved", true);
    } else {
      item.delete("answer");
      item.delete("resolved");
    }
  } else if ("resolve" in edit) {
    id = edit.resolve;
    const item = find(id);
    if (edit.resolved) item.set("resolved", true);
    else item.delete("resolved");
  } else if ("remove" in edit) {
    id = edit.remove;
    find(id);
    seq.items = items.filter((i) => idOf(i) !== id);
  } else {
    seq.items = items.filter((i) => i.get("kind") !== edit.clear);
  }
  if (!seq.items.length) doc.delete("notes");
  return { text: `---\n${doc.toString({ lineWidth: 0 }).trimEnd()}\n---\n${text.slice(m[0].length)}`, id };
}

/** Add, answer, resolve or remove notes on a change on disk, then re-render. */
export function editNote(root: string, changeId: string, edit: NoteEdit): { id?: string; files: string[] } {
  const config = loadConfig(root);
  const change = loadMap(root, config.mapRoot).map.changes.find((c) => c.id === changeId);
  if (!change) throw new Error(`no change ${changeId}`);
  const path = join(root, change.file);
  const before = readFileSync(path, "utf8");
  const { text, id } = applyNoteEdit(before, edit);
  if (text !== before) writeFileSync(path, text);
  const { map } = loadMap(root, config.mapRoot);
  return { id, files: [...new Set([...(text !== before ? [change.file] : []), ...writeRendered(root, renderMap(root, map))])] };
}

/** Delete a finished change: one with no goals left (every goal built and removed from the map). */
export function finishChange(root: string, id: string): string[] {
  const config = loadConfig(root);
  const { map } = loadMap(root, config.mapRoot);
  const change = map.changes.find((c) => c.id === id);
  if (!change) throw new Error(`no change ${id}`);
  const left = changeGoals(map, id);
  if (left.length) throw new Error(`change ${id} still has ${left.length} goal${left.length === 1 ? "" : "s"} to build: ${left.map((s) => s.ref).join(", ")}`);
  rmSync(join(root, change.file));
  return [change.file];
}

/** A goal ID from its text: the first few words, as a slug not used by `taken`. */
export function goalIdFor(text: string, taken: string[]): string {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/[\s-]+/)
    .filter((w) => w && !["a", "an", "the", "to", "of", "and", "for", "in", "on", "with"].includes(w));
  const base = words.slice(0, 4).join("-") || "goal";
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

/**
 * What to do to a component's `goals` list. Removing a goal also settles the lines planned for it:
 * `keep` (the default: it's built) leaves them as ordinary lines, `drop` (it's abandoned) removes them.
 * A kept line that a line working today already covers (same ends and port) merges into it: `notes: "fold"`
 * adds the goal line's note to that line's note, `"keep"` (the default) leaves that note as it is.
 */
export type GoalEdit =
  | { add: { text: string; id?: string; change?: string } }
  | { update: { id: string; text?: string; change?: string | null } }
  | { remove: string; lines?: "keep" | "drop"; notes?: "fold" | "keep" };

/**
 * Apply `edit` to one component file's `goals` list, leaving the rest of the frontmatter and the notes intact.
 * A new list goes after the planned goal (or status, description, label); an emptied list is removed.
 */
export function applyGoalEdit(text: string, edit: GoalEdit): { text: string; id: string } {
  const m = FRONTMATTER.exec(text);
  if (!m) throw new Error("component file has no frontmatter");
  const doc = parseDocument(m[1]);
  if (doc.errors.length) throw new Error(doc.errors[0].message);
  let seq = doc.get("goals", true);
  if (seq === undefined || seq === null) {
    seq = new YAMLSeq();
    const after = ["goal", "status", "description", "label"].find((k) => doc.has(k)) ?? "id";
    setKey(doc, "goals", seq as YAMLSeq, after);
  }
  if (!isSeq(seq)) throw new Error("`goals` must be a list");
  const items = seq.items as YAMLMap[];
  const idOf = (item: YAMLMap) => String(item.get("id"));
  let id: string;
  if ("add" in edit) {
    const goalText = cleanGoal(edit.add.text);
    if (!goalText) throw new Error("a goal needs text saying what to build");
    id = edit.add.id?.trim() || goalIdFor(goalText, items.map(idOf));
    if (!GOAL_ID.test(id)) throw new Error("a goal ID is lowercase words joined by hyphens, e.g. png-export");
    if (items.some((i) => idOf(i) === id)) throw new Error(`goal ${id} already exists`);
    const item = new YAMLMap();
    item.set("id", id);
    if (edit.add.change) item.set("change", edit.add.change);
    item.set("text", goalScalar(goalText));
    seq.items.push(item);
  } else if ("update" in edit) {
    id = edit.update.id;
    const item = items.find((i) => idOf(i) === id);
    if (!item) throw new Error(`no goal ${id}`);
    if (edit.update.text !== undefined) {
      const goalText = cleanGoal(edit.update.text);
      if (!goalText) throw new Error("a goal needs text saying what to build");
      item.set("text", goalScalar(goalText));
    }
    if (edit.update.change !== undefined) {
      if (!edit.update.change) item.delete("change");
      else if (item.has("change")) item.set("change", edit.update.change);
      else item.items.splice(1, 0, new Pair(new Scalar("change"), new Scalar(edit.update.change)));
    }
  } else {
    id = edit.remove;
    const i = items.findIndex((item) => idOf(item) === id);
    if (i < 0) throw new Error(`no goal ${id}`);
    seq.items.splice(i, 1);
    const lines = doc.get("lines", true);
    if (isSeq(lines)) {
      // Lines the goal removes: built (`keep`, as `markBuilt` passes it), they go; otherwise they stay as they are.
      const removing = (item: unknown) => isMap(item) && item.get("remove") === id;
      if (edit.lines === "keep") lines.items = lines.items.filter((item) => !removing(item));
      else for (const item of lines.items) if (removing(item)) (item as YAMLMap).delete("remove");
      const planned = (item: unknown) => isMap(item) && item.get("goal") === id;
      if (edit.lines === "drop") lines.items = lines.items.filter((item) => !planned(item));
      else {
        const viaOf = (item: YAMLMap) => (item.get("via") as string | undefined) || undefined;
        // The line that works today with the same ends and port, if there is one.
        const twin = (p: YAMLMap) =>
          lines.items.findIndex((o) => (isScalar(o) ? o.value === p.get("to") && !viaOf(p) : isMap(o) && !o.get("goal") && o.get("to") === p.get("to") && viaOf(o) === viaOf(p)));
        for (const item of [...lines.items]) {
          if (!planned(item)) continue;
          const p = item as YAMLMap;
          const t = twin(p);
          if (t < 0) {
            p.delete("goal");
            continue;
          }
          const added = p.get("note") as string | undefined;
          if (edit.notes === "fold" && added) {
            let target = lines.items[t];
            if (isScalar(target)) {
              target = doc.createNode({ to: p.get("to") }) as YAMLMap;
              if (lines.flow) (target as YAMLMap).flow = true;
              lines.items[t] = target;
            }
            const m = target as YAMLMap;
            m.set("note", [String(m.get("note") ?? "").trim(), added.trim()].filter(Boolean).join(" "));
          }
          lines.items.splice(lines.items.indexOf(item), 1);
        }
      }
      if (!lines.items.length) doc.delete("lines");
    }
  }
  if (!seq.items.length) doc.delete("goals");
  const yaml = doc.toString({ lineWidth: 0 }).trimEnd();
  return { text: `---\n${yaml}\n---\n${text.slice(m[0].length)}`, id };
}

/** Add, change or remove (once built) one of a component's goals on disk; resolves to the goal's ID. */
export function editGoal(root: string, componentId: string, edit: GoalEdit): { id: string; files: string[] } {
  const config = loadConfig(root);
  const component = loadMap(root, config.mapRoot).map.components.find((b) => b.id === componentId);
  if (!component) throw new Error(`no component ${componentId}`);
  const change = "add" in edit ? edit.add.change : "update" in edit ? edit.update.change : undefined;
  if (change) checkChangeExists(root, change);
  const path = join(root, component.file);
  const before = readFileSync(path, "utf8");
  const { text: after, id } = applyGoalEdit(before, edit);
  if (after !== before) writeFileSync(path, after);
  const { map } = loadMap(root, config.mapRoot);
  return { id, files: [...new Set([...(after !== before ? [component.file] : []), ...writeRendered(root, renderMap(root, map))])] };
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

export interface NewComponent {
  /** Folder path under the map root; nested IDs (`a/b`) must sit under an existing component. */
  id: string;
  label: string;
  kind?: ComponentKind;
  description?: string;
  covers?: string[];
  /** Create the component as planned: agreed but not built yet. */
  status?: "planned";
  goal?: string;
  /** Codebase ID (top-level components; a nested component inherits its parent's and this must match or be left out). */
  codebase?: string;
  /** For a planned component: the change it's part of. */
  change?: string;
  /** Make it a virtual container (top-level modules only). */
  container?: boolean;
}

const ID_SEGMENT = /^[a-z0-9][a-z0-9_-]*$/;

/** Problems with a proposed component ID, or undefined if it can be created. */
export function checkNewComponentId(root: string, id: string): string | undefined {
  const config = loadConfig(root);
  const segments = id.split("/");
  if (!id || !segments.every((s) => ID_SEGMENT.test(s))) {
    return "ID must be lowercase letters, digits, - and _, with / between nested components";
  }
  if (segments.includes("ports")) return "`ports` is reserved for port files";
  if (segments[0] === CHANGES_DIR) return `\`${CHANGES_DIR}\` is reserved for change files`;
  const { map } = loadMap(root, config.mapRoot);
  if (map.components.some((b) => b.id === id)) return `component ${id} already exists`;
  if (existsSync(join(root, config.mapRoot, id))) return `${config.mapRoot}/${id} already exists`;
  const parent = posix.dirname(id);
  if (parent !== "." && !map.components.some((b) => b.id === parent)) return `parent component ${parent} does not exist`;
  return tooDeep(map.components, id);
}

/** Create `<mapRoot>/<id>/<name>.md`, then re-render the map. Returns the files written. */
export function createComponent(root: string, spec: NewComponent): string[] {
  const file = writeNewComponent(root, spec);
  const { map } = loadMap(root, loadConfig(root).mapRoot);
  return [...new Set([file, ...writeRendered(root, renderMap(root, map))])];
}

/** Write a new component's file (with `lines`, if given) without re-rendering. Returns the file written. */
function writeNewComponent(root: string, spec: NewComponent, outLines: { to: string }[] = []): string {
  const problem = checkNewComponentId(root, spec.id);
  if (problem) throw new Error(problem);
  const label = oneLine("label", spec.label);
  if (!label) throw new Error("label cannot be empty");
  const kind = spec.kind ?? "module";
  if (!COMPONENT_KINDS.includes(kind)) throw new Error(`unknown kind ${kind}`);
  const description = spec.description === undefined ? "" : oneLine("description", spec.description);
  const covers = normalizeCovers(spec.covers ?? []);
  const parentId = posix.dirname(spec.id) === "." ? undefined : posix.dirname(spec.id);
  if (spec.codebase) checkCodebaseChoice(root, parentId, spec.codebase);
  if (spec.container) checkContainerChoice(parentId, kind);
  if (spec.change) {
    if (spec.status !== "planned") throw new Error("only a planned component can be part of a change");
    checkChangeExists(root, spec.change);
  }

  const scalar = (v: string) => stringify(v, { lineWidth: 0 }).trimEnd();
  const lines = ["---", "codemap: 1", `id: ${spec.id}`, `label: ${scalar(label)}`];
  if (description) lines.push(`description: ${scalar(description)}`);
  // Nested components inherit the codebase, so only a top-level component writes it.
  if (spec.codebase && !parentId) lines.push(`codebase: ${spec.codebase}`);
  if (spec.status === "planned") lines.push("status: planned");
  if (spec.change) lines.push(`change: ${spec.change}`);
  const goal = spec.goal === undefined ? "" : cleanGoal(spec.goal);
  if (goal) lines.push(goal.includes("\n") ? `goal: |\n${goal.split("\n").map((l) => (l ? `  ${l}` : "")).join("\n")}` : `goal: ${scalar(goal)}`);
  lines.push(`kind: ${kind}`);
  if (spec.container) lines.push("container: true");
  lines.push(covers.length ? "covers:" : "covers: []", ...covers.map((c) => `  - ${JSON.stringify(c)}`));
  if (outLines.length) lines.push("lines:", ...outLines.map((l) => `  - { to: ${l.to} }`));
  lines.push("---", "", `# ${label}`, "");

  const config = loadConfig(root);
  const file = posix.join(config.mapRoot, spec.id, `${basename(spec.id)}.md`);
  mkdirSync(join(root, config.mapRoot, spec.id), { recursive: true });
  writeFileSync(join(root, file), lines.join("\n"));
  return file;
}

/**
 * A described grouping to write (D21): nested components of `parent` with their covers, and the lines between
 * them the code needs (from `tryGrouping`, never chosen by hand). A `GroupingResult` fits as is.
 */
export interface GroupingToWrite {
  parent: string;
  groups: { id: string; label: string; description?: string; covers: string[] }[];
  lines: { from: string; to: string }[];
}

/**
 * Write a described grouping: one module per group, each with its lines, then re-render once. Every ID is
 * checked before anything is written. `description` fills in the parent's description. Returns the files written.
 */
export function writeGrouping(root: string, grouping: GroupingToWrite, opts: { description?: string } = {}): string[] {
  const { parent, groups } = grouping;
  if (!groups.length) throw new Error("no nested components to write");
  const ids = new Set<string>();
  for (const g of groups) {
    if (posix.dirname(g.id) !== parent) throw new Error(`${g.id} is not directly inside ${parent}`);
    if (ids.has(g.id)) throw new Error(`${g.id} is there twice`);
    ids.add(g.id);
    const problem = checkNewComponentId(root, g.id);
    if (problem) throw new Error(problem);
    if (!g.label?.trim()) throw new Error(`${g.id} has no label`);
    if (!g.covers.length) throw new Error(`${g.id} has no covers`);
  }
  for (const l of grouping.lines) {
    if (!ids.has(l.from) || !ids.has(l.to)) throw new Error(`line ${l.from} → ${l.to} is not between the new components`);
  }
  const files = groups.map((g) =>
    writeNewComponent(
      root,
      { id: g.id, label: g.label, kind: "module", ...(g.description ? { description: g.description } : {}), covers: g.covers },
      grouping.lines.filter((l) => l.from === g.id).sort((a, b) => a.to.localeCompare(b.to)),
    ),
  );
  if (opts.description?.trim()) files.push(...updateComponent(root, parent, { description: opts.description }));
  const { map } = loadMap(root, loadConfig(root).mapRoot);
  return [...new Set([...files, ...writeRendered(root, renderMap(root, map))])];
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
  /** Per cover: how many mapped-candidate files it matches. */
  covers: { glob: string; count: number }[];
  /** Files the component would own. */
  files: string[];
  /** How many of those are unmapped today. */
  newlyMapped: number;
  /** Files an enclosing component owns today; they move to this component, since the deepest component wins. */
  moved: { file: string; from: string }[];
  /** Files another, unrelated component already owns: these would become overlaps. */
  conflicts: { file: string; owner: string }[];
}

/**
 * What a component with these covers would own. `componentId` is the component being edited or created; files owned
 * by that component, its ancestors or its descendants don't conflict (the deepest component wins).
 */
export function previewCovers(root: string, covers: string[], componentId?: string): CoverPreview {
  const config = loadConfig(root);
  const { map } = loadMap(root, config.mapRoot);
  const all = listRepoFiles(root);
  const excluded = matcher(config.exclude);
  const candidates = all.filter((f) => !excluded(f));
  const { owner } = resolveOwnership(map, all, config);
  const clean = normalizeCovers(covers);
  const negated = matcher(clean.filter((c) => c.startsWith("!")).map((c) => c.slice(1)));
  const positives = clean.filter((c) => !c.startsWith("!"));
  const test = matcher(positives);
  const matched = candidates.filter((f) => test(f) && !negated(f));
  // Files a component nested inside this one owns stay there: the deepest component wins.
  const files = componentId === undefined ? matched : matched.filter((f) => !isAncestor(componentId, owner.get(f) ?? componentId));
  const conflicts: CoverPreview["conflicts"] = [];
  const moved: CoverPreview["moved"] = [];
  let newlyMapped = 0;
  for (const f of files) {
    const o = owner.get(f);
    if (!o) newlyMapped++;
    else if (o === componentId) continue;
    else if (componentId !== undefined && isAncestor(o, componentId)) moved.push({ file: f, from: o });
    else conflicts.push({ file: f, owner: o });
  }
  return {
    covers: clean.map((glob) => {
      const t = matcher([glob.replace(/^!/, "")]);
      return { glob, count: candidates.filter(t).length };
    }),
    files,
    newlyMapped,
    moved,
    conflicts,
  };
}

/** Remove every line to `target` from one component file's frontmatter; drops `lines` if it empties. */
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

/** What happens to the components nested in a deleted one: `keep` moves them up a level, `delete` deletes them too. */
export type NestedChoice = "keep" | "delete";

export interface DeletePlan {
  id: string;
  label: string;
  /** True for a virtual container. */
  container: boolean;
  /** Map files that go away with the component folder (component file, ports, anything else in it). */
  mapFiles: string[];
  /** Source files the component owns today; they stay on disk and become unmapped. */
  ownedFiles: number;
  /** Lines in components that stay, to one that goes: they will be removed. */
  linesRemoved: Line[];
  /** Nested components, at any depth; deleting a component with any needs a `NestedChoice`. */
  nested: string[];
  /** With `keep`: the ones directly inside, and the IDs they get. */
  moves: { from: string; to: string }[];
  /** With `keep`: why they can't move up, if they can't. */
  problem?: string;
}

/** What deleting component `id` would do, without changing anything. `nested`: what happens to the components inside it. */
export function planDeleteComponent(root: string, id: string, nested?: NestedChoice): DeletePlan {
  const config = loadConfig(root);
  const { map } = loadMap(root, config.mapRoot);
  const component = map.components.find((b) => b.id === id);
  if (!component) throw new Error(`no component ${id}`);
  const dir = posix.join(config.mapRoot, id);
  const inside = map.components.filter((b) => isAncestor(id, b.id)).map((b) => b.id);
  const children = nested === "keep" ? map.components.filter((b) => b.parent === id).map((b) => b.id) : [];
  const staying = new Set(children.map((c) => posix.join(config.mapRoot, c)));
  const gone = new Set(nested === "delete" ? [id, ...inside] : [id]);
  const mapFiles: string[] = [];
  const walk = (rel: string) => {
    for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
      const p = posix.join(rel, e.name);
      if (staying.has(p)) continue;
      if (e.isDirectory()) walk(p);
      else mapFiles.push(p);
    }
  };
  walk(dir);
  const { filesByComponent } = resolveOwnership(map, listRepoFiles(root), config);
  const problem = children.map((c) => checkMoveComponent(root, c, component.parent)).find((p) => p);
  return {
    id,
    label: component.label,
    container: !!component.container,
    mapFiles: mapFiles.sort(),
    ownedFiles: [...gone].reduce((n, b) => n + (filesByComponent.get(b)?.length ?? 0), 0),
    linesRemoved: map.lines.filter((l) => gone.has(l.to) && !gone.has(l.from)),
    nested: inside,
    moves: children.map((c) => ({ from: c, to: movedId(c, component.parent) })),
    ...(problem ? { problem } : {}),
  };
}

/**
 * Delete component `id`: remove its map folder, drop other components' lines to it and its saved
 * layout position, then re-render. Source files are never touched; the component's files become
 * unmapped. A component with nested ones needs `nested`: move them up a level first, or delete them too.
 * Returns the map files changed or removed.
 */
export function deleteComponent(root: string, id: string, nested?: NestedChoice): string[] {
  const first = planDeleteComponent(root, id, nested);
  if (first.nested.length && !nested) throw new Error(`${id} has nested components (${first.nested.join(", ")}); delete or move them first`);
  // Checked for every one before any moves, so a clash leaves the map as it was.
  if (first.problem) throw new Error(first.problem);
  const changed: string[] = [];
  const config = loadConfig(root);
  const parent = loadMap(root, config.mapRoot).map.components.find((b) => b.id === id)!.parent;
  for (const m of first.moves) changed.push(...moveComponent(root, m.from, parent).changed);
  // Moving rewrote IDs and lines: work out the rest from the map as it is now.
  const plan = first.moves.length ? planDeleteComponent(root, id) : first;
  const { map } = loadMap(root, config.mapRoot);
  for (const from of new Set(plan.linesRemoved.map((l) => l.from))) {
    const file = map.components.find((b) => b.id === from)!.file;
    const before = readFileSync(join(root, file), "utf8");
    const after = plan.linesRemoved.filter((l) => l.from === from).reduce((text, l) => removeLinesTo(text, l.to), before);
    if (after !== before) {
      writeFileSync(join(root, file), after);
      changed.push(file);
    }
  }
  rmSync(join(root, config.mapRoot, id), { recursive: true, force: true });

  remapLayout(root, (x) => (x === id || isAncestor(id, x) ? undefined : x));

  const reloaded = loadMap(root, config.mapRoot).map;
  return [...new Set([...plan.mapFiles, ...changed, ...writeRendered(root, renderMap(root, reloaded))])];
}

/** Component `id`, or one nested in it, mapped to where it lives after `id` becomes `to`. */
function remapId(from: string, to: string, x: string): string {
  return x === from ? to : isAncestor(from, x) ? to + x.slice(from.length) : x;
}

/**
 * Rewrite a component file's frontmatter after component `from` became `to`: its own `id` (if it's the moved
 * component or nested in it), every line pointing at the moved component or its nested components, and
 * kind-specific fields that name components.
 */
export function retargetComponentFile(text: string, from: string, to: string): string {
  const m = FRONTMATTER.exec(text);
  if (!m) return text;
  const doc = parseDocument(m[1]);
  let changed = false;
  const id = doc.get("id");
  if (typeof id === "string" && remapId(from, to, id) !== id) {
    doc.set("id", remapId(from, to, id));
    changed = true;
  }
  // Kind-specific fields that name components (SPEC §5.2): external `adapter`, database `owner`,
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

/** Where component `id` would end up inside `parent` (undefined = top level). */
export function movedId(id: string, parent: string | undefined): string {
  return parent ? `${parent}/${basename(id)}` : basename(id);
}

/** Why component `id` can't move inside `parent`, or undefined if it can. */
export function checkMoveComponent(root: string, id: string, parent: string | undefined): string | undefined {
  const config = loadConfig(root);
  const { map } = loadMap(root, config.mapRoot);
  if (!map.components.some((b) => b.id === id)) return `no component ${id}`;
  if (parent !== undefined) {
    if (!map.components.some((b) => b.id === parent)) return `no component ${parent}`;
    if (parent === id || isAncestor(id, parent)) return "a component can't move inside itself or a component nested in it";
  }
  const to = movedId(id, parent);
  if (to === id) return parent ? `already inside ${parent}` : "already at the top level";
  if (map.components.some((b) => b.id === to) || existsSync(join(root, config.mapRoot, to))) {
    return `${config.mapRoot}/${to} already exists; rename one of the components first`;
  }
  // Nesting stops one level below a component (D26), for the moved component and everything nested in it.
  const after = map.components.map((b) => (b.id === id || isAncestor(id, b.id) ? { ...b, id: remapId(id, to, b.id) } : b));
  for (const b of after) {
    if (b.id !== to && !isAncestor(to, b.id)) continue;
    const why = tooDeep(after, b.id);
    if (why) return why;
  }
  return undefined;
}

/**
 * Move component `id` (and everything nested in it) inside `parent`, or to the top level. The component folder
 * moves to match, and every reference to the old IDs follows: `id` fields, lines in all components,
 * the moved ports' `component`, and saved layout positions. Returns the new ID and the files written.
 */
export function moveComponent(root: string, id: string, parent: string | undefined): { id: string; changed: string[]; notice?: string } {
  const problem = checkMoveComponent(root, id, parent);
  if (problem) throw new Error(problem);
  const to = movedId(id, parent);
  const config = loadConfig(root);
  const { map } = loadMap(root, config.mapRoot);
  const remap = (x: string) => remapId(id, to, x);
  const changed = new Set<string>();

  // Rewrite in place first; the folder then moves with the edited files in it.
  for (const component of map.components) {
    const before = readFileSync(join(root, component.file), "utf8");
    const after = retargetComponentFile(before, id, to);
    if (after !== before) {
      writeFileSync(join(root, component.file), after);
      changed.add(remap(component.id) === component.id ? component.file : component.file.replace(`${config.mapRoot}/${id}/`, `${config.mapRoot}/${to}/`));
    }
  }
  for (const port of map.ports.filter((p) => remap(p.component) !== p.component)) {
    const text = readFileSync(join(root, port.file), "utf8");
    const doc = parseDocument(text);
    const key = doc.has("component") ? "component" : "box"; // `box:` in older port files
    if (doc.get(key) === port.component) {
      doc.set(key, remap(port.component));
      writeFileSync(join(root, port.file), doc.toString({ lineWidth: 0 }));
    }
  }
  const src = join(root, config.mapRoot, id);
  const dest = join(root, config.mapRoot, to);
  mkdirSync(dirname(dest), { recursive: true });
  renameSync(src, dest);
  for (const component of map.components.filter((b) => remap(b.id) !== b.id)) {
    changed.add(posix.join(config.mapRoot, remap(component.id), `${basename(component.id)}.md`));
  }

  // Nested components inherit the codebase: drop the moved component's own when it goes inside another component,
  // and write down the one it had when it comes out to the top level.
  const movedFile = join(root, config.mapRoot, to, `${basename(to)}.md`);
  const codebase = map.components.find((b) => b.id === id)?.codebase;
  const text = readFileSync(movedFile, "utf8");
  // Containers sit at the top level: one moved inside another component becomes a plain component.
  const wasContainer = !!parent && !!map.components.find((b) => b.id === id)?.container;
  const fixed = applyComponentUpdate(text, { codebase: parent ? null : (codebase ?? null), ...(wasContainer ? { container: null } : {}) });
  if (fixed !== text) writeFileSync(movedFile, fixed);

  remapLayout(root, remap);

  const reloaded = loadMap(root, config.mapRoot).map;
  for (const f of writeRendered(root, renderMap(root, reloaded))) changed.add(f);
  return { id: to, changed: [...changed], ...(wasContainer ? { notice: `${to} is no longer a container: containers sit at the top level` } : {}) };
}
