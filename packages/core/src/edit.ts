import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMap, isScalar, parseDocument, Pair, Scalar } from "yaml";
import { loadChart } from "./chart.js";
import { loadConfig } from "./config.js";
import { renderChart, writeRendered } from "./render.js";

/** Fields of a box the editor can change. Box IDs are folder paths and are not renamed here. */
export interface BoxUpdate {
  label?: string;
  /** An empty string removes the description. */
  description?: string;
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

function oneLine(name: string, v: string): string {
  const t = v.trim();
  if (/[\r\n]/.test(t)) throw new Error(`${name} must be a single line`);
  return t;
}

/** Set `key` in a frontmatter mapping, keeping its position; new keys go right after `after`. */
function setKey(doc: ReturnType<typeof parseDocument>, key: string, value: string, after: string): void {
  const map = doc.contents;
  if (!isMap(map)) throw new Error("frontmatter must be a YAML mapping");
  const existing = map.items.find((p) => isScalar(p.key) && p.key.value === key);
  if (existing) {
    if (isScalar(existing.value)) existing.value.value = value;
    else existing.value = new Scalar(value);
    return;
  }
  const i = map.items.findIndex((p) => isScalar(p.key) && p.key.value === after);
  map.items.splice(i >= 0 ? i + 1 : map.items.length, 0, new Pair(new Scalar(key), new Scalar(value)));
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
