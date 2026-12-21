// Workspaces (docs/specs/multi-repo.md §3): a folder outside any repo, made by the app, that says which
// repos to show together, where each is checked out on this machine, and whether it's the user's own. It
// holds no components: each repo's map stays in that repo. Every workspace on the machine is listed in
// `~/.codemap/workspaces.yaml`, so a session inside a repo can find the workspaces it belongs to.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, posix, resolve } from "node:path";
import { isMap, isSeq, parse as parseYaml, parseDocument, stringify, YAMLMap, YAMLSeq } from "yaml";
import { initMap, normalizeRepoUrl, repoRemotes } from "./codebases.js";
import { renderMap, writeRendered } from "./render.js";
import { STATE_DIR, loadConfig } from "./config.js";
import { fetchMap, localVersion, readFetched, remoteVersion, type MapVersion } from "./fetch.js";
import { codemapHome } from "./home.js";
import { loadMap, type LoadedMap } from "./map.js";
import type { Finding } from "./types.js";

export const WORKSPACE_FILE = "workspace.yaml";
/** Planned codebases' components, until their repo exists (spec §6). */
export const PLANNED_DIR = "planned";
/** Inside `planned/<id>/`, components are laid out like a repo's map. */
export const PLANNED_MAP_ROOT = "docs/arch";
/** Where a planned codebase's components live until its repo exists. */
export const plannedRoot = (dir: string, id: string) => join(resolve(dir), PLANNED_DIR, id);
/** `repo:` value of a codebase whose repo doesn't exist yet. */
export const NOT_YET = "not-yet";
const ID = /^[a-z0-9][a-z0-9_-]*$/;

export interface WorkspaceRepo {
  /** Local name in this workspace, e.g. `billing`. */
  id: string;
  name: string;
  /** Git URL (any host). Absent for a local-only repo or a planned one. */
  repo?: string;
  /** Where it's checked out, as written: absolute, `~/…`, or relative to the workspace folder. */
  path?: string;
  /** Whether it's the user's own repo; undefined until asked. */
  mine?: boolean;
  /** True when `repo: not-yet`: its planned components live in the workspace. */
  planned: boolean;
}

export interface Workspace {
  /** The workspace folder (absolute). */
  dir: string;
  name: string;
  repos: WorkspaceRepo[];
  findings: Finding[];
}

export type RepoStatus =
  /** `repo: not-yet`: no repo exists yet. */
  | "planned"
  /** Checked out here, with a map of its own. */
  | "checked-out"
  /** Checked out here, without a map yet. */
  | "no-map"
  /** A path is given but nothing is there. */
  | "not-found"
  /** Only a URL, and its map files have been fetched (spec §5). */
  | "fetched"
  /** Only a URL, and nothing fetched yet (or the repo has no map). */
  | "remote-only";

export interface ResolvedRepo extends WorkspaceRepo {
  status: RepoStatus;
  /** `path` resolved to an absolute folder. */
  root?: string;
  /** Normalized URL, or the resolved path for a repo with no URL: how repos are matched (spec §3). */
  key?: string;
  /** Which version of its map is shown: the local checkout, else the fetched default branch. */
  version?: MapVersion;
}

/** `~/x` → home, relative → against `base`. */
export function expandPath(p: string, base: string): string {
  const home = homedir();
  const t = p.trim();
  if (t === "~") return home;
  if (t.startsWith("~/")) return join(home, t.slice(2));
  return isAbsolute(t) ? resolve(t) : resolve(base, t);
}

// ---------------------------------------------------------------- reading

