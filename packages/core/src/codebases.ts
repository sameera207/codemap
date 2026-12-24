// Codebases (SPEC §5.1.2): the repos a map's components live in. Declared in `system.md` (id, name, git
// URL; shared with the map) and located per machine in `.codemap/local.yaml` (gitignored). Components
// name one with `codebase:`; nested components inherit their parent's. Components in another codebase are
// labels for now: their covers point into that repo, so checks here leave them alone.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, posix, relative, resolve } from "node:path";
import { isMap, isSeq, parse as parseYaml, parseDocument, stringify, YAMLMap, YAMLSeq } from "yaml";
import { CONFIG_FILE, hasStateDir, STATE_DIR, loadConfig } from "./config.js";
import { isCodemapHome } from "./home.js";
import { loadMap } from "./map.js";
import { renderMap, writeRendered } from "./render.js";
import { splitFrontmatter } from "./markdown.js";
import type { Component, Codebase, CodeMap, Finding } from "./types.js";

export const LOCAL_FILE = `${STATE_DIR}/local.yaml`;
const ID = /^[a-z0-9][a-z0-9_-]*$/;
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/** `git@github.com:a/b.git`, `https://github.com/a/b`, `ssh://git@github.com/a/b.git` → `github.com/a/b`. */
export function normalizeRepoUrl(url: string): string {
  return url
    .trim()
    .replace(/^[a-z+]+:\/\//i, "")
    .replace(/^[^@/]+@/, "")
    .replace(/^([^/:]+):(?!\d)/, "$1/")
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .toLowerCase();
}

const remotes = new Map<string, string[]>();

/** This repo's git remote URLs, normalized (cached per root). */
export function repoRemotes(root: string): string[] {
  let urls = remotes.get(root);
  if (!urls) {
    try {
      urls = execFileSync("git", ["remote", "-v"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
        .split("\n")
        .map((l) => l.split(/\s+/)[1])
        .filter(Boolean)
        .map(normalizeRepoUrl);
    } catch {
      urls = [];
    }
    remotes.set(root, urls);
  }
  return urls;
}

/** Local checkout paths from `.codemap/local.yaml`: `{ codebases: { <id>: <path> } }`. */
export function readLocalPaths(root: string): Record<string, string> {
  const path = join(root, LOCAL_FILE);
  if (!existsSync(path)) return {};
  try {
    const raw = parseYaml(readFileSync(path, "utf8")) as { codebases?: unknown } | null;
    const cb = raw?.codebases;
    if (typeof cb !== "object" || cb === null || Array.isArray(cb)) return {};
    return Object.fromEntries(Object.entries(cb).filter(([, v]) => typeof v === "string") as [string, string][]);
  } catch {
    return {};
  }
}

/** Parse `codebases` from system.md frontmatter, adding where each is checked out here. */
export function parseCodebases(root: string, raw: unknown, file: string, findings: Finding[]): Codebase[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    findings.push({ check: "parse", severity: "error", file, message: "`codebases` must be a list" });
    return [];
  }
  const local = readLocalPaths(root);
  const out: Codebase[] = [];
  for (const entry of raw) {
    const e = (typeof entry === "object" && entry !== null ? entry : {}) as Record<string, unknown>;
    if (typeof e.id !== "string" || !ID.test(e.id)) {
      findings.push({ check: "parse", severity: "error", file, message: `codebase ${JSON.stringify(entry)} needs an \`id\` of lowercase letters, digits, - and _` });
      continue;
    }
    if (out.some((c) => c.id === e.id)) {
      findings.push({ check: "map", severity: "error", file, message: `codebase ${e.id} is declared twice` });
      continue;
    }
    if (e.repo !== undefined && typeof e.repo !== "string") {
      findings.push({ check: "parse", severity: "error", file, message: `codebase ${e.id}: \`repo\` must be a git URL` });
    }
    const repo = typeof e.repo === "string" && e.repo.trim() ? e.repo.trim() : undefined;
    const localPath = local[e.id];
    const resolvedPath = localPath ? resolve(root, localPath) : undefined;
    const home = (resolvedPath !== undefined && resolvedPath === resolve(root)) || (repo !== undefined && repoRemotes(root).includes(normalizeRepoUrl(repo)));
    out.push({
      id: e.id,
      name: typeof e.name === "string" && e.name.trim() ? e.name.trim() : e.id,
      ...(repo ? { repo } : {}),
      ...(localPath ? { localPath, resolvedPath, found: existsSync(resolvedPath!), hasMap: hasStateDir(resolvedPath!) } : {}),
      home,
    });
  }
  return out;
}

/**
 * Give each component its effective codebase: its own `codebase:` at the top level, its parent's when
 * nested. Reports unknown codebases and nested components that name a different one.
 */
export function resolveComponentCodebases(components: Component[], codebases: Codebase[], declared: Map<string, string>, findings: Finding[]): void {
  const known = new Set(codebases.map((c) => c.id));
  const byId = new Map(components.map((b) => [b.id, b]));
  // Parents before children: shorter IDs first.
  for (const component of [...components].sort((a, b) => a.id.split("/").length - b.id.split("/").length)) {
    const own = declared.get(component.id);
    if (own !== undefined && !known.has(own)) {
      findings.push({ check: "map", severity: "error", file: component.file, component: component.id, message: `unknown codebase ${own}; declare it under \`codebases\` in system.md` });
    }
    const parent = component.parent ? byId.get(component.parent) : undefined;
    if (parent) {
      if (own !== undefined && own !== parent.codebase) {
        findings.push({
          check: "map",
          severity: "error",
          file: component.file,
          component: component.id,
          message: `nested component ${component.id} says codebase ${own}, but it's inside ${parent.id} (${parent.codebase ?? "this repo"}); nested components use their parent's codebase`,
        });
      }
      if (parent.codebase) component.codebase = parent.codebase;
    } else if (own !== undefined && known.has(own)) component.codebase = own;
  }
}

/**
 * A line target in another repo's own map: `<codebase>:<component>`, with the codebase as this repo's
 * `system.md` declares it (docs/specs/multi-repo.md §4).
 */
export function remoteTarget(to: string): { codebase: string; id: string } | undefined {
  const i = to.indexOf(":");
  return i > 0 ? { codebase: to.slice(0, i), id: to.slice(i + 1) } : undefined;
}

/** True when a component's code lives in another repo: checks here don't look at its covers. */
export function isExternalComponent(map: Pick<CodeMap, "codebases">, component: Pick<Component, "codebase">): boolean {
  if (!component.codebase) return false;
  return !map.codebases.find((c) => c.id === component.codebase)?.home;
}

// ---------------------------------------------------------------- editing

export interface CodebaseSpec {
  id: string;
  name: string;
  /** Git URL; empty removes it. */
  repo?: string;
  /** Where it's checked out on this machine (absolute, or relative to the repo); empty removes it. */
  localPath?: string;
}

function systemPath(root: string): string {
  return join(root, loadConfig(root).mapRoot, "system.md");
}

function editSystem(root: string, edit: (codebases: YAMLSeq) => void): void {
  const path = systemPath(root);
  const text = existsSync(path) ? readFileSync(path, "utf8") : "---\ncodemap: 1\n---\n";
  const m = FRONTMATTER.exec(text);
  if (!m) throw new Error("system.md has no frontmatter");
  const doc = parseDocument(m[1]);
  if (doc.errors.length) throw new Error(doc.errors[0].message);
  let seq = doc.get("codebases", true);
  if (!isSeq(seq)) {
    seq = new YAMLSeq();
    doc.set("codebases", seq);
  }
  edit(seq as YAMLSeq);
  if (!(seq as YAMLSeq).items.length) doc.delete("codebases");
  writeFileSync(path, `---\n${doc.toString({ lineWidth: 0 }).trimEnd()}\n---\n${text.slice(m[0].length)}`);
}

function editLocal(root: string, id: string, localPath: string | undefined): void {
  const paths = readLocalPaths(root);
  if (localPath) paths[id] = localPath;
  else if (id in paths) delete paths[id];
  else return;
  const body = Object.keys(paths).length ? stringify({ codebases: paths }, { lineWidth: 0 }) : "codebases: {}\n";
  writeFileSync(join(root, LOCAL_FILE), `# Where each codebase in the map is checked out on this machine. Not committed (see .gitignore).\n${body}`);
  ensureIgnored(root, LOCAL_FILE);
}

/** Add `line` to the repo's .gitignore if it isn't there yet. */
export function ensureIgnored(root: string, line: string): void {
  const gitignore = join(root, ".gitignore");
  const current = existsSync(gitignore) ? readFileSync(gitignore, "utf8") : "";
  if (current.split(/\r?\n/).includes(line)) return;
  writeFileSync(gitignore, `${current}${current && !current.endsWith("\n") ? "\n" : ""}${line}\n`);
}

/** Store a local path relative to the repo when it's near it (e.g. `../billing`), else absolute. */
function storedPath(root: string, p: string): string {
  const abs = resolve(root, p.trim());
  const rel = relative(root, abs);
  return !rel ? "." : rel.split(/[\\/]/).filter((s) => s === "..").length <= 2 && !isAbsolute(rel) ? posix.normalize(rel.split("\\").join("/")) : abs;
}

function declaredCodebases(root: string): { id: string; name?: string }[] {
  const path = systemPath(root);
  if (!existsSync(path)) return [];
  const raw = splitFrontmatter(readFileSync(path, "utf8")).frontmatter?.codebases;
  return Array.isArray(raw) ? raw.filter((c): c is { id: string } => typeof c?.id === "string") : [];
}

/** Why `id` can't be used for a new codebase, or undefined if it can. */
export function checkCodebaseId(root: string, id: string): string | undefined {
  if (!ID.test(id)) return "ID must be lowercase letters, digits, - and _";
  if (declaredCodebases(root).some((c) => c.id === id)) return `codebase ${id} already exists`;
  return undefined;
}

/**
 * Add a codebase, or update the one with this ID: name and repo go in system.md, the local path in
 * `.codemap/local.yaml` (gitignored, since it differs per machine). Returns the files written.
 */
export function saveCodebase(root: string, spec: CodebaseSpec): string[] {
  const id = spec.id.trim();
  const name = spec.name.trim();
  if (!ID.test(id)) throw new Error("ID must be lowercase letters, digits, - and _");
  if (!name) throw new Error("name cannot be empty");
  if (/[\r\n]/.test(name)) throw new Error("name must be a single line");
  const repo = spec.repo?.trim();
  if (repo && /\s/.test(repo)) throw new Error("repo must be a git URL without spaces");
  editSystem(root, (seq) => {
    let item = seq.items.find((i) => isMap(i) && i.get("id") === id) as YAMLMap | undefined;
    if (!item) {
      item = new YAMLMap();
      item.set("id", id);
      seq.items.push(item);
    }
    item.set("name", name);
    if (repo) item.set("repo", repo);
    else item.delete("repo");
  });
  const written = [posix.join(loadConfig(root).mapRoot, "system.md")];
  if (spec.localPath !== undefined) {
    editLocal(root, id, spec.localPath.trim() ? storedPath(root, spec.localPath) : undefined);
    written.push(LOCAL_FILE);
  }
  remotes.delete(root);
  return written;
}

/** Remove a codebase. Refuses while any component still names it. */
export function removeCodebase(root: string, id: string, components: Pick<Component, "id" | "codebase" | "parent">[]): string[] {
  const users = components.filter((b) => b.codebase === id && !b.parent).map((b) => b.id);
  if (users.length) throw new Error(`components still in ${id}: ${users.join(", ")}. Move them to another codebase first.`);
  editSystem(root, (seq) => {
    seq.items = seq.items.filter((i) => !(isMap(i) && i.get("id") === id));
  });
  editLocal(root, id, undefined);
  return [posix.join(loadConfig(root).mapRoot, "system.md")];
}

/**
 * Set up a Codemap map in `root` (what `codemap init` does): `.codemap/config.yaml` with adapters for the
 * languages it sees, the per-machine files gitignored, and the generated Mermaid rendered. Leaves an existing
 * config alone. Returns the files created or rendered, config first.
 */
export function initMap(root: string): string[] {
  if (isCodemapHome(join(root, STATE_DIR))) throw new Error(`${root} is your home folder, where Codemap itself is installed: choose the repo's own folder`);
  const written: string[] = [];
  const configPath = join(root, CONFIG_FILE);
  if (!existsSync(configPath)) {
    mkdirSync(join(root, STATE_DIR), { recursive: true });
    // Adapters for the languages the repo shows (D15).
    const signs = { node: ["package.json"], python: ["pyproject.toml", "setup.py", "setup.cfg", "requirements.txt", "Pipfile"], ruby: ["Gemfile"] };
    const adapters = Object.entries(signs).flatMap(([name, files]) => (files.some((f) => existsSync(join(root, f))) ? [`${name}@^0.1`] : []));
    writeFileSync(configPath, `codemap: 1\nmap_root: docs/arch\nadapters:\n${adapters.map((p) => `  - ${p}\n`).join("") || "  []\n"}strict: false\n`);
    written.push(CONFIG_FILE);
  }
  // Pending handoffs and per-machine codebase paths stay out of git.
  ensureIgnored(root, `${STATE_DIR}/pending/`);
  ensureIgnored(root, LOCAL_FILE);
  const config = loadConfig(root);
  written.push(...writeRendered(root, renderMap(root, loadMap(root, config.mapRoot).map)));
  return written;
}
