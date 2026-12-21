// Migration from the hub (docs/specs/multi-repo.md §11): a map that keeps label components for another
// codebase (`codebase: billing`) can move them into that repo's own map once it has one, checked out here.
// They're written there (without `codebase:`), removed here, and lines between the two repos are re-pointed
// to `<codebase>:<id>` on both sides. The target repo gets this repo declared as a codebase if it needs it.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { isMap, isScalar, isSeq, parseDocument } from "yaml";
import { normalizeRepoUrl, remoteTarget, repoRemotes, saveCodebase } from "./codebases.js";
import { loadConfig, STATE_DIR } from "./config.js";
import { loadMap } from "./map.js";
import { renderMap, writeRendered } from "./render.js";
import type { CodeMap } from "./types.js";

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

export interface MovePlan {
  codebase: string;
  /** Where the codebase is checked out. */
  target: string;
  /** Top-level label components that move (their nested components go with them). */
  components: string[];
  /** Lines from this repo's components to them, re-pointed to `<codebase>:<id>`. */
  linesHere: number;
  /** Lines from them to this repo's components, re-pointed in the target to `<this repo>:<id>`. */
  linesBack: number;
  /** Lines from them to anything else (other codebases' labels): dropped, listed here. */
  dropped: string[];
}

function editFrontmatter(path: string, edit: (doc: ReturnType<typeof parseDocument>) => void): void {
  const text = readFileSync(path, "utf8");
  const m = FRONTMATTER.exec(text);
  if (!m) return;
  const doc = parseDocument(m[1]);
  edit(doc);
  writeFileSync(path, `---\n${doc.toString({ lineWidth: 0 }).trimEnd()}\n---\n${text.slice(m[0].length)}`);
}

function mdFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) out.push(...mdFiles(p));
    else if (e.endsWith(".md")) out.push(p);
  }
  return out;
}

/** Rewrite every line target in a component file's `lines`. `to` returns the new target, or null to drop it. */
function rewriteLines(path: string, to: (target: string) => string | null | undefined): void {
  editFrontmatter(path, (doc) => {
    const seq = doc.get("lines", true);
    if (!isSeq(seq)) return;
    seq.items = seq.items.filter((item) => {
      const target = isScalar(item) ? String(item.value) : isMap(item) ? String(item.get("to")) : undefined;
      if (target === undefined) return true;
      const next = to(target);
      if (next === null) return false;
      if (next && next !== target) {
        if (isScalar(item)) item.value = next;
        else if (isMap(item)) item.set("to", next);
      }
      return true;
    });
    if (!seq.items.length) doc.delete("lines");
  });
}

function labelsOf(map: CodeMap, codebase: string): string[] {
  return map.components.filter((c) => !c.parent && c.codebase === codebase).map((c) => c.id);
}

/** What moving codebase `codebase`'s label components into its own map would do; nothing changes. */
export function planMove(root: string, codebase: string): MovePlan {
  const { map } = loadMap(root, loadConfig(root).mapRoot);
  const cb = map.codebases.find((c) => c.id === codebase);
  if (!cb || cb.home) throw new Error(`${codebase} isn't another codebase in this map`);
  if (!cb.resolvedPath || !cb.found) throw new Error(`${cb.name} isn't checked out here: set where it is (local path) first`);
  if (!existsSync(join(cb.resolvedPath, STATE_DIR))) throw new Error(`${cb.name} has no Codemap map yet: set one up in it first`);
  const tops = labelsOf(map, codebase);
  if (!tops.length) throw new Error(`this map keeps no components for ${codebase}`);
  const moving = (id: string) => tops.some((t) => id === t || id.startsWith(t + "/"));
  const linesHere = map.lines.filter((l) => !moving(l.from) && moving(l.to)).length;
  const back = map.lines.filter((l) => moving(l.from) && !moving(l.to));
  const home = (id: string) => !map.components.find((c) => c.id === id)?.codebase && !remoteTarget(id);
  return {
    codebase,
    target: cb.resolvedPath,
    components: tops,
    linesHere,
    linesBack: back.filter((l) => home(l.to)).length,
    dropped: back.filter((l) => !home(l.to)).map((l) => `${l.from} → ${l.to}`),
  };
}