/** Read `<dir>/workspace.yaml`. Problems come back as findings; a missing file is an error finding. */
export function readWorkspace(dir: string): Workspace {
  const abs = resolve(dir);
  const file = WORKSPACE_FILE;
  const ws: Workspace = { dir: abs, name: "", repos: [], findings: [] };
  const path = join(abs, file);
  if (!existsSync(path)) {
    ws.findings.push({ check: "parse", severity: "error", file, message: `no ${WORKSPACE_FILE} in ${abs}` });
    return ws;
  }
  let raw: unknown;
  try {
    raw = parseYaml(readFileSync(path, "utf8"));
  } catch (e) {
    ws.findings.push({ check: "parse", severity: "error", file, message: `invalid YAML: ${(e as Error).message}` });
    return ws;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    ws.findings.push({ check: "parse", severity: "error", file, message: `${WORKSPACE_FILE} must be a YAML mapping` });
    return ws;
  }
  const r = raw as Record<string, unknown>;
  if (r.codemap_workspace !== 1) {
    ws.findings.push({ check: "parse", severity: "error", file, message: "`codemap_workspace: 1` is missing or not a version this Codemap reads" });
  }
  ws.name = typeof r.name === "string" && r.name.trim() ? r.name.trim() : abs.split(/[\\/]/).pop() ?? "Workspace";
  if (r.repos !== undefined && !Array.isArray(r.repos)) {
    ws.findings.push({ check: "parse", severity: "error", file, message: "`repos` must be a list" });
    return ws;
  }
  const keys = new Map<string, string>();
  for (const entry of (r.repos as unknown[] | undefined) ?? []) {
    const e = (typeof entry === "object" && entry !== null ? entry : {}) as Record<string, unknown>;
    if (typeof e.id !== "string" || !ID.test(e.id)) {
      ws.findings.push({ check: "parse", severity: "error", file, message: `repo ${JSON.stringify(entry)} needs an \`id\` of lowercase letters, digits, - and _` });
      continue;
    }
    const id = e.id;
    if (ws.repos.some((x) => x.id === id)) {
      ws.findings.push({ check: "map", severity: "error", file, message: `repo ${id} is listed twice` });
      continue;
    }
    for (const k of ["repo", "path", "name"] as const) {
      if (e[k] !== undefined && typeof e[k] !== "string") ws.findings.push({ check: "parse", severity: "error", file, message: `repo ${id}: \`${k}\` must be a string` });
    }
    if (e.mine !== undefined && typeof e.mine !== "boolean") ws.findings.push({ check: "parse", severity: "error", file, message: `repo ${id}: \`mine\` must be true or false` });
    const url = typeof e.repo === "string" && e.repo.trim() ? e.repo.trim() : undefined;
    const planned = url === NOT_YET;
    const path = typeof e.path === "string" && e.path.trim() ? e.path.trim() : undefined;
    if (planned && path) {
      ws.findings.push({ check: "map", severity: "error", file, message: `repo ${id} is \`repo: ${NOT_YET}\` but has a path; link the repo instead` });
    }
    if (!url && !path) {
      ws.findings.push({ check: "map", severity: "error", file, message: `repo ${id} needs a \`repo\` URL, a \`path\`, or \`repo: ${NOT_YET}\`` });
    }
    const repo: WorkspaceRepo = {
      id,
      name: typeof e.name === "string" && e.name.trim() ? e.name.trim() : id,
      ...(url && !planned ? { repo: url } : {}),
      ...(path && !planned ? { path } : {}),
      ...(typeof e.mine === "boolean" ? { mine: e.mine } : {}),
      planned,
    };
    const key = repoKey(repo, abs);
    if (key) {
      const other = keys.get(key);
      if (other) ws.findings.push({ check: "map", severity: "error", file, message: `repos ${other} and ${id} are the same repo (${key})` });
      else keys.set(key, id);
    }
    ws.repos.push(repo);
  }
  return ws;
}

/** How a repo is matched across maps and workspaces: its normalized URL, else its resolved path. */
export function repoKey(repo: Pick<WorkspaceRepo, "repo" | "path" | "planned">, dir: string): string | undefined {
  if (repo.planned) return undefined;
  if (repo.repo) return normalizeRepoUrl(repo.repo);
  return repo.path ? expandPath(repo.path, dir) : undefined;
}

/** A repo's status on this machine. Adds a warning when a checkout's git remotes don't include its URL. */
export function resolveRepo(ws: Pick<Workspace, "dir">, repo: WorkspaceRepo, findings: Finding[] = []): ResolvedRepo {
  const key = repoKey(repo, ws.dir);
  const base = { ...repo, ...(key ? { key } : {}) };
  if (repo.planned) return { ...base, root: plannedRoot(ws.dir, repo.id), status: "planned", version: { source: "local", label: "planned" } };
  if (!repo.path) {
    const fetched = repo.repo ? readFetched(repo.repo) : undefined;
    if (!fetched) return { ...base, status: "remote-only" };
    const hasMap = existsSync(join(fetched.dir, STATE_DIR));
    return { ...base, root: fetched.dir, status: hasMap ? "fetched" : "remote-only", version: remoteVersion(fetched) };
  }
  const root = expandPath(repo.path, ws.dir);
  if (!existsSync(root)) return { ...base, root, status: "not-found" };
  if (repo.repo) {
    const remotes = repoRemotes(root);
    if (!remotes.includes(normalizeRepoUrl(repo.repo))) {
      findings.push({
        check: "map",
        severity: "warning",
        file: WORKSPACE_FILE,
        message: `repo ${repo.id}: ${root} ${remotes.length ? `has remotes ${remotes.join(", ")}, not` : "has no git remote matching"} ${repo.repo}`,
      });
    }
  }
  return { ...base, root, status: existsSync(join(root, STATE_DIR)) ? "checked-out" : "no-map", version: localVersion(root) };
}

