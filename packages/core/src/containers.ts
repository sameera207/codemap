// Containers (C4 levels spec): the L2 view of the map, worked out from it and never stored. Every codebase
// is a deployed container; a codebase with `container: true` components is instead a frame holding those
// virtual containers, plus an automatic Ungrouped box for its other top-level components. Top-level
// `database`, `queue` and `external` components are L2 nodes of their own, outside any frame.
import { isCrossCodebaseLine, isPlannedLine } from "./connect.js";
import type { CodeMap, Component, Finding } from "./types.js";

/** Kinds drawn at L2 as their own boxes when top-level, outside any codebase frame. */
export const L2_KINDS: readonly Component["kind"][] = ["database", "queue", "external"];

/** Container ID for a codebase that is one container. `.` is the repo the map lives in when system.md doesn't list it. */
export const codebaseContainerId = (codebase: string) => `codebase:${codebase}`;
/** Container ID for a carved codebase's Ungrouped box. */
export const ungroupedContainerId = (codebase: string) => `ungrouped:${codebase}`;
/** Codebase key for the repo the map lives in, when system.md doesn't list it. */
export const THIS_REPO = ".";

export interface Container {
  /** The component ID for a virtual container, `codebase:<id>` for a codebase that is one container, `ungrouped:<id>` for Ungrouped. */
  id: string;
  label: string;
  /** Codebase ID, or `.` for the repo the map lives in when system.md doesn't list it. */
  codebase: string;
  /** True for a `container: true` component and for Ungrouped; false for a codebase that is one container. */
  virtual: boolean;
  /** True for a carved codebase's automatic Ungrouped box. */
  ungrouped?: boolean;
  /** Top-level component IDs inside it (for a virtual container: its own ID). */
  components: string[];
  /** Files owned by its components, nested ones included. */
  files: number;
  errors: number;
  warnings: number;
}

export type ContainerLineStatus = "present" | "declared" | "planned" | "violation" | "cross-codebase";

/** Worst wins when a container pair has L3 lines in several states. */
const STATUS_RANK: Record<ContainerLineStatus, number> = { present: 0, "cross-codebase": 1, declared: 2, planned: 3, violation: 4 };

/** A line at L2: the roll-up of every L3 line whose two ends sit in different L2 nodes. */
export interface ContainerLine {
  /** L2 node IDs: a container, or a top-level database, queue or external component. */
  from: string;
  to: string;
  /** Sum of reference counts observed in code. */
  refs: number;
  status: ContainerLineStatus;
  /** The L3 lines behind it, with the editor's line IDs (`line:<from>-><to>:<via>`, `observed:<from>-><to>`). */
  lines: string[];
}

export interface ContainerModel {
  containers: Container[];
  containerLines: ContainerLine[];
  /** Every component ID → the L2 node it's drawn in (a container ID, or its own top-level database/queue/external). */
  containerOf: Record<string, string>;
}

interface Inputs {
  map: CodeMap;
  filesByComponent: Record<string, string[]>;
  observed: { from: string; to: string; count: number; declared: boolean }[];
  /** Allowed package imports of an external component (`from` uses `to`'s packages), which `observed` leaves out. */
  externalUses?: { from: string; to: string; count: number }[];
  findings: Finding[];
}

function topOf(byId: Map<string, Component>, c: Component): Component {
  let top = c;
  while (top.parent && byId.has(top.parent)) top = byId.get(top.parent)!;
  return top;
}

/** Codebase key of a component: its codebase, the listed home codebase, or `.`. */
function codebaseKey(map: CodeMap, c: Pick<Component, "codebase">): string {
  return c.codebase ?? map.codebases.find((cb) => cb.home)?.id ?? THIS_REPO;
}

/** Which L2 node each component is drawn in, and the containers themselves (without counts). */
export function containerSkeleton(map: CodeMap): { containers: Container[]; containerOf: Record<string, string> } {
  const byId = new Map(map.components.map((c) => [c.id, c]));
  const tops = map.components.filter((c) => !c.parent);
  const isVirtual = (c: Component) => !!c.container && !c.parent && c.kind === "module";
  const carved = new Set(tops.filter(isVirtual).map((c) => codebaseKey(map, c)));

  // The repo the map lives in counts even when system.md doesn't list it; listed codebases follow in order.
  const keys = [...(map.codebases.some((cb) => cb.home) ? [] : [THIS_REPO]), ...map.codebases.map((cb) => cb.id)];
  const nameOf = (key: string) => (key === THIS_REPO ? map.systemLabel : (map.codebases.find((cb) => cb.id === key)?.name ?? key));

  const containers: Container[] = [];
  const nodeOfTop = new Map<string, string>();
  const blank = { files: 0, errors: 0, warnings: 0 };
  for (const key of keys) {
    const inCodebase = tops.filter((c) => codebaseKey(map, c) === key && !L2_KINDS.includes(c.kind));
    if (!carved.has(key)) {
      const id = codebaseContainerId(key);
      containers.push({ id, label: nameOf(key), codebase: key, virtual: false, components: inCodebase.map((c) => c.id), ...blank });
      for (const c of inCodebase) nodeOfTop.set(c.id, id);
      continue;
    }
    for (const c of inCodebase.filter(isVirtual)) {
      containers.push({ id: c.id, label: c.label, codebase: key, virtual: true, components: [c.id], ...blank });
      nodeOfTop.set(c.id, c.id);
    }
    const rest = inCodebase.filter((c) => !isVirtual(c));
    if (rest.length) {
      const id = ungroupedContainerId(key);
      containers.push({ id, label: "Ungrouped", codebase: key, virtual: true, ungrouped: true, components: rest.map((c) => c.id), ...blank });
      for (const c of rest) nodeOfTop.set(c.id, id);
    }
  }
  for (const c of tops.filter((c) => L2_KINDS.includes(c.kind))) nodeOfTop.set(c.id, c.id);

  const containerOf: Record<string, string> = {};
  for (const c of map.components) {
    const node = nodeOfTop.get(topOf(byId, c).id);
    if (node) containerOf[c.id] = node;
  }
  return { containers, containerOf };
}

