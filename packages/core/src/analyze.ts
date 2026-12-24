import type { DescribeOutput, Edge } from "@codemap/contract";
import { loadMap } from "./map.js";
import { loadConfig, STATE_DIR } from "./config.js";
import { listRepoFiles } from "./files.js";
import { isAncestor, related, resolveOwnership } from "./ownership.js";
import { nestingFindings, parentLine } from "./nesting.js";
import { Adapter, resolveAdapter } from "./adapters.js";
import { mermaidFindings, renderMap } from "./render.js";
import { containerModel, containerSkeleton, ungroupedFindings, type Container, type ContainerLine } from "./containers.js";
import { callerFindings, crossRepoFindings, crossRepoLines, type CrossRepoLine } from "./crossrepo.js";
import type { WorkspaceSummary } from "./system.js";
import type { Component, CodeMap, Config, Finding } from "./types.js";

/** An actual dependency between two components, aggregated from adapter edges. */
export interface ObservedLine {
  from: string;
  to: string;
  /** Number of references (drawn as line thickness). */
  count: number;
  /** True when a line allows it. */
  declared: boolean;
  refs: { from: string; to: string; line?: number; kind: Edge["kind"] }[];
}

export interface AdapterStatus {
  name: string;
  source?: string;
  describe?: DescribeOutput;
  error?: string;
}

export interface Analysis {
  root: string;
  config: Config;
  map: CodeMap;
  filesByComponent: Record<string, string[]>;
  unmapped: string[];
  edges: Edge[];
  observed: ObservedLine[];
  findings: Finding[];
  adapters: AdapterStatus[];
  /** Files the check was scoped to (`--changed` / `--files`); undefined for a full check. */
  scope?: string[];
  /** L2 containers (C4 levels spec): codebases, virtual containers and Ungrouped boxes. */
  containers: Container[];
  /** L3 lines rolled up between L2 nodes (containers, and top-level databases, queues and externals). */
  containerLines: ContainerLine[];
  /** Component ID → the L2 node it's drawn in. Use `levelOf(analysis, id)` for a node's level. */
  containerOf: Record<string, string>;
  /** Allowed package imports of external components, which `observed` leaves out. */
  externalUses?: { from: string; to: string; count: number }[];
  /** Each line to another repo's component, compared with what this repo recorded about it (spec §4.1). */
  crossRepo: CrossRepoLine[];
  /** Set when other repos of a workspace are joined into this view (`joinWorkspace`). */
  workspace?: WorkspaceSummary;
  durationMs: number;
}

export interface AnalyzeOptions {
  /** Limit reference checks to these repo-relative files. */
  files?: string[];
  strict?: boolean;
  /** Fetch the maps of other repos this one links to before checking those lines (`codemap check --fetch`). */
  fetch?: boolean;
  /**
   * The code was just edited and may not be built (hooks, `--changed` without a base): leave out adapters that read
   * compiled output, which would report on the last build instead.
   */
  unbuilt?: boolean;
}

/** Where a reference is: `file:line`, or just the file when the adapter's tool doesn't report lines. */
export function edgeAt(e: Pick<Edge, "from" | "line">): string {
  return e.line ? `${e.from}:${e.line}` : e.from;
}

function lineAllows(map: CodeMap, from: string, to: string): boolean {
  return map.lines.some(
    (l) => (l.from === from || isAncestor(l.from, from)) && (l.to === to || isAncestor(l.to, to)),
  );
}

function externalPackages(component: Component): string[] {
  const p = component.extra.packages;
  if (Array.isArray(p)) return p.map(String);
  if (typeof p === "object" && p !== null) return Object.values(p).flatMap((v) => (Array.isArray(v) ? v.map(String) : []));
  return [];
}

function packageMatches(pkg: string, name: string): boolean {
  return pkg === name || pkg.startsWith(name + "/");
}

