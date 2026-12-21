// The assembled system view (docs/specs/multi-repo.md §4): this repo's analysis, with the other repos of a
// workspace joined in from their own maps. Each other repo is a codebase; its components come in as
// `<codebase>:<id>`, the same form a line to them takes, marked `foreign` and read-only. Lines between repos
// are matched by repo URL, so each map may call the others whatever it likes. Nothing here is written or
// checked: each repo's checks stay its own.
import { resolve } from "node:path";
import type { Analysis } from "./analyze.js";
import { isExternalComponent, normalizeRepoUrl, remoteTarget, repoRemotes } from "./codebases.js";
import { containerModel } from "./containers.js";
import type { Codebase, CodebaseWorkspaceInfo, CodeMap, Component, Line, Port } from "./types.js";
import type { AssembledRepo, AssembledWorkspace } from "./workspace.js";

/** The workspace an analysis was joined with, for the editor's Settings → Repos and labels. */
export interface WorkspaceSummary {
  dir: string;
  name: string;
  /** The workspace's ID for the repo this analysis is of, if the workspace lists it. */
  home?: string;
  repos: {
    id: string;
    name: string;
    repo?: string;
    path?: string;
    mine?: boolean;
    status: AssembledRepo["status"];
    version?: string;
    fetchedAt?: number;
    /** Where its map is read from. */
    root?: string;
    /** The codebase ID it's shown under in this view; undefined for this repo. */
    codebase?: string;
  }[];
  /**
   * Components this repo's map keeps as labels for a codebase whose repo now has a map of its own, checked out
   * here: they can move into it (spec §11). Codebase ID → top-level component IDs.
   */
  movable: Record<string, string[]>;
  /** Problems with the workspace file and its repos. */
  messages: string[];
}

function info(r: AssembledRepo, viewOnly: boolean): CodebaseWorkspaceInfo {
  return {
    repoId: r.id,
    status: r.status,
    ...(r.version ? { version: r.version.label } : {}),
    ...(r.version?.fetchedAt ? { fetchedAt: r.version.fetchedAt } : {}),
    ...(r.mine !== undefined ? { mine: r.mine } : {}),
    ...(r.root ? { root: r.root } : {}),
    ...(viewOnly ? { viewOnly: true } : {}),
  };
}