export interface MoveResult extends MovePlan {
  /** Files written here and in the target (absolute). */
  written: string[];
  /** The branch the target's change was written on, and whether Codemap made it. */
  branch?: string;
  createdBranch: boolean;
}

function gitOut(args: string[], cwd: string): string | undefined {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return undefined;
  }
}

/**
 * Move codebase `codebase`'s label components from this map into that repo's own map (see `planMove`). When the
 * target's working tree is clean, its part goes on a new branch `codemap/from-<this repo>`.
 */
export function moveToRepo(root: string, codebase: string): MoveResult {
  const plan = planMove(root, codebase);
  const config = loadConfig(root);
  const { map } = loadMap(root, config.mapRoot);
  const target = plan.target;
  const tConfig = loadConfig(target);
  const tMap = loadMap(target, tConfig.mapRoot).map;
  const clash = plan.components.filter((id) => tMap.components.some((c) => c.id === id));
  if (clash.length) throw new Error(`${codebase}'s own map already has ${clash.join(", ")}: remove or rename them there (or here) first`);

  // How the target names this repo: a codebase it already declares, else one declared now.
  const urls = repoRemotes(root);
  let homeId = tMap.codebases.find((c) => !c.home && ((c.repo && urls.includes(normalizeRepoUrl(c.repo))) || (c.resolvedPath && resolve(c.resolvedPath) === resolve(root))))?.id;
  const written: string[] = [];
  const back = map.lines.filter((l) => plan.components.some((t) => l.from === t || l.from.startsWith(t + "/")) && !plan.components.some((t) => l.to === t || l.to.startsWith(t + "/")));
  const needsHome = back.some((l) => !map.components.find((c) => c.id === l.to)?.codebase && !remoteTarget(l.to));

  let branch = gitOut(["rev-parse", "--abbrev-ref", "HEAD"], target);
  let createdBranch = false;
  if (!(gitOut(["status", "--porcelain"], target) ?? "x").length && gitOut(["rev-parse", "--verify", "HEAD"], target)) {
    const name = `codemap/from-${(map.systemLabel || "map").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
    if (gitOut(["switch", "-c", name], target) !== undefined) {
      branch = name;
      createdBranch = true;
    }
  }

  if (needsHome && !homeId) {
    homeId = (map.systemLabel || "main").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "main";
    for (let n = 2; tMap.codebases.some((c) => c.id === homeId); n++) homeId = `${homeId.replace(/-\d+$/, "")}-${n}`;
    const url = gitOut(["remote", "get-url", "origin"], root);
    written.push(...saveCodebase(target, { id: homeId, name: map.systemLabel || homeId, ...(url ? { repo: url } : {}), localPath: root }).map((f) => join(target, f)));
  }

  const moving = (id: string) => plan.components.some((t) => id === t || id.startsWith(t + "/"));
  for (const id of plan.components) {
    const from = join(root, config.mapRoot, id);
    const to = join(target, tConfig.mapRoot, id);
    cpSync(from, to, { recursive: true });
    for (const file of mdFiles(to)) {
      editFrontmatter(file, (doc) => doc.delete("codebase"));
      rewriteLines(file, (t) => (moving(t) ? t : !map.components.find((c) => c.id === t)?.codebase && !remoteTarget(t) ? `${homeId}:${t}` : null));
      written.push(file);
    }
    rmSync(from, { recursive: true, force: true });
  }
  // Lines here to what moved now name it in its own repo.
  for (const c of map.components) {
    if (moving(c.id) || !c.lines.some((l) => moving(l.to))) continue;
    const file = join(root, c.file);
    rewriteLines(file, (t) => (moving(t) ? `${codebase}:${t}` : t));
    written.push(file);
  }
  written.push(...writeRendered(root, renderMap(root, loadMap(root, config.mapRoot).map)).map((f) => join(root, f)));
  written.push(...writeRendered(target, renderMap(target, loadMap(target, tConfig.mapRoot).map)).map((f) => join(target, f)));
  return { ...plan, written: [...new Set(written)].map((f) => posix.normalize(f.split("\\").join("/"))), ...(branch && branch !== "HEAD" ? { branch } : {}), createdBranch };
}
