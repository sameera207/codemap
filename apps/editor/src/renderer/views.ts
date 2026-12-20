// Views (C4 levels spec, Editor: navigation): the canvas shows one view at a time, `{ level, focus }`.
// L2 shows the system; an L3 view shows the inside of a container or a component. Nothing here is stored
// in the map: views are worked out from the analysis. Kept free of React so it can be tested on its own.
import type { Analysis, Component, Container } from "@codemap/core";

export type View = { level: 2 } | { level: 3; focus: string };

export const SYSTEM: View = { level: 2 };
/** Layout key for a view: `system` at L2, the focus at L3 (matches core's per-view layout). */
export const viewKey = (v: View) => (v.level === 2 ? "system" : v.focus);
export const sameView = (a: View, b: View) => viewKey(a) === viewKey(b) && a.level === b.level;

/** The L2 canvas is drawn. (Kept as a flag so the L3-only fallbacks stay in one place.) */
export const L2_READY = true;

export interface Crumb {
  label: string;
  /** Where clicking it goes; absent for the current view (the last crumb). */
  view?: View;
  /** Selected on arrival, so going up ends with the box you came from selected. */
  select?: string;
}

const within = (ancestor: string, id: string) => id === ancestor || id.startsWith(ancestor + "/");

function byId(a: Analysis): Map<string, Component> {
  return new Map(a.map.components.map((c) => [c.id, c]));
}

export function containerById(a: Analysis, id: string): Container | undefined {
  return a.containers.find((c) => c.id === id);
}

/** Components with nested components can be drilled into; a container always can. */
export function canDrill(a: Analysis, id: string): boolean {
  if (containerById(a, id)) return true;
  return a.map.components.some((c) => c.parent === id);
}

/** Whether a view can be shown: its focus still exists. */
export function viewExists(a: Analysis, v: View): boolean {
  if (v.level === 2) return L2_READY;
  return canDrill(a, v.focus);
}

/** The components drawn at the top of an L3 view; their nested components are drawn inside them. */
export function viewRoots(a: Analysis, focus: string): string[] {
  const container = containerById(a, focus);
  // A codebase that is one container, or Ungrouped: its top-level components.
  if (container && (!container.virtual || container.ungrouped)) return container.components;
  // A virtual container or a component: its direct children.
  return a.map.components.filter((c) => c.parent === focus).map((c) => c.id);
}

/** Every component drawn in an L3 view: the roots and everything nested in them. */
export function viewComponents(a: Analysis, focus: string): Component[] {
  const roots = viewRoots(a, focus);
  return a.map.components.filter((c) => roots.some((r) => within(r, c.id)));
}

/**
 * The view a component is drawn in as a box at the top of the view: its parent's view when nested, else its
 * codebase or Ungrouped container. Top-level containers, databases, queues and externals are drawn at L2.
 */
export function viewOf(a: Analysis, id: string): View | undefined {
  const c = byId(a).get(id);
  const node = a.containerOf[id];
  if (!c || !node) return undefined;
  if (c.parent) return { level: 3, focus: c.parent };
  if (node !== id) return { level: 3, focus: node };
  return L2_READY ? SYSTEM : undefined;
}

/** Where to go from a view up one level, and what to select there. */
export function parentView(a: Analysis, v: View): { view: View; select?: string } | undefined {
  if (v.level === 2) return undefined;
  if (containerById(a, v.focus)) return L2_READY ? { view: SYSTEM, select: v.focus } : undefined;
  const up = viewOf(a, v.focus);
  return up ? { view: up, select: v.focus } : undefined;
}

/** Whether a container is in the repo the map lives in. */
const inThisRepo = (a: Analysis, c: Container) => c.codebase === "." || !!a.map.codebases.find((cb) => cb.id === c.codebase)?.home;