export interface AssembledRepo extends ResolvedRepo {
  /** The repo's own map, for a repo that's checked out with one. */
  loaded?: LoadedMap;
}

export interface AssembledWorkspace {
  workspace: Workspace;
  repos: AssembledRepo[];
  /** Workspace findings, then repo status warnings. Each repo's own map findings stay on `loaded`. */
  findings: Finding[];
}

/**
 * Read a workspace and load each repo's map: from its checkout, else from its fetched map files. Nothing is
 * fetched here (see `fetchWorkspace`), so opening a workspace never waits on the network.
 */
export function assembleWorkspace(dir: string): AssembledWorkspace {
  const workspace = readWorkspace(dir);
  const findings = [...workspace.findings];
  const repos: AssembledRepo[] = workspace.repos.map((repo) => {
    const resolved: AssembledRepo = resolveRepo(workspace, repo, findings);
    const plannedMap = resolved.status === "planned" && resolved.root && existsSync(join(resolved.root, PLANNED_MAP_ROOT));
    if ((resolved.status === "checked-out" || resolved.status === "fetched" || plannedMap) && resolved.root) {
      try {
        resolved.loaded = loadMap(resolved.root, resolved.status === "planned" ? PLANNED_MAP_ROOT : loadConfig(resolved.root).mapRoot);
      } catch (e) {
        findings.push({ check: "parse", severity: "error", file: WORKSPACE_FILE, message: `repo ${repo.id}: its map could not be read: ${(e as Error).message}` });
      }
    }
    return resolved;
  });
  return { workspace, repos, findings };
}

/**
 * Fetch the map files of the workspace's repos that aren't checked out here (all of them, or those in `ids`).
 * Returns what couldn't be fetched, by repo ID.
 */
export function fetchWorkspace(dir: string, ids?: string[]): { fetched: string[]; failed: Record<string, string> } {
  const ws = readWorkspace(dir);
  const out = { fetched: [] as string[], failed: {} as Record<string, string> };
  for (const repo of ws.repos) {
    if (ids && !ids.includes(repo.id)) continue;
    if (repo.planned || repo.path || !repo.repo) continue;
    try {
      fetchMap(repo.repo);
      out.fetched.push(repo.id);
    } catch (e) {
      out.failed[repo.id] = (e as Error).message;
    }
  }
  return out;
}

// ---------------------------------------------------------------- writing

export interface WorkspaceRepoSpec {
  id: string;
  name: string;
  /** Git URL, `not-yet`, or empty to remove it. */
  repo?: string;
  /** Local checkout; empty removes it. */
  path?: string;
  /** Whose repo it is; null forgets the answer (ask when it matters). Left out: kept as it is. */
  mine?: boolean | null;
}

/** Make a workspace in `dir` (created if missing) and list it in the machine's registry. */
export function createWorkspace(dir: string, name: string): Workspace {
  const abs = resolve(dir);
  const n = name.trim();
  if (!n) throw new Error("name cannot be empty");
  if (/[\r\n]/.test(n)) throw new Error("name must be a single line");
  if (existsSync(join(abs, WORKSPACE_FILE))) throw new Error(`${abs} already has a ${WORKSPACE_FILE}`);
  mkdirSync(abs, { recursive: true });
  writeFileSync(
    join(abs, WORKSPACE_FILE),
    `# A Codemap workspace: which repos to show together and where they are on this machine.\n# Each repo's architecture lives in that repo; nothing here is a copy of it.\n${stringify({ codemap_workspace: 1, name: n, repos: [] }, { lineWidth: 0 })}`,
  );
  registerWorkspace(abs, n);
  return readWorkspace(abs);
}