/** Containers with their counts, and the L3 lines rolled up into L2 lines. */
export function containerModel({ map, filesByComponent, observed, externalUses = [], findings }: Inputs): ContainerModel {
  const { containers, containerOf } = containerSkeleton(map);
  const byNode = new Map(containers.map((c) => [c.id, c]));
  for (const [component, files] of Object.entries(filesByComponent)) {
    const c = byNode.get(containerOf[component]);
    if (c) c.files += files.length;
  }
  for (const f of findings) {
    const c = f.component ? byNode.get(containerOf[f.component]) : undefined;
    if (c) c[f.severity === "error" ? "errors" : "warnings"]++;
  }

  const pairs = new Map<string, ContainerLine>();
  const add = (from: string, to: string, status: ContainerLineStatus, lineId: string, refs: number) => {
    const a = containerOf[from];
    const b = containerOf[to];
    if (!a || !b || a === b) return;
    const key = `${a}\0${b}`;
    const l = pairs.get(key) ?? { from: a, to: b, refs: 0, status, lines: [] };
    if (STATUS_RANK[status] > STATUS_RANK[l.status]) l.status = status;
    l.refs += refs;
    if (!l.lines.includes(lineId)) l.lines.push(lineId);
    pairs.set(key, l);
  };
  const within = (ancestor: string, id: string) => id === ancestor || id.startsWith(ancestor + "/");
  const used = (from: string, to: string) =>
    observed.some((o) => o.declared && within(from, o.from) && within(to, o.to)) || externalUses.some((u) => within(from, u.from) && u.to === to);
  const byId = new Map(map.components.map((c) => [c.id, c]));
  // A line inside another repo's own map is checked there: shown as working.
  const foreignInside = (line: { from: string; to: string }) => {
    const a = byId.get(line.from)?.foreign;
    const b = byId.get(line.to)?.foreign;
    return !!a && !!b && a.codebase === b.codebase && !a.planned;
  };
  for (const line of map.lines) {
    const status: ContainerLineStatus = foreignInside(line)
      ? "present"
      : isPlannedLine(map, line)
      ? "planned"
      : isCrossCodebaseLine(map, line)
        ? "cross-codebase"
        : used(line.from, line.to)
          ? "present"
          : "declared";
    add(line.from, line.to, status, `line:${line.from}->${line.to}:${line.via ?? ""}`, 0);
  }
  for (const o of observed) add(o.from, o.to, o.declared ? "present" : "violation", `observed:${o.from}->${o.to}`, o.count);
  // A package import of an external adds its count to the line it goes through; a forbidden one is an `external` finding.
  for (const u of externalUses) {
    const behind = map.lines.find((l) => within(l.from, u.from) && l.to === u.to);
    add(u.from, u.to, "present", behind ? `line:${behind.from}->${behind.to}:${behind.via ?? ""}` : `observed:${u.from}->${u.to}`, u.count);
  }

  return {
    containers,
    containerLines: [...pairs.values()].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to)),
    containerOf,
  };
}

/**
 * `container-ungrouped` (off by default): a top-level module left outside every container once its codebase
 * has one. Teams switch it on in `.codemap/config.yaml` (`checks: { container-ungrouped: true }`) when they finish carving.
 */
export function ungroupedFindings(map: CodeMap, containers: Container[]): Finding[] {
  const byId = new Map(map.components.map((c) => [c.id, c]));
  return containers
    .filter((c) => c.ungrouped)
    .flatMap((c) =>
      c.components
        .map((id) => byId.get(id)!)
        .filter((b) => b.kind === "module")
        .map((b): Finding => ({
          check: "container-ungrouped",
          severity: "warning",
          file: b.file,
          component: b.id,
          message: `${b.id} is outside every container in ${c.codebase === THIS_REPO ? "this repo" : c.codebase}; move it into one, or make it a container`,
        })),
    );
}

/** The C4 level a node is drawn at: 2 for a container or an L2-drawn database, queue or external; 3 for a component. */
export function levelOf(model: Pick<ContainerModel, "containers" | "containerOf">, nodeId: string): 2 | 3 | undefined {
  if (model.containers.some((c) => c.id === nodeId)) return 2;
  if (model.containerOf[nodeId] === nodeId) return 2;
  if (model.containerOf[nodeId]) return 3;
  return undefined;
}
