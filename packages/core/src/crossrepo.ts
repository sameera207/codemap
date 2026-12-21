// Links between repos over time (docs/specs/multi-repo.md §4.1). A line to another repo's component hangs on
// that repo's port; when it's made, the calling repo records the port as it was (version, hash and its
// operations) under `uses:` in its own `.codemap/ports.lock`. Every check compares the record with the port
// in the other repo's map as shown here (its checkout, else its fetched default branch) and says what changed,
// using SPEC §7.3's breaking rules. Findings about the other repo are warnings, because the calling team doesn't
// control when it merges; `strict: true` makes a breaking change or a removed port an error. An unreadable map
// is always a warning.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isMap, parse as parseYaml, parseDocument, YAMLMap } from "yaml";
import { normalizeRepoUrl, remoteTarget, repoRemotes } from "./codebases.js";
import { loadConfig, STATE_DIR } from "./config.js";
import { fetchMap, localVersion, readFetched, remoteVersion } from "./fetch.js";
import { connectComponents } from "./connect.js";
import { loadMap } from "./map.js";
import type { Codebase, CodeMap, Finding, Line, Operation, Port, PortField } from "./types.js";
import { expandPath, readWorkspace, workspacesForRepo } from "./workspace.js";

export const PORTS_LOCK = `${STATE_DIR}/ports.lock`;

/** What a calling repo recorded about another repo's port when it linked to it. */
export interface UseRecord {
  version?: string;
  hash: string;
  /** The component the port was on (its ID in its own repo). */
  component: string;
  /** The port's operations and named types as they were: what the comparison diffs against. */
  operations: Operation[];
  types?: Record<string, Record<string, PortField>>;
  /** Linked before the port existed (handed over as a goal): waiting for it to be built. */
  waiting?: boolean;
}

/** `<codebase>:<Port>`, with the codebase as this repo declares it. */
export const useKey = (codebase: string, port: string) => `${codebase}:${port}`;

export function readUses(root: string): Record<string, UseRecord> {
  const path = join(root, PORTS_LOCK);
  if (!existsSync(path)) return {};
  try {
    const raw = parseYaml(readFileSync(path, "utf8")) as { uses?: unknown } | null;
    const uses = raw?.uses;
    if (typeof uses !== "object" || uses === null || Array.isArray(uses)) return {};
    const out: Record<string, UseRecord> = {};
    for (const [k, v] of Object.entries(uses as Record<string, unknown>)) {
      const r = v as Partial<UseRecord> | null;
      if (!r || typeof r.component !== "string") continue;
      out[k] = {
        ...(typeof r.version === "string" ? { version: r.version } : {}),
        hash: typeof r.hash === "string" ? r.hash : "",
        component: r.component,
        operations: Array.isArray(r.operations) ? (r.operations as Operation[]).map(normalizeOp) : [],
        ...(r.types && typeof r.types === "object" ? { types: r.types } : {}),
        ...(r.waiting === true ? { waiting: true } : {}),
      };
    }
    return out;
  } catch {
    return {};
  }
}

function normalizeOp(o: Partial<Operation>): Operation {
  return { name: String(o.name ?? ""), input: (o.input as Operation["input"]) ?? {}, output: (o.output as Operation["output"]) ?? {}, errors: Array.isArray(o.errors) ? o.errors.map(String) : [] };
}

/** Write (or, with undefined, delete) one `uses:` record, keeping the rest of ports.lock as it is. */
export function writeUse(root: string, key: string, record: UseRecord | undefined): void {
  const path = join(root, PORTS_LOCK);
  const text = existsSync(path) ? readFileSync(path, "utf8") : "";
  const doc = parseDocument(text.trim() ? text : "{}");
  if (doc.errors.length) throw new Error(`${PORTS_LOCK}: ${doc.errors[0].message}`);
  if (!isMap(doc.contents)) throw new Error(`${PORTS_LOCK} must be a YAML mapping`);
  if (!text.trim()) (doc.contents as YAMLMap).flow = false;
  let uses = doc.get("uses", true);
  if (!isMap(uses)) {
    if (!record) return;
    uses = new YAMLMap();
    doc.set("uses", uses);
  }
  if (record) (uses as YAMLMap).set(key, doc.createNode(record));
  else (uses as YAMLMap).delete(key);
  if (!(uses as YAMLMap).items.length) doc.delete("uses");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, doc.toString({ lineWidth: 0 }));
}

const canon = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])])) : v;