function editWorkspace(dir: string, edit: (repos: YAMLSeq) => void): void {
  const path = join(resolve(dir), WORKSPACE_FILE);
  if (!existsSync(path)) throw new Error(`no ${WORKSPACE_FILE} in ${dir}`);
  const doc = parseDocument(readFileSync(path, "utf8"));
  if (doc.errors.length) throw new Error(doc.errors[0].message);
  let seq = doc.get("repos", true);
  if (!isSeq(seq)) {
    seq = new YAMLSeq();
    doc.set("repos", seq);
  }
  edit(seq as YAMLSeq);
  writeFileSync(path, doc.toString({ lineWidth: 0 }));
}

/** Add a repo to a workspace, or update the one with this ID. */
export function saveWorkspaceRepo(dir: string, spec: WorkspaceRepoSpec): Workspace {
  const id = spec.id.trim();
  const name = spec.name.trim();
  if (!ID.test(id)) throw new Error("ID must be lowercase letters, digits, - and _");
  if (!name) throw new Error("name cannot be empty");
  if (/[\r\n]/.test(name)) throw new Error("name must be a single line");
  const repo = spec.repo?.trim() || undefined;
  const path = spec.path?.trim() || undefined;
  if (repo && /\s/.test(repo)) throw new Error("repo must be a git URL without spaces");
  if (repo === NOT_YET && path) throw new Error(`a repo that doesn't exist yet can't have a path`);
  if (!repo && !path) throw new Error(`give a git URL, a local path, or ${NOT_YET}`);
  const abs = resolve(dir);
  const key = repoKey({ repo, path, planned: repo === NOT_YET }, abs);
  const clash = readWorkspace(abs).repos.find((r) => r.id !== id && key !== undefined && repoKey(r, abs) === key);
  if (clash) throw new Error(`${clash.id} is already this repo`);
  editWorkspace(abs, (seq) => {
    let item = seq.items.find((i) => isMap(i) && i.get("id") === id) as YAMLMap | undefined;
    if (!item) {
      item = new YAMLMap();
      item.set("id", id);
      seq.items.push(item);
    }
    item.set("name", name);
    for (const [k, v] of [["repo", repo], ["path", path]] as const) {
      if (v) item.set(k, v);
      else item.delete(k);
    }
    if (spec.mine === null) item.delete("mine");
    else if (spec.mine !== undefined) item.set("mine", spec.mine);
  });
  return readWorkspace(abs);
}

/** Take a repo out of a workspace. Its own map, in the repo, is untouched. */
export function removeWorkspaceRepo(dir: string, id: string): Workspace {
  editWorkspace(dir, (seq) => {
    seq.items = seq.items.filter((i) => !(isMap(i) && i.get("id") === id));
  });
  return readWorkspace(dir);
}

// ---------------------------------------------------------------- planned codebases (spec §6)

export interface LinkResult {
  /** The repo's checkout the components moved into. */
  root: string;
  /** Top-level component IDs moved, as they are in the repo's map now. */
  moved: string[];
  /** The branch they were written on, and whether Codemap made it. */
  branch?: string;
  createdBranch: boolean;
  /** Files written in the repo, relative to it. */
  written: string[];
}

function gitOut(args: string[], cwd: string): string | undefined {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return undefined;
  }
}

/**
 * Link a planned codebase to its repo, now that it exists: its planned components move from the workspace's
 * `planned/<id>/` into the repo's map, as one change. The repo must be checked out at `path`; a folder that
 * isn't a git repo yet is made one, and one with no map gets a map. When its working tree is clean, the move
 * goes on a new branch `codemap/<id>-map`; otherwise it's written where it is, for the user to commit.
 */
