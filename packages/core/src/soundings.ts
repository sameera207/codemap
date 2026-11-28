import type { DescribeOutput, Edge } from "@portolan/contract";
import { loadChart } from "./chart.js";
import { loadConfig, STATE_DIR } from "./config.js";
import { listRepoFiles } from "./files.js";
import { isAncestor, related, resolveOwnership } from "./ownership.js";
import { Pilot, resolvePilot } from "./pilots.js";
import { mermaidFindings, renderChart } from "./render.js";
import type { Box, Chart, Config, Finding } from "./types.js";

/** An actual dependency between two boxes, aggregated from pilot edges. */
export interface ObservedLine {
  from: string;
  to: string;
  /** Number of references (drawn as line thickness). */
  count: number;
  /** True when a rhumb line allows it. */
  declared: boolean;
  refs: { from: string; to: string; line: number; kind: Edge["kind"] }[];
}

export interface PilotStatus {
  name: string;
  source?: string;
  describe?: DescribeOutput;
  error?: string;
}

export interface Analysis {
  root: string;
  config: Config;
  chart: Chart;
  filesByBox: Record<string, string[]>;
  uncharted: string[];
  edges: Edge[];
  observed: ObservedLine[];
  findings: Finding[];
  pilots: PilotStatus[];
  /** Files the check was scoped to (`--changed` / `--files`); undefined for a full check. */
  scope?: string[];
  durationMs: number;
}

export interface AnalyzeOptions {
  /** Limit reference checks to these repo-relative files. */
  files?: string[];
  strict?: boolean;
}

function lineAllows(chart: Chart, from: string, to: string): boolean {
  return chart.lines.some(
    (l) => (l.from === from || isAncestor(l.from, from)) && (l.to === to || isAncestor(l.to, to)),
  );
}

function externalPackages(box: Box): string[] {
  const p = box.extra.packages;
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
): Promise<{ edges: Edge[]; pilots: PilotStatus[] }> {
  const edges: Edge[] = [];
  const pilots: PilotStatus[] = [];
  for (const ref of config.pilots) {
    const resolved = resolvePilot(root, ref);
    if (!resolved) {
      const error = `pilot ${ref.name}${ref.range ? `@${ref.range}` : ""} is not installed`;
      pilots.push({ name: ref.name, error });
      findings.push({ check: "pilot", severity: "warning", message: `${error}; reference checks for it were skipped` });
      continue;
    }
    const pilot = new Pilot(resolved, root);
    const status: PilotStatus = { name: ref.name, source: resolved.source };
    pilots.push(status);
    try {
      status.describe = await pilot.describe();
      if (!status.describe.commands.includes("edges")) continue;
      let files = scope;
      if (files && status.describe.extensions) {
        const exts = status.describe.extensions;
        files = files.filter((f) => exts.some((e) => f.endsWith(e)));
      }
      if (files && files.length === 0) continue;
      edges.push(...(await pilot.edges(files)));
    } catch (e) {
      status.error = (e as Error).message;
      findings.push({ check: "pilot", severity: "error", message: status.error });
    }
  }
  if (config.pilots.length === 0) {
    findings.push({ check: "skipped", severity: "warning", message: "no pilots configured in .portolan/config.yaml; boundary checks skipped" });
  } else if (!pilots.some((p) => p.describe?.commands.includes("edges"))) {
    findings.push({ check: "skipped", severity: "warning", message: "no pilot serves `edges`; boundary checks skipped" });
  }
  return { edges, pilots };
}

/**
 * Soundings (SPEC §7): load the chart, resolve ownership, ask pilots for references and compare.
 * Deterministic: same verdict for a human, an agent and CI.
 */
export async function analyze(root: string, opts: AnalyzeOptions = {}): Promise<Analysis> {
  const started = Date.now();
  const config = loadConfig(root);
  const { chart, findings } = loadChart(root, config.chartRoot);

  // A chart or config change can affect every file, so it forces a full check.
  let scope = opts.files;
  if (scope?.some((f) => f.startsWith(config.chartRoot + "/") || f.startsWith(STATE_DIR + "/"))) scope = undefined;
  const inScope = scope ? new Set(scope) : undefined;

  const files = listRepoFiles(root);
  const ownership = resolveOwnership(chart, files, config);
  for (const f of ownership.findings) {
    if (!inScope) findings.push(f);
    else if ((f.check === "overlap" || f.check === "uncharted") && f.file && inScope.has(f.file)) findings.push(f);
  }

  const { edges, pilots } = await collectEdges(root, config, scope, findings);
  const byId = new Map(chart.boxes.map((b) => [b.id, b]));
  const observed = new Map<string, ObservedLine>();
  const externals = chart.boxes.filter((b) => b.kind === "external");

  for (const e of edges) {
    const fromBox = ownership.owner.get(e.from);
    if (!fromBox) continue;

    if (e.kind === "package" && e.package) {
      for (const ext of externals) {
        const adapter = typeof ext.extra.adapter === "string" ? ext.extra.adapter : undefined;
        if (!externalPackages(ext).some((p) => packageMatches(e.package!, p))) continue;
        if (related(fromBox, ext.id) || (adapter && related(fromBox, adapter))) continue;
        findings.push({
          check: "external",
          severity: "error",
          file: e.from,
          line: e.line,
          box: fromBox,
          target: ext.id,
          message: `${e.from}:${e.line} imports ${e.package}, which only ${adapter ?? ext.id} may use (${ext.id})`,
        });
      }
      continue;
    }

    const toBox = e.to ? ownership.owner.get(e.to) : undefined;
    if (!toBox || related(fromBox, toBox)) continue;
    const target = byId.get(toBox)!;
    const declared = target.kind === "library" || lineAllows(chart, fromBox, toBox);

    const key = `${fromBox}\0${toBox}`;
    const o = observed.get(key) ?? { from: fromBox, to: toBox, count: 0, declared, refs: [] };
    o.count++;
    o.refs.push({ from: e.from, to: e.to!, line: e.line, kind: e.kind });
    observed.set(key, o);

    if (byId.get(fromBox)!.kind === "library" && target.kind === "component") {
      findings.push({
        check: "library",
        severity: "error",
        file: e.from,
        line: e.line,
        box: fromBox,
        target: toBox,
        message: `${e.from}:${e.line} references ${e.to}: library ${fromBox} may not depend on component ${toBox}`,
      });
    } else if (!declared) {
      findings.push({
        check: "boundary",
        severity: "error",
        file: e.from,
        line: e.line,
        box: fromBox,
        target: toBox,
        message: `${e.from}:${e.line} references ${e.to}, but there is no rhumb line ${fromBox} → ${toBox}`,
      });
    }
  }

  findings.push(...mermaidFindings(renderChart(root, chart)));

  if (opts.strict ?? config.strict) {
    for (const f of findings) {
      const dragons = f.box ? byId.get(f.box)?.dragons : false;
      if (f.severity === "warning" && !dragons) f.severity = "error";
    }
  }

  return {
    root,
    config,
    chart,
    filesByBox: Object.fromEntries(ownership.filesByBox),
    uncharted: ownership.uncharted,
    edges,
    observed: [...observed.values()].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to)),
    findings,
    pilots,
    scope,
    durationMs: Date.now() - started,
  };
}

/** Which box owns `file`, if any. */
export function whichBox(analysis: Analysis, file: string): string | undefined {
  for (const [box, files] of Object.entries(analysis.filesByBox)) if (files.includes(file)) return box;
  return undefined;
}