/** The view to open first: the saved one if it still exists, else (until L2 is drawn) the busiest container in this repo. */
export function startView(a: Analysis, saved?: View): View {
  if (saved && viewExists(a, saved)) return saved;
  if (L2_READY) return SYSTEM;
  const home = a.containers.filter((c) => inThisRepo(a, c));
  const size = (c: Container) => viewComponents(a, c.id).length;
  const pick = [...(home.length ? home : a.containers)].sort((x, y) => size(y) - size(x))[0];
  return pick ? { level: 3, focus: pick.id } : SYSTEM;
}

/** The codebase name a container sits in, for the breadcrumb. */
function codebaseLabel(a: Analysis, codebase: string): string {
  return codebase === "." ? a.map.systemLabel : (a.map.codebases.find((c) => c.id === codebase)?.name ?? codebase);
}

/**
 * The breadcrumb: `System › monolith › Billing › Invoicing`. The system part shows the map's label. A codebase
 * that is one container is a single part; a carved codebase adds its frame, then the virtual container.
 * Each part selects the one after it on arrival, so going up ends with the box you came from selected.
 */
export function crumbs(a: Analysis, v: View): Crumb[] {
  if (v.level === 2) return [{ label: a.map.systemLabel }];
  const comps = byId(a);
  const containerId = containerById(a, v.focus) ? v.focus : a.containerOf[v.focus];
  const container = containerId ? containerById(a, containerId) : undefined;
  const out: Crumb[] = [{ label: a.map.systemLabel, ...(L2_READY ? { view: SYSTEM, select: containerId } : {}) }];
  if (container) {
    // A carved codebase's frame isn't a view of its own: it goes to L2 with the container selected. The repo the
    // map lives in, unlisted, is named after the system, so its frame would repeat the first part: leave it out.
    if (container.virtual && codebaseLabel(a, container.codebase) !== a.map.systemLabel) out.push({ label: codebaseLabel(a, container.codebase), ...(L2_READY ? { view: SYSTEM, select: container.id } : {}) });
    out.push({ label: container.label, view: { level: 3, focus: container.id } });
  }
  // Components between the container and the focus. A virtual container is a component itself; skip it.
  const chain: string[] = [];
  for (let id: string | undefined = v.focus; id && id !== containerId; id = comps.get(id)?.parent) chain.unshift(id);
  for (const id of chain) out.push({ label: comps.get(id)?.label ?? id, view: { level: 3, focus: id } });
  for (let i = 0; i < out.length - 1; i++) {
    const next = out[i + 1].view;
    if (out[i].view?.level === 3 && next?.level === 3) out[i].select = next.focus;
  }
  const { label } = out[out.length - 1];
  out[out.length - 1] = { label };
  return out;
}

/** Counts for the level menu: L2 nodes in the system, and components inside the focus. */
export function levelCounts(a: Analysis, v: View): { l2: number; l3?: { focus: string; label: string; count: number } } {
  const l2 = new Set([...a.containers.map((c) => c.id), ...Object.values(a.containerOf)]).size;
  if (v.level === 2) return { l2 };
  const label = containerById(a, v.focus)?.label ?? byId(a).get(v.focus)?.label ?? v.focus;
  return { l2, l3: { focus: v.focus, label, count: viewComponents(a, v.focus).length } };
}

/** Everything ⌘K can jump to: containers and components, with where each opens. */
export interface JumpTarget {
  id: string;
  label: string;
  kind: "container" | "component";
  /** Where it sits, for telling same-named entries apart. */
  where: string;
  view: View;
  select?: string;
}

export function jumpTargets(a: Analysis): JumpTarget[] {
  const out: JumpTarget[] = [];
  for (const c of a.containers) {
    // A container opens at L2 with it selected, as `codemap open <container>` does.
    out.push({ id: c.id, label: c.label, kind: "container", where: codebaseLabel(a, c.codebase), view: SYSTEM, select: c.id });
  }
  for (const c of a.map.components) {
    if (containerById(a, c.id)) continue;
    const v = viewOf(a, c.id);
    if (!v) continue;
    const where = v.level === 3 ? (containerById(a, v.focus)?.label ?? byId(a).get(v.focus)?.label ?? v.focus) : a.map.systemLabel;
    out.push({ id: c.id, label: c.label, kind: "component", where, view: v, select: c.id });
  }
  return out;
}