/** A port's shape, hashed: its operations (by name) and named types. Its version and implementation don't count. */
export function portHash(p: Pick<Port, "operations" | "types">): string {
  const shape = { operations: [...p.operations].sort((a, b) => a.name.localeCompare(b.name)).map(normalizeOp), types: p.types ?? {} };
  return `sha256:${createHash("sha256").update(JSON.stringify(canon(shape))).digest("hex").slice(0, 32)}`;
}

/** The record to keep for `port` (owned by `component` in its own repo). */
export function useRecord(port: Pick<Port, "operations" | "types" | "version">, component: string): UseRecord {
  return {
    ...(port.version ? { version: port.version } : {}),
    hash: portHash(port),
    component,
    operations: port.operations.map(normalizeOp),
    ...(Object.keys(port.types ?? {}).length ? { types: port.types } : {}),
  };
}

const fieldText = (f: PortField) => `${f.type}${f.enum ? `(${f.enum.join("|")})` : ""}${f.optional ? "?" : ""}`;

function diffFields(where: string, before: Record<string, PortField>, after: Record<string, PortField>, side: "input" | "output", out: PortDiff): void {
  for (const [name, f] of Object.entries(before)) {
    const g = after[name];
    if (!g) {
      out.breaking.push(`${where}: ${side} ${name} removed`);
      continue;
    }
    if (g.type !== f.type) out.breaking.push(`${where}: ${side} ${name} changed type ${fieldText(f)} → ${fieldText(g)}`);
    if (side === "input" && f.optional && !g.optional) out.breaking.push(`${where}: input ${name} is now required`);
    if (side === "output" && !f.optional && g.optional) out.breaking.push(`${where}: output ${name} may now be missing`);
    if (side === "input" && !f.optional && g.optional) out.nonBreaking.push(`${where}: input ${name} is now optional`);
    const added = (g.enum ?? []).filter((v) => !(f.enum ?? []).includes(v));
    const removed = (f.enum ?? []).filter((v) => !(g.enum ?? []).includes(v));
    if (added.length) (side === "output" ? out.breaking : out.nonBreaking).push(`${where}: ${side} ${name} can now be ${added.join(", ")}`);
    if (removed.length) (side === "input" ? out.breaking : out.nonBreaking).push(`${where}: ${side} ${name} no longer takes ${removed.join(", ")}`);
  }
  for (const [name, g] of Object.entries(after)) {
    if (before[name]) continue;
    if (side === "input" && !g.optional) out.breaking.push(`${where}: required input ${name} added`);
    else out.nonBreaking.push(`${where}: ${side === "input" ? "optional input" : "output"} ${name} added`);
  }
}

export interface PortDiff {
  breaking: string[];
  nonBreaking: string[];
}

/** What changed from a recorded port to the port now (SPEC §7.3). */
export function portDiff(before: Pick<UseRecord, "operations" | "types">, after: Pick<Port, "operations" | "types">): PortDiff {
  const out: PortDiff = { breaking: [], nonBreaking: [] };
  const now = new Map(after.operations.map((o) => [o.name, o]));
  for (const op of before.operations) {
    const o = now.get(op.name);
    if (!o) {
      out.breaking.push(`operation ${op.name} removed or renamed`);
      continue;
    }
    diffFields(op.name, op.input, o.input, "input", out);
    diffFields(op.name, op.output, o.output, "output", out);
    const errs = o.errors.filter((e) => !op.errors.includes(e));
    if (errs.length) out.nonBreaking.push(`${op.name}: may now fail with ${errs.join(", ")}`);
  }
  for (const o of after.operations) if (!before.operations.some((p) => p.name === o.name)) out.nonBreaking.push(`operation ${o.name} added`);
  const bt = before.types ?? {};
  const at = after.types ?? {};
  for (const [name, fields] of Object.entries(bt)) {
    if (!at[name]) out.breaking.push(`type ${name} removed`);
    else diffFields(`type ${name}`, fields, at[name], "output", out);
  }
  for (const name of Object.keys(at)) if (!bt[name]) out.nonBreaking.push(`type ${name} added`);
  return out;
}

// ---------------------------------------------------------------- finding the other repo's map

export interface OtherMap {
  map: CodeMap;
  root: string;
  /** e.g. `local · main`, `remote · main`. */
  version: string;
}

/**
 * The map of codebase `cb` as shown on this machine: its checkout (from local.yaml, or a workspace this repo is
 * in), else its fetched default branch. With `fetch`, a repo with no checkout is fetched first.
 */