async function collectEdges(
  root: string,
  config: Config,
  scope: string[] | undefined,
  findings: Finding[],
  unbuilt: boolean,
): Promise<{ edges: Edge[]; adapters: AdapterStatus[]; unbuiltSkips: string[] }> {
  const edges: Edge[] = [];
  const adapters: AdapterStatus[] = [];
  const unbuiltSkips: string[] = [];
  for (const ref of config.adapters) {
    const resolved = resolveAdapter(root, ref);
    if (!resolved) {
      const error = `adapter ${ref.name}${ref.range ? `@${ref.range}` : ""} is not installed`;
      adapters.push({ name: ref.name, error });
      findings.push({ check: "adapter", severity: "warning", message: `${error}, so references it reports weren't checked; run \`codemap adapters install\`` });
      continue;
    }
    const adapter = new Adapter(resolved, root);
    const status: AdapterStatus = { name: ref.name, source: resolved.source };
    adapters.push(status);
    try {
      status.describe = await adapter.describe();
      if (!status.describe.commands.includes("edges")) continue;
      let files = scope;
      if (files && status.describe.extensions) {
        const exts = status.describe.extensions;
        files = files.filter((f) => exts.some((e) => f.endsWith(e)));
      }
      if (files && files.length === 0) continue;
      if (unbuilt && status.describe.needsBuild) {
        unbuiltSkips.push(ref.name);
        continue;
      }
      edges.push(...(await adapter.edges(files)));
    } catch (e) {
      status.error = (e as Error).message;
      findings.push({ check: "adapter", severity: "error", message: status.error });
    }
  }
  if (config.adapters.length === 0) {
    findings.push({ check: "skipped", severity: "warning", message: "no adapters configured in .codemap/config.yaml; boundary checks skipped" });
  } else if (!adapters.some((p) => p.describe?.commands.includes("edges"))) {
    findings.push({ check: "skipped", severity: "warning", message: "no adapter serves `edges`; boundary checks skipped" });
  }
  return { edges, adapters, unbuiltSkips };
}

/**
 * Checks (SPEC §7): load the map, resolve ownership, ask adapters for references and compare.
 * Deterministic: same verdict for a human, an agent and CI.
 */