/** Jump targets matching what was typed: every word in the label or ID, labels starting with the first word first. */
export function searchTargets(targets: JumpTarget[], query: string, limit = 12): JumpTarget[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return targets.slice(0, limit);
  const hits = targets.filter((t) => words.every((w) => t.label.toLowerCase().includes(w) || t.id.toLowerCase().includes(w)));
  const starts = (t: JumpTarget) => (t.label.toLowerCase().startsWith(words[0]) ? 0 : 1);
  return hits.sort((x, y) => starts(x) - starts(y) || x.label.localeCompare(y.label)).slice(0, limit);
}

/** The container an L3 view is in: the focus itself, or the container holding the focused component. */
export function viewContainer(a: Analysis, focus: string): string | undefined {
  return containerById(a, focus) ? focus : a.containerOf[focus];
}

/** Whether a component is drawn in an L3 view (as a box, or nested inside one). */
export function isInside(a: Analysis, focus: string, id: string): boolean {
  return viewRoots(a, focus).some((r) => within(r, id));
}

/**
 * The neighbour (ghost) drawn outside an L3 view for a component outside it: the other end's container, database,
 * queue or external when that's another L2 node; when it's in the same container (outside a drilled-into component),
 * the other end's component just below where the two paths split. Undefined for components inside the view.
 */
export function ghostFor(a: Analysis, focus: string, id: string): string | undefined {
  if (isInside(a, focus, id)) return undefined;
  const theirs = a.containerOf[id];
  if (!theirs) return undefined;
  if (theirs !== viewContainer(a, focus)) return theirs;
  const f = focus.split("/");
  const p = id.split("/");
  let i = 0;
  while (i < f.length && i < p.length - 1 && f[i] === p[i]) i++;
  return p.slice(0, i + 1).join("/");
}

/** What a ghost is, for its meta line: a container, or the kind of the component it stands for. */
export function ghostKind(a: Analysis, id: string): string {
  if (containerById(a, id)) return "container";
  return a.map.components.find((c) => c.id === id)?.kind === "module" ? "component" : (a.map.components.find((c) => c.id === id)?.kind ?? "component");
}

/** A ghost's label: the container's or component's. */
export function nodeLabel(a: Analysis, id: string): string {
  return containerById(a, id)?.label ?? a.map.components.find((c) => c.id === id)?.label ?? id;
}

/** A row of the sidebar's System tree: codebases, then their containers, then components. */
export interface TreeNode {
  kind: "codebase" | "container" | "component";
  /** Codebase key (`.` for this repo, unlisted), container ID or component ID. */
  id: string;
  label: string;
  children: TreeNode[];
  /** For a container: virtual (dashed icon). */
  virtual?: boolean;
}

/**
 * The System tree (C4 levels spec, Sidebar): each codebase, then its containers when it's carved (a codebase that
 * is one container lists its components directly), then components with their nested ones. Top-level databases,
 * queues and externals sit under their codebase, after its containers.
 */
