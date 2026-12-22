import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { isCodemapHome } from "./home.js";
import { OPTIONAL_CHECKS, type Config, type AdapterRef, type OptionalCheck } from "./types.js";

export const STATE_DIR = ".codemap";
export const CONFIG_FILE = `${STATE_DIR}/config.yaml`;
/** Written by a running editor (`{ pid }`), so `codemap open` can reuse it instead of starting another. Gitignored. */
export const EDITOR_PID_FILE = `${STATE_DIR}/pending/editor.json`;
/** Written by `codemap open --change <id>` for a running editor to pick up (`{ change }`), then deleted. Gitignored. */
export const EDITOR_FOCUS_FILE = `${STATE_DIR}/pending/focus.json`;
/** Written by `codemap open --change <id> --wait` while it waits (`{ change }`): the editor shows Done for that change. Gitignored. */
export const EDITOR_WAITING_FILE = `${STATE_DIR}/pending/waiting.json`;
/** Written by the editor's Done button (`{ change }`): ends the wait. Gitignored. */
export const EDITOR_DONE_FILE = `${STATE_DIR}/pending/done.json`;

/**
 * A proposal of nested components for the editor to show (`codemap open --describe <component> [--grouping <file>]`):
 * `{ component, groups?, description?, pid?, at }`. `pid` is the `--wait` process, if any. Gitignored.
 */
export const EDITOR_DESCRIBE_FILE = `${STATE_DIR}/pending/describe.json`;
/** Written by the editor when a describe proposal is written or dismissed (`{ component, outcome, groups?, lines? }`). Gitignored. */
export const EDITOR_DESCRIBED_FILE = `${STATE_DIR}/pending/described.json`;

/** Whether `dir` holds a repo's `.codemap/`. Your home folder doesn't: its `~/.codemap` is Codemap's own install. */
export function hasStateDir(dir: string): boolean {
  const state = join(dir, STATE_DIR);
  return existsSync(state) && !isCodemapHome(state);
}

/** Walk up from `start` to the directory holding `.codemap/` (that's how Codemap finds a repo). */
export function findRepoRoot(start: string = process.cwd()): string | undefined {
  let dir = resolve(start);
  for (;;) {
    if (hasStateDir(dir)) return dir;
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

/** `node@^1.0` → `{ name: "node", range: "^1.0" }`. */
export function parseAdapterRef(entry: unknown): AdapterRef {
  if (typeof entry === "string") {
    const at = entry.lastIndexOf("@");
    if (at > 0) return { name: entry.slice(0, at), range: entry.slice(at + 1) };
    return { name: entry };
  }
  if (typeof entry === "object" && entry !== null && typeof (entry as { name?: unknown }).name === "string") {
    const e = entry as { name: string; version?: string; command?: string | string[] };
    const command = typeof e.command === "string" ? e.command.split(/\s+/).filter(Boolean) : e.command;
    return { name: e.name, range: e.version, command };
  }
  throw new Error(`invalid adapter entry: ${JSON.stringify(entry)}`);
}

function stringList(v: unknown, key: string): string[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || !v.every((s) => typeof s === "string")) {
    throw new Error(`${CONFIG_FILE}: ${key} must be a list of strings`);
  }
  return v;
}

export function loadConfig(root: string): Config {
  const path = join(root, CONFIG_FILE);
  const raw = existsSync(path) ? (parseYaml(readFileSync(path, "utf8")) ?? {}) : {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${CONFIG_FILE} must be a YAML mapping`);
  const c = raw as Record<string, unknown>;
  if (c.codemap !== undefined && c.codemap !== 1) {
    throw new Error(`${CONFIG_FILE}: unsupported format version ${String(c.codemap)}`);
  }
  const mapRoot = typeof c.map_root === "string" ? c.map_root.replace(/\/+$/, "") : "docs/arch";
  const adapters = Array.isArray(c.adapters) ? c.adapters.map(parseAdapterRef) : [];
  const checks: Config["checks"] = {};
  if (c.checks !== undefined) {
    if (typeof c.checks !== "object" || c.checks === null || Array.isArray(c.checks)) throw new Error(`${CONFIG_FILE}: checks must be a mapping`);
    for (const [k, v] of Object.entries(c.checks)) {
      if (!OPTIONAL_CHECKS.includes(k as OptionalCheck)) throw new Error(`${CONFIG_FILE}: unknown check ${k} under checks (known: ${OPTIONAL_CHECKS.join(", ")})`);
      if (typeof v !== "boolean") throw new Error(`${CONFIG_FILE}: checks.${k} must be true or false`);
      checks[k as OptionalCheck] = v;
    }
  }
  if (c.editor !== undefined && (typeof c.editor !== "string" || !c.editor.trim())) throw new Error(`${CONFIG_FILE}: editor must be a command, e.g. code, cursor, zed or "my-editor {files}"`);
  return {
    mapRoot,
    adapters,
    strict: c.strict === true,
    include: stringList(c.include, "include") ?? ["**/*"],
    exclude: [mapRoot + "/**", `${STATE_DIR}/**`, ...(stringList(c.exclude, "exclude") ?? [])],
    checks,
    ...(typeof c.editor === "string" ? { editor: c.editor.trim() } : {}),
  };
}
