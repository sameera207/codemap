import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import type { Config, PilotRef } from "./types.js";

export const STATE_DIR = ".portolan";
export const CONFIG_FILE = `${STATE_DIR}/config.yaml`;

/** Walk up from `start` to the directory holding `.portolan/` (that's how Portolan finds a repo). */
export function findRepoRoot(start: string = process.cwd()): string | undefined {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, STATE_DIR))) return dir;
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

/** `node@^1.0` → `{ name: "node", range: "^1.0" }`. */
export function parsePilotRef(entry: unknown): PilotRef {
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
  throw new Error(`invalid pilot entry: ${JSON.stringify(entry)}`);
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
  if (c.portolan !== undefined && c.portolan !== 1) {
    throw new Error(`${CONFIG_FILE}: unsupported format version ${String(c.portolan)}`);
  }
  const chartRoot = typeof c.chart_root === "string" ? c.chart_root.replace(/\/+$/, "") : "docs/arch";
  const pilots = Array.isArray(c.pilots) ? c.pilots.map(parsePilotRef) : [];
  return {
    chartRoot,
    pilots,
    strict: c.strict === true,
    include: stringList(c.include, "include") ?? ["**/*"],
    exclude: [chartRoot + "/**", `${STATE_DIR}/**`, ...(stringList(c.exclude, "exclude") ?? [])],
  };
}