export function findOtherMap(root: string, cb: Codebase, opts: { fetch?: boolean } = {}): OtherMap | undefined {
  const load = (dir: string, version: string): OtherMap | undefined => {
    if (!existsSync(join(dir, STATE_DIR))) return undefined;
    try {
      return { map: loadMap(dir, loadConfig(dir).mapRoot).map, root: dir, version };
    } catch {
      return undefined;
    }
  };
  if (cb.resolvedPath && cb.found) {
    const m = load(cb.resolvedPath, localVersion(cb.resolvedPath).label);
    if (m) return m;
  }
  const url = cb.repo ? normalizeRepoUrl(cb.repo) : undefined;
  if (url) {
    for (const reg of workspacesForRepo(root)) {
      const ws = readWorkspace(reg.path);
      for (const r of ws.repos) {
        if (!r.path || !r.repo || normalizeRepoUrl(r.repo) !== url) continue;
        const dir = expandPath(r.path, ws.dir);
        if (existsSync(dir) && repoRemotes(dir).includes(url)) {
          const m = load(dir, localVersion(dir).label);
          if (m) return m;
        }
      }
    }
  }
  if (cb.repo) {
    let fetched = readFetched(cb.repo);
    if (opts.fetch) {
      try {
        fetched = fetchMap(cb.repo);
      } catch {
        // fall back to what was fetched before, if anything
      }
    }
    if (fetched) return load(fetched.dir, remoteVersion(fetched).label);
  }
  return undefined;
}

// ---------------------------------------------------------------- the check

export type CrossRepoStatus =
  /** As recorded. */
  | "ok"
  /** Non-breaking changes since it was recorded: Accept updates the record. */
  | "updated"
  /** Breaking changes since it was recorded. */
  | "broken"
  /** The port is now on another component. */
  | "moved"
  /** The other repo no longer offers the port. */
  | "removed"
  /** The other repo has no such component (a line without a port). */
  | "missing"
  /** The port isn't built yet: a planned link. */
  | "waiting"
  /** The port the planned link waited for now exists: Accept records it. */
  | "arrived"
  /** There's no record yet: Accept records the port as it is now. */
  | "unrecorded"
  /** The other repo's map can't be read here. */
  | "not-checked";

export interface CrossRepoLine {
  from: string;
  to: string;
  via?: string;
  codebase: string;
  status: CrossRepoStatus;
  /** Which version of the other repo it was checked against. */
  version?: string;
  /** For `broken`: the changes that break the line. */
  breaking?: string[];
  /** For `updated` and `broken`: the changes that don't. */
  nonBreaking?: string[];
  /** For `moved`: the component the port is on now (its ID here, `<codebase>:<id>`). */
  movedTo?: string;
  recorded?: string;
  current?: string;
}

/** Compare each line to another repo's port with what this repo recorded about it. */
export function crossRepoLines(root: string, map: CodeMap, opts: { fetch?: boolean } = {}): CrossRepoLine[] {
  const uses = readUses(root);
  const others = new Map<string, OtherMap | undefined>();
  const out: CrossRepoLine[] = [];
  for (const line of map.lines) {
    const remote = remoteTarget(line.to);
    if (!remote) continue;
    const cb = map.codebases.find((c) => c.id === remote.codebase);
    if (!cb || cb.home) continue;
    if (!others.has(cb.id)) others.set(cb.id, findOtherMap(root, cb, opts));
    const other = others.get(cb.id);
    const base = { from: line.from, to: line.to, ...(line.via ? { via: line.via } : {}), codebase: cb.id };
    if (!other) {
      out.push({ ...base, status: "not-checked" });
      continue;
    }
    const version = other.version;
    const planned = !!line.goal || map.components.some((c) => c.id === line.from && c.status === "planned");
    if (!line.via) {
      const exists = other.map.components.some((c) => c.id === remote.id);
      out.push({ ...base, version, status: exists ? "ok" : planned ? "waiting" : "missing" });
      continue;
    }
    const record = uses[useKey(cb.id, line.via)];
    const port = other.map.ports.find((p) => p.name === line.via);
    if (!port) {
      out.push({ ...base, version, status: record?.waiting || planned ? "waiting" : "removed", ...(record?.version ? { recorded: record.version } : {}) });
      continue;
    }
    if (!record) {
      out.push({ ...base, version, status: "unrecorded", ...(port.version ? { current: port.version } : {}) });
      continue;
    }
    if (record.waiting) {
      out.push({ ...base, version, status: "arrived", ...(port.version ? { current: port.version } : {}) });
      continue;
    }
    const versions = { ...(record.version ? { recorded: record.version } : {}), ...(port.version ? { current: port.version } : {}) };
    if (port.component !== remote.id) {
      out.push({ ...base, version, status: "moved", movedTo: `${cb.id}:${port.component}`, ...versions });
      continue;
    }
    if (record.hash === portHash(port)) {
      out.push({ ...base, version, status: "ok", ...versions });
      continue;
    }
    const diff = portDiff(record, port);
    out.push({ ...base, version, status: diff.breaking.length ? "broken" : "updated", ...(diff.breaking.length ? { breaking: diff.breaking } : {}), nonBreaking: diff.nonBreaking, ...versions });
  }
  return out;
}