export function systemTree(a: Analysis): TreeNode[] {
  const kids = new Map<string | undefined, Component[]>();
  for (const c of a.map.components) kids.set(c.parent, [...(kids.get(c.parent) ?? []), c]);
  const componentNode = (c: Component): TreeNode => ({ kind: "component", id: c.id, label: c.label, children: (kids.get(c.id) ?? []).map(componentNode) });
  const byId = new Map(a.map.components.map((c) => [c.id, c]));
  const keys = [...new Set(a.containers.map((c) => c.codebase))];
  const homeKey = a.map.codebases.find((cb) => cb.home)?.id ?? ".";
  return keys.map((key) => {
    const containers = a.containers.filter((c) => c.codebase === key);
    const carved = containers.some((c) => c.virtual);
    const children: TreeNode[] = carved
      ? containers.map((c) => ({
          kind: "container" as const,
          id: c.id,
          label: c.label,
          virtual: true,
          // A virtual container is a component: list what's inside it. Ungrouped lists its top-level components.
          children: (c.ungrouped ? c.components.map((id) => byId.get(id)!) : (kids.get(c.id) ?? [])).map(componentNode),
        }))
      : containers.flatMap((c) => c.components.map((id) => componentNode(byId.get(id)!)));
    const outside = (kids.get(undefined) ?? []).filter((c) => a.containerOf[c.id] === c.id && !containerById(a, c.id) && (c.codebase ?? homeKey) === key);
    return { kind: "codebase" as const, id: key, label: codebaseLabel(a, key), children: [...children, ...outside.map(componentNode)] };
  });
}

/** The tree rows from the root down to `id` (a container or component), for expanding the tree to it. */
export function treePath(tree: TreeNode[], id: string): string[] {
  const walk = (nodes: TreeNode[], path: string[]): string[] | undefined => {
    for (const n of nodes) {
      const here = [...path, `${n.kind}:${n.id}`];
      if (n.id === id && n.kind !== "codebase") return here;
      const found = walk(n.children, here);
      if (found) return found;
    }
    return undefined;
  };
  return walk(tree, []) ?? [];
}

/**
 * Unmapped files in an L3 view: those in a folder that holds files of the view's components (nothing at L3 for a
 * container with no files yet). At L2, or for a codebase that is one container, every unmapped file.
 */
export function unmappedIn(a: Analysis, v: View): string[] {
  if (v.level === 2) return a.unmapped;
  const container = containerById(a, v.focus);
  if (container && !container.virtual) return a.unmapped;
  const dirs = new Set(
    viewComponents(a, v.focus)
      .flatMap((c) => a.filesByComponent[c.id] ?? [])
      .concat(a.filesByComponent[v.focus] ?? [])
      .map((f) => f.slice(0, f.lastIndexOf("/") + 1)),
  );
  return a.unmapped.filter((f) => dirs.has(f.slice(0, f.lastIndexOf("/") + 1)));
}

/** Where `codemap open` lands (C4 levels spec, Starting level, rules 1 and 2). */
export interface OpenTarget {
  view: View;
  select?: { kind: "component" | "container" | "change"; id: string };
}

/**
 * The view and selection for a focus request: a container at L2 with it selected, a component in the view it's
 * drawn in, a change at the view of its first goal with the change selected, or the component that owns the file
 * Claude changed last. Undefined when the target is gone (the editor keeps its current view).
 */
export function openTarget(a: Analysis, focus: { change?: string; select?: string; file?: string; level?: 2 }): OpenTarget | undefined {
  if (focus.change) {
    const change = a.map.changes.find((c) => c.id === focus.change);
    if (!change) return undefined;
    const first = a.map.components.find((c) => (c.status === "planned" && c.change === change.id) || c.goals?.some((g) => g.change === change.id));
    const view = (first && viewOf(a, first.id)) ?? SYSTEM;
    return { view, select: { kind: "change", id: change.id } };
  }
  if (focus.select) {
    if (containerById(a, focus.select)) return { view: SYSTEM, select: { kind: "container", id: focus.select } };
    const view = viewOf(a, focus.select);
    return view ? { view, select: { kind: "component", id: focus.select } } : undefined;
  }
  if (focus.file) {
    // The deepest component that owns the file.
    const owner = a.map.components
      .filter((c) => a.filesByComponent[c.id]?.includes(focus.file!))
      .sort((x, y) => y.id.split("/").length - x.id.split("/").length)[0];
    const view = owner && viewOf(a, owner.id);
    return view && owner ? { view, select: { kind: "component", id: owner.id } } : undefined;
  }
  if (focus.level === 2) return { view: SYSTEM };
  return undefined;
}