/** Join a workspace's other repos into `analysis`. Returns a new analysis; the input is left as it was. */
export function joinWorkspace(analysis: Analysis, assembled: AssembledWorkspace): Analysis & { workspace: WorkspaceSummary } {
  const homeRoot = resolve(analysis.root);
  const homeUrls = new Set(repoRemotes(homeRoot));
  const isHome = (r: AssembledRepo) => (r.root !== undefined && r.status === "checked-out" && resolve(r.root) === homeRoot) || (r.key !== undefined && homeUrls.has(r.key));
  const home = assembled.repos.find(isHome);

  const codebases: Codebase[] = analysis.map.codebases.map((c) => ({ ...c }));
  const urlOf = (c: Codebase) => (c.repo ? normalizeRepoUrl(c.repo) : undefined);
  // Normalized URL (or path, for a repo with no URL) → the codebase ID it's shown under here.
  const shownAs = new Map<string, string>();
  for (const c of codebases) {
    const u = urlOf(c);
    if (u && !c.home) shownAs.set(u, c.id);
  }
  const taken = new Set(codebases.map((c) => c.id));
  const cbOf = new Map<string, string>(); // workspace repo ID → codebase ID
  for (const r of assembled.repos) {
    if (r === home) continue;
    const declared = codebases.find((c) => !c.home && ((r.key && urlOf(c) === r.key) || (r.root && c.resolvedPath && resolve(c.resolvedPath) === resolve(r.root))));
    if (declared) {
      declared.workspace = info(r, false);
      cbOf.set(r.id, declared.id);
      if (r.key) shownAs.set(r.key, declared.id);
      continue;
    }
    let id = r.id;
    for (let n = 2; taken.has(id) || id === "."; n++) id = `${r.id}-${n}`;
    taken.add(id);
    codebases.push({ id, name: r.name, ...(r.repo ? { repo: r.repo } : {}), home: false, workspace: info(r, true) });
    cbOf.set(r.id, id);
    if (r.key) shownAs.set(r.key, id);
  }

  const homeIds = new Set(analysis.map.components.map((c) => c.id));
  const components: Component[] = [...analysis.map.components];
  const lines: Line[] = [...analysis.map.lines];
  const ports: Port[] = [...analysis.map.ports];

  for (const r of assembled.repos) {
    const cb = cbOf.get(r.id);
    const theirs = r.loaded?.map;
    if (!cb || !theirs || !r.root) continue;
    const version = r.version?.label ?? r.status;
    const prefix = (id: string) => `${cb}:${id}`;
    /** One of their codebases → the ID it has in this view: bare for this repo, `<codebase>:` for another. */
    const resolveCodebase = (theirCb: string): ((id: string) => string | undefined) | undefined => {
      const c = theirs.codebases.find((x) => x.id === theirCb);
      if (!c) return undefined;
      if (c.home) return (id) => prefix(id);
      const u = urlOf(c);
      if ((u && homeUrls.has(u)) || (c.resolvedPath && resolve(c.resolvedPath) === homeRoot)) return (id) => (homeIds.has(id) ? id : undefined);
      const other = u ? shownAs.get(u) : undefined;
      return other ? (id) => `${other}:${id}` : undefined;
    };
    const byId = new Map(theirs.components.map((c) => [c.id, c]));
    const label = (c: Component) => isExternalComponent(theirs, c);
    const target = (to: string): string | undefined => {
      const remote = remoteTarget(to);
      if (remote) return resolveCodebase(remote.codebase)?.(remote.id);
      const t = byId.get(to);
      if (!t) return undefined;
      // A label they keep for a component in another repo: point at that repo's real one.
      if (label(t) && t.codebase) return resolveCodebase(t.codebase)?.(t.id);
      return prefix(to);
    };
    for (const c of theirs.components) {
      if (label(c)) continue;
      const id = prefix(c.id);
      const own = c.ports.map((p) => ({ ...p, component: id }));
      components.push({
        ...c,
        id,
        ...(c.parent ? { parent: prefix(c.parent) } : {}),
        codebase: cb,
        ports: own,
        lines: [],
        foreign: { codebase: cb, id: c.id, root: r.root, version, ...(r.status === "planned" ? { planned: true } : {}) },
      });
      ports.push(...own);
    }
    for (const l of theirs.lines) {
      const from = byId.get(l.from);
      const to = target(l.to);
      if (!from || label(from) || !to) continue;
      const line: Line = { ...l, from: prefix(l.from), to };
      lines.push(line);
      components.find((c) => c.id === line.from)?.lines.push(line);
    }
  }

  const map: CodeMap = { ...analysis.map, codebases, components, lines, ports };
  const { containers, containerLines, containerOf } = containerModel({
    map,
    filesByComponent: analysis.filesByComponent,
    observed: analysis.observed,
    externalUses: analysis.externalUses ?? [],
    findings: analysis.findings,
  });

  const movable: Record<string, string[]> = {};
  for (const c of codebases) {
    if (c.home || c.workspace?.viewOnly || c.workspace?.status !== "checked-out") continue;
    const labels = analysis.map.components.filter((b) => !b.parent && b.codebase === c.id).map((b) => b.id);
    if (labels.length) movable[c.id] = labels;
  }

  const workspace: WorkspaceSummary = {
    dir: assembled.workspace.dir,
    name: assembled.workspace.name,
    ...(home ? { home: home.id } : {}),
    repos: assembled.repos.map((r) => ({
      id: r.id,
      name: r.name,
      ...(r.repo ? { repo: r.repo } : {}),
      ...(r.path ? { path: r.path } : {}),
      ...(r.mine !== undefined ? { mine: r.mine } : {}),
      status: r.status,
      ...(r.version ? { version: r.version.label } : {}),
      ...(r.version?.fetchedAt ? { fetchedAt: r.version.fetchedAt } : {}),
      ...(r.root ? { root: r.root } : {}),
      ...(cbOf.has(r.id) ? { codebase: cbOf.get(r.id) } : {}),
    })),
    movable,
    messages: assembled.findings.map((f) => f.message),
  };

  return { ...analysis, map, containers, containerLines, containerOf, workspace };
}