const vs = (l: CrossRepoLine) => (l.recorded || l.current ? ` (${l.recorded ?? "?"} → ${l.current ?? "?"})` : "");

/** Findings for the cross-repo lines: warnings, with breaking, removed and missing as errors under `strict`. */
export function crossRepoFindings(map: CodeMap, lines: CrossRepoLine[], strict: boolean): Finding[] {
  const file = (from: string) => map.components.find((c) => c.id === from)?.file;
  const out: Finding[] = [];
  for (const l of lines) {
    const where = `${l.codebase}${l.version ? ` (${l.version})` : ""}`;
    const f = (severity: Finding["severity"], message: string): Finding => ({ check: "cross-repo", severity, file: file(l.from), component: l.from, target: l.to, message });
    const hard = strict ? "error" : "warning";
    switch (l.status) {
      case "broken":
        out.push(f(hard, `${l.from} → ${l.to}: ${l.via} changed in ${where} in ways that break this line${vs(l)}: ${l.breaking!.join("; ")}. Plan the fix, or \`codemap approve ${l.codebase}:${l.via}\` once it's adapted`));
        break;
      case "removed":
        out.push(f(hard, `${l.from} → ${l.to}: ${l.codebase} no longer offers ${l.via} (${l.version})`));
        break;
      case "missing":
        out.push(f(hard, `${l.from} → ${l.to}: ${l.codebase} has no component ${l.to.slice(l.codebase.length + 1)} (${l.version})`));
        break;
      case "moved":
        out.push(f("warning", `${l.from} → ${l.to}: ${l.via} is now on ${l.movedTo} in ${where}; \`codemap approve ${l.codebase}:${l.via}\` re-points the line`));
        break;
      case "unrecorded":
        out.push(f("warning", `${l.from} → ${l.to}: nothing records which version of ${l.via} this repo was built against; \`codemap approve ${l.codebase}:${l.via}\` records ${l.current ?? "it"} from ${where}`));
        break;
      case "not-checked":
        out.push(f("warning", `${l.from} → ${l.to}: ${l.codebase}'s map can't be read here, so the line isn't checked (check it out, or run with --fetch)`));
        break;
      default:
        break;
    }
  }
  return out;
}

/**
 * Record `<codebase>:<Port>` as it is now in the other repo's map: after a non-breaking update, once this repo is
 * adapted to a breaking one, when a planned link's port arrives, or to re-point lines at the component it moved
 * to. Returns the files written.
 */
export function approveUse(root: string, key: string, opts: { fetch?: boolean } = {}): string[] {
  const remote = remoteTarget(key);
  if (!remote || !remote.id) throw new Error(`name the port as <codebase>:<Port>, e.g. billing:ChargeCustomer`);
  const { map } = loadMap(root, loadConfig(root).mapRoot);
  const cb = map.codebases.find((c) => c.id === remote.codebase);
  if (!cb) throw new Error(`unknown codebase ${remote.codebase}`);
  const other = findOtherMap(root, cb, opts);
  if (!other) throw new Error(`${remote.codebase}'s map can't be read here: check it out, or run with --fetch`);
  const port = other.map.ports.find((p) => p.name === remote.id);
  if (!port) throw new Error(`${remote.codebase} (${other.version}) has no port ${remote.id}`);
  const lines = map.lines.filter((l) => l.via === remote.id && remoteTarget(l.to)?.codebase === cb.id);
  if (!lines.length) throw new Error(`no line in this repo goes to ${remote.codebase} via ${remote.id}`);
  const written = [PORTS_LOCK];
  writeUse(root, key, useRecord(port, port.component));
  const target = `${cb.id}:${port.component}`;
  for (const l of lines.filter((x) => x.to !== target)) written.push(...repointLine(root, map, l, target));
  return [...new Set(written)];
}