export async function analyze(root: string, opts: AnalyzeOptions = {}): Promise<Analysis> {
  const started = Date.now();
  const config = loadConfig(root);
  const { map, findings } = loadMap(root, config.mapRoot);

  // A map or config change can affect every file, so it forces a full check.
  let scope = opts.files;
  if (scope?.some((f) => f.startsWith(config.mapRoot + "/") || f.startsWith(STATE_DIR + "/"))) scope = undefined;
  const inScope = scope ? new Set(scope) : undefined;

  const files = listRepoFiles(root);
  const ownership = resolveOwnership(map, files, config);
  for (const f of ownership.findings) {
    if (!inScope) findings.push(f);
    else if ((f.check === "overlap" || f.check === "unmapped") && f.file && inScope.has(f.file)) findings.push(f);
  }

  findings.push(...nestingFindings(map));

  const { edges, adapters, unbuiltSkips } = await collectEdges(root, config, scope, findings, opts.unbuilt ?? false);
  const byId = new Map(map.components.map((b) => [b.id, b]));
  const observed = new Map<string, ObservedLine>();
  const externals = map.components.filter((b) => b.kind === "external");
  const externalUses = new Map<string, { from: string; to: string; count: number }>();

  for (const e of edges) {
    const fromComponent = ownership.owner.get(e.from);
    if (!fromComponent) continue;

    if (e.kind === "package" && e.package) {
      for (const ext of externals) {
        const adapter = typeof ext.extra.adapter === "string" ? ext.extra.adapter : undefined;
        if (!externalPackages(ext).some((p) => packageMatches(e.package!, p))) continue;
        if (related(fromComponent, ext.id)) continue;
        if (adapter && related(fromComponent, adapter)) {
          const key = `${fromComponent}\0${ext.id}`;
          const u = externalUses.get(key) ?? { from: fromComponent, to: ext.id, count: 0 };
          u.count++;
          externalUses.set(key, u);
          continue;
        }
        findings.push({
          check: "external",
          severity: "error",
          file: e.from,
          line: e.line || undefined,
          component: fromComponent,
          target: ext.id,
          message: `${edgeAt(e)} imports ${e.package}, which only ${adapter ?? ext.id} may use (${ext.id})`,
        });
      }
      continue;
    }

    const toComponent = e.to ? ownership.owner.get(e.to) : undefined;
    if (!toComponent || related(fromComponent, toComponent)) continue;
    const target = byId.get(toComponent)!;
    const declared = target.kind === "library" || lineAllows(map, fromComponent, toComponent);

    const key = `${fromComponent}\0${toComponent}`;
    const o = observed.get(key) ?? { from: fromComponent, to: toComponent, count: 0, declared, refs: [] };
    o.count++;
    o.refs.push({ from: e.from, to: e.to!, line: e.line || undefined, kind: e.kind });
    observed.set(key, o);

    if (byId.get(fromComponent)!.kind === "library" && target.kind === "module") {
      findings.push({
        check: "library",
        severity: "error",
        file: e.from,
        line: e.line || undefined,
        component: fromComponent,
        target: toComponent,
        message: `${edgeAt(e)} references ${e.to}: library ${fromComponent} may not depend on module ${toComponent}`,
      });
    } else if (!declared) {
      // Nested components link through their parents (D26), so name the line to draw at that level.
      const want = parentLine(map.components, fromComponent, toComponent) ?? { from: fromComponent, to: toComponent };
      findings.push({
        check: "boundary",
        severity: "error",
        file: e.from,
        line: e.line || undefined,
        component: fromComponent,
        target: toComponent,
        message: `${edgeAt(e)} references ${e.to}, but there is no line ${want.from} → ${want.to}`,
      });
    }
  }

  // A reference across a container boundary names the two containers first, then the component detail.
  const skeleton = containerSkeleton(map);
  const label = new Map(skeleton.containers.map((c) => [c.id, c.label]));
  for (const f of findings) {
    if ((f.check !== "boundary" && f.check !== "library") || !f.component || !f.target) continue;
    const from = skeleton.containerOf[f.component];
    const to = skeleton.containerOf[f.target];
    const virtual = (id: string) => skeleton.containers.find((c) => c.id === id)?.virtual;
    if (!from || !to || from === to || !virtual(from) || !virtual(to)) continue;
    f.fromContainer = from;
    f.toContainer = to;
    f.message = `${label.get(from)} reaches into ${label.get(to)}: ${f.message}`;
  }
  if (config.checks["container-ungrouped"] && !inScope) findings.push(...ungroupedFindings(map, skeleton.containers));

  findings.push(...mermaidFindings(renderMap(root, map)));

  if (opts.strict ?? config.strict) {
    for (const f of findings) {
      const dragons = f.component ? byId.get(f.component)?.dragons : false;
      if (f.severity === "warning" && !dragons) f.severity = "error";
    }
  }

  // After the strict pass: nobody can fix this by editing, so it never fails an edit-time check.
  for (const name of unbuiltSkips) {
    findings.push({
      check: "skipped",
      severity: "warning",
      message: `adapter ${name} reads compiled code, which may be older than these edits, so its references weren't checked; build, then run \`codemap check\``,
    });
  }

  // After the strict pass: findings about another repo choose their own severity (spec §4.1).
  const crossRepo = crossRepoLines(root, map, { fetch: opts.fetch });
  findings.push(...crossRepoFindings(map, crossRepo, opts.strict ?? config.strict));
  if (!inScope) findings.push(...callerFindings(root, map));

  const { containers, containerLines, containerOf } = containerModel({ map, filesByComponent: Object.fromEntries(ownership.filesByComponent), observed: [...observed.values()], externalUses: [...externalUses.values()], findings });

  return {
    root,
    config,
    map,
    filesByComponent: Object.fromEntries(ownership.filesByComponent),
    unmapped: ownership.unmapped,
    edges,
    observed: [...observed.values()].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to)),
    findings,
    adapters,
    scope,
    containers,
    containerLines,
    containerOf,
    crossRepo,
    externalUses: [...externalUses.values()],
    durationMs: Date.now() - started,
  };
}

/** Which component owns `file`, if any. */
export function whichComponent(analysis: Analysis, file: string): string | undefined {
  for (const [component, files] of Object.entries(analysis.filesByComponent)) if (files.includes(file)) return component;
  return undefined;
}