export function linkPlannedRepo(dir: string, id: string, target: { path: string; repo?: string }): LinkResult {
  const ws = readWorkspace(dir);
  const repo = ws.repos.find((r) => r.id === id);
  if (!repo) throw new Error(`no repo ${id} in this workspace`);
  if (!repo.planned) throw new Error(`${id} is already linked to a repo`);
  const root = expandPath(target.path, ws.dir);
  mkdirSync(root, { recursive: true });
  if (gitOut(["rev-parse", "--show-toplevel"], root) === undefined) execFileSync("git", ["init", "-q"], { cwd: root });
  const url = target.repo?.trim() || gitOut(["remote", "get-url", "origin"], root) || undefined;
  if (url && url !== NOT_YET) {
    const clash = ws.repos.find((r) => r.id !== id && r.repo && normalizeRepoUrl(r.repo) === normalizeRepoUrl(url));
    if (clash) throw new Error(`${url} is already ${clash.id} in this workspace`);
  }

  const from = join(plannedRoot(ws.dir, id), PLANNED_MAP_ROOT);
  const ids = existsSync(from) ? readdirSync(from, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== "changes").map((d) => d.name) : [];

  if (existsSync(join(root, STATE_DIR))) {
    const existing = new Set(loadMap(root, loadConfig(root).mapRoot).map.components.map((c) => c.id.split("/")[0]));
    const clashes = ids.filter((c) => existing.has(c));
    if (clashes.length) throw new Error(`the repo's map already has ${clashes.join(", ")}: rename them in the workspace first`);
  }
  const dirty = (gitOut(["status", "--porcelain"], root) ?? "").length > 0;
  const hasCommits = gitOut(["rev-parse", "--verify", "HEAD"], root) !== undefined;
  let branch = gitOut(["rev-parse", "--abbrev-ref", "HEAD"], root);
  let createdBranch = false;
  if (!dirty && hasCommits && ids.length) {
    const name = `codemap/${id}-map`;
    if (gitOut(["switch", "-c", name], root) !== undefined) {
      branch = name;
      createdBranch = true;
    }
  }
  const written: string[] = [];
  if (!existsSync(join(root, STATE_DIR))) written.push(...initMap(root));
  const mapRoot = loadConfig(root).mapRoot;
  for (const c of ids) {
    cpSync(join(from, c), join(root, mapRoot, c), { recursive: true });
    written.push(posix.join(mapRoot, c));
  }
  written.push(...writeRendered(root, renderMap(root, loadMap(root, mapRoot).map)));
  rmSync(plannedRoot(ws.dir, id), { recursive: true, force: true });
  saveWorkspaceRepo(ws.dir, { id, name: repo.name, path: root, ...(url ? { repo: url } : {}), ...(repo.mine !== undefined ? { mine: repo.mine } : { mine: true }) });
  return { root, moved: ids, ...(branch && branch !== "HEAD" ? { branch } : {}), createdBranch, written: [...new Set(written)] };
}

// ---------------------------------------------------------------- the machine's registry

export interface RegisteredWorkspace {
  path: string;
  name: string;
}

export function registryPath(): string {
  return join(codemapHome(), "workspaces.yaml");
}

/** Workspaces recorded on this machine, including any whose folder has since gone. */
export function listWorkspaces(): RegisteredWorkspace[] {
  const path = registryPath();
  if (!existsSync(path)) return [];
  try {
    const raw = parseYaml(readFileSync(path, "utf8")) as { workspaces?: unknown } | null;
    const list = Array.isArray(raw?.workspaces) ? raw.workspaces : [];
    return list
      .filter((w): w is { path: string; name?: unknown } => typeof w?.path === "string")
      .map((w) => ({ path: w.path, name: typeof w.name === "string" ? w.name : w.path }));
  } catch {
    return [];
  }
}

function writeRegistry(list: RegisteredWorkspace[]): void {
  mkdirSync(codemapHome(), { recursive: true });
  writeFileSync(registryPath(), `# Codemap workspaces on this machine, written by the app.\n${stringify({ workspaces: list }, { lineWidth: 0 })}`);
}

export function registerWorkspace(dir: string, name: string): void {
  const abs = resolve(dir);
  const list = listWorkspaces().filter((w) => resolve(w.path) !== abs);
  writeRegistry([...list, { path: abs, name }]);
}

export function unregisterWorkspace(dir: string): void {
  const abs = resolve(dir);
  writeRegistry(listWorkspaces().filter((w) => resolve(w.path) !== abs));
}

/**
 * The registered workspaces that include the repo at `root`: by its checkout path, or by one of its git
 * remotes matching a repo's URL. How a session inside a repo finds its workspaces (spec §8).
 */
export function workspacesForRepo(root: string): (RegisteredWorkspace & { repoId: string })[] {
  const abs = resolve(root);
  const remotes = repoRemotes(abs);
  const out: (RegisteredWorkspace & { repoId: string })[] = [];
  for (const reg of listWorkspaces()) {
    if (!existsSync(join(reg.path, WORKSPACE_FILE))) continue;
    const ws = readWorkspace(reg.path);
    const hit = ws.repos.find((r) => (r.path && expandPath(r.path, ws.dir) === abs) || (r.repo && remotes.includes(normalizeRepoUrl(r.repo))));
    if (hit) out.push({ ...reg, repoId: hit.id });
  }
  return out;
}