function repointLine(root: string, map: CodeMap, line: Line, to: string): string[] {
  const c = map.components.find((x) => x.id === line.from);
  if (!c) return [];
  const path = join(resolve(root), c.file);
  const text = readFileSync(path, "utf8");
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return [];
  const doc = parseDocument(m[1]);
  const seq = doc.get("lines", true) as { items?: unknown[] } | undefined;
  for (const item of seq?.items ?? []) {
    if (isMap(item) && item.get("to") === line.to && (item.get("via") ?? undefined) === (line.via ?? undefined)) item.set("to", to);
  }
  writeFileSync(path, `---\n${doc.toString({ lineWidth: 0 }).trimEnd()}\n---\n${text.slice(m[0].length)}`);
  return [c.file];
}

/**
 * The providing side (§4.1): callers in workspaces this repo is in that recorded one of this repo's ports, and
 * what has changed in a way that breaks them. One warning per caller and port.
 */
export function callerFindings(root: string, map: CodeMap): Finding[] {
  const out: Finding[] = [];
  const mine = new Set(repoRemotes(root));
  if (!mine.size) return out;
  const seen = new Set<string>();
  for (const reg of workspacesForRepo(root)) {
    const ws = readWorkspace(reg.path);
    for (const r of ws.repos) {
      if (r.planned) continue;
      let dir = r.path ? expandPath(r.path, ws.dir) : undefined;
      if (dir && resolve(dir) === resolve(root)) continue;
      if (!dir || !existsSync(join(dir, STATE_DIR))) dir = r.repo ? readFetched(r.repo)?.dir : undefined;
      if (!dir || seen.has(dir) || !existsSync(join(dir, STATE_DIR))) continue;
      seen.add(dir);
      let theirs: CodeMap;
      try {
        theirs = loadMap(dir, loadConfig(dir).mapRoot).map;
      } catch {
        continue;
      }
      // Their codebase ID for this repo.
      const me = theirs.codebases.find((c) => c.repo && mine.has(normalizeRepoUrl(c.repo)));
      if (!me) continue;
      const uses = readUses(dir);
      for (const [key, rec] of Object.entries(uses)) {
        const t = remoteTarget(key);
        if (!t || t.codebase !== me.id || rec.waiting) continue;
        const port = map.ports.find((p) => p.name === t.id);
        const users = theirs.lines.filter((l) => l.via === t.id && remoteTarget(l.to)?.codebase === me.id).map((l) => l.from);
        if (!port) {
          out.push({ check: "cross-repo", severity: "warning", message: `${r.name} uses ${t.id} (${rec.version ?? "recorded"}) from ${users.join(", ") || "its map"}, and this repo no longer offers it` });
          continue;
        }
        const diff = portDiff(rec, port);
        if (diff.breaking.length) {
          out.push({
            check: "cross-repo",
            severity: "warning",
            file: port.file,
            component: port.component,
            message: `breaking change to ${t.id}: ${r.name}'s ${users.join(", ") || "map"} uses ${rec.version ?? "the recorded version"} (${diff.breaking.join("; ")}). Keep it compatible, or hand ${r.name} a goal`,
          });
        }
      }
    }
  }
  return out;
}

/**
 * Draw a line to another repo's component (`to` is `<codebase>:<id>`) and record its port as it is now, or as
 * waiting when the port isn't built yet. Returns the files written.
 */
export function connectAcross(root: string, line: { from: string; to: string; via?: string; goal?: string; note: string }, opts: { fetch?: boolean } = {}): string[] {
  const remote = remoteTarget(line.to);
  if (!remote) throw new Error(`${line.to} isn't in another repo`);
  const written = connectComponents(root, line);
  if (!line.via) return written;
  const { map } = loadMap(root, loadConfig(root).mapRoot);
  const cb = map.codebases.find((c) => c.id === remote.codebase);
  const other = cb ? findOtherMap(root, cb, opts) : undefined;
  const port = other?.map.ports.find((p) => p.name === line.via);
  writeUse(root, useKey(remote.codebase, line.via), port ? useRecord(port, port.component) : { hash: "", component: remote.id, operations: [], waiting: true });
  return [...written, PORTS_LOCK];
}
