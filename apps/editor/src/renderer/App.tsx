import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
} from "@xyflow/react";
import type { EditorState, CodemapBridge } from "../shared/state";
import { ComponentNode } from "./ComponentNode";
import { LineEdge, PickLine } from "./LineEdge";
import { ResizedContext } from "./resize";
import { absoluteRects, BAND_ID, buildGraph, changeScope, nowAnalysis, frameLayout, lineKey, isWithin, nearestSides, type CanvasNode, type GhostNodeData, type LineEdgeData } from "./graph";
import { BandNode, GhostNode, PeekContext } from "./FrameNodes";
import { ContainerNode, FrameNode, SystemActionsContext } from "./ContainerNodes";
import { buildCanvas, containerFor, type Canvas } from "./canvas";
import { CodeActionsContext, type CodeActions } from "./CodeActions";
import { playTransition, type TransitionKind } from "./transition";
import { EdgePrompts } from "./EdgePrompts";
import { editableHere, Inspector } from "./Inspector";
import { ConnectDialog, type ConnectSeed } from "./ConnectDialog";
import { DeleteComponentDialog } from "./DeleteComponentDialog";
import { NewComponentDialog, type NewComponentSeed } from "./NewComponentDialog";
import { Sidebar } from "./Sidebar";
import { CodebaseDialog } from "./CodebaseDialog";
import { SettingsDialog } from "./SettingsDialog";
import { MapSwitcher } from "./MapSwitcher";
import { DescribeDialog } from "./DescribeDialog";
import { Breadcrumb, JumpDialog, LevelChip } from "./Navigation";
import { canDrill, containerById, isInside, openTarget, parentView, sameView, startView, SYSTEM, viewExists, viewKey, viewOf, viewRoots, type View } from "./views";
import type { Codebase } from "@codemap/core";

declare global {
  interface Window {
    codemap: CodemapBridge;
  }
}

export type Selection =
  | { kind: "component"; id: string }
  | { kind: "container"; id: string }
  | { kind: "line"; from: string; to: string }
  /** An L2 line: the roll-up of the L3 lines between two containers. */
  | { kind: "rollup"; from: string; to: string }
  | { kind: "file"; file: string }
  | { kind: "change"; id: string };

const nodeTypes = { component: ComponentNode, band: BandNode, ghost: GhostNode, container: ContainerNode, frame: FrameNode };
const edgeTypes = { line: LineEdge };

/** Move the band and the ghosts to frame the view's top-level boxes where they are now (after a drag). */
function reframe(nodes: CanvasNode[]): CanvasNode[] {
  const band = nodes.find((n) => n.id === BAND_ID);
  if (!band) return nodes;
  const rects = absoluteRects(nodes);
  const roots = nodes.filter((n) => n.type === "component" && !n.parentId).map((n) => rects.get(n.id)!);
  const ghosts = nodes.filter((n) => n.type === "ghost").map((n) => ({ id: n.id, side: (n.data as GhostNodeData).side }));
  const frame = frameLayout(roots, ghosts);
  return nodes.map((n) =>
    n.id === BAND_ID
      ? { ...n, position: { x: frame.band.x, y: frame.band.y }, style: { ...n.style, width: frame.band.w, height: frame.band.h } }
      : n.type === "ghost"
        ? { ...n, position: frame.ghosts.get(n.id) ?? n.position }
        : n,
  );
}

/** A drag between two handles: the port comes from a port handle (`port:<name>`), if either end used one. */
function connectSeed(c: Connection): ConnectSeed {
  const port = (h: string | null | undefined) => (h?.startsWith("port:") ? h.slice(5) : undefined);
  return { from: c.source, to: c.target, via: port(c.targetHandle) ?? port(c.sourceHandle) };
}

const errorText = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

const LIBRARY_USE_KEY = "codemap.showLibraryUse";
const SHOW_KEY = "codemap.show";
/** What the canvas draws: how the system works today, or that plus what goals and planned components add. */
type Show = "now" | "planned";
const PANES_KEY = "codemap.panes";
/** Below this zoom cards are hard to read: an opened box that needs less offers Focus, and fits leave out its neighbours. */
const READABLE_ZOOM = 0.6;

/** Which side panes are showing; remembered on this machine. */
type Panes = { side: boolean; inspector: boolean };
function readPanes(): Panes {
  try {
    const p = JSON.parse(localStorage.getItem(PANES_KEY) ?? "{}") as Partial<Panes>;
    return { side: p.side !== false, inspector: p.inspector !== false };
  } catch {
    return { side: true, inspector: true };
  }
}

/** A top-bar button that shows or hides a side pane: a window outline with that side filled when it shows. */
function PaneToggle({ side, shown, keys, onClick }: { side: "left" | "right"; shown: boolean; keys: string; onClick(): void }) {
  const name = side === "left" ? "sidebar" : "inspector";
  return (
    <button className={`pane-toggle${shown ? " pane-toggle-on" : ""}`} onClick={onClick} aria-pressed={shown} aria-label={`${shown ? "Hide" : "Show"} the ${name}`} title={`${shown ? "Hide" : "Show"} the ${name} (${keys}; ⌘\\ for both)`}>
      <svg width="18" height="14" viewBox="0 0 18 14" aria-hidden="true">
        <rect x="0.75" y="0.75" width="16.5" height="12.5" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <rect x={side === "left" ? 2.5 : 11.5} y="2.5" width="4" height="9" rx="1" fill={shown ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1" />
      </svg>
    </button>
  );
}

/** What the canvas is focused on: lines touching it stay lit, the rest dim. */
type Focus = { component: string } | { line: { from: string; to: string } } | { change: string };

function ShowSwitch({ show, onShow }: { show: Show; onShow(v: Show): void }) {
  return (
    <div className="show-switch" role="group" aria-label="What the canvas shows">
      <button type="button" aria-pressed={show === "now"} onClick={() => onShow("now")} title="How it works today: no goals, no planned components">
        Now
      </button>
      <button type="button" aria-pressed={show === "planned"} onClick={() => onShow("planned")} title="Today plus what goals and planned components add">
        Planned
      </button>
    </div>
  );
}

function Legend({ show, onShow, showLibraryUse, onToggleLibraryUse }: { show: Show; onShow(v: Show): void; showLibraryUse: boolean; onToggleLibraryUse(v: boolean): void }) {
  return (
    <div className="legend">
      <ShowSwitch show={show} onShow={onShow} />
      <span>
        <i className="swatch swatch-present" /> declared, in code
      </span>
      <span>
        <i className="swatch swatch-types" /> types only
      </span>
      <span>
        <i className="swatch swatch-declared" /> declared, not yet in code
      </span>
      {show === "planned" && (
        <>
          <span>
            <i className="swatch swatch-planned" /> planned connection
          </span>
          <span>
            <i className="swatch-goal-chip">+1</i> goal planned
          </span>
          <span>
            <i className="swatch-goal-chip swatch-removal-chip">−</i> goal removes it
          </span>
        </>
      )}
      <span>
        <i className="swatch swatch-cross" /> other codebase
      </span>
      <span>
        <i className="swatch swatch-violation" /> violation
      </span>
      <label className="legend-toggle" title="Plain imports into libraries need no declared line, so they're hidden unless you ask">
        <input type="checkbox" checked={showLibraryUse} onChange={(e) => onToggleLibraryUse(e.target.checked)} />
        <i className="swatch swatch-uses" /> library use
      </label>
      {show === "planned" && (
        <span>
          <i className="swatch-component-planned" /> planned component
        </span>
      )}
    </div>
  );
}

function Editor({ state }: { state: EditorState }) {
  const analysis = state.analysis!;
  // Rebuild only when checks produce a new result, not when `running` toggles.
  const [showLibraryUse, setShowLibraryUseRaw] = useState(() => localStorage.getItem(LIBRARY_USE_KEY) === "1");
  const setShowLibraryUse = useCallback((v: boolean) => {
    localStorage.setItem(LIBRARY_USE_KEY, v ? "1" : "0");
    setShowLibraryUseRaw(v);
  }, []);
  const [show, setShowRaw] = useState<Show>(() => (localStorage.getItem(SHOW_KEY) === "now" ? "now" : "planned"));
  const setShow = useCallback((v: Show) => {
    localStorage.setItem(SHOW_KEY, v);
    setShowRaw(v);
  }, []);
  // The view on the canvas (C4 levels): the saved one, else where the editor opens first.
  const [view, setViewRaw] = useState<View>(() => startView(analysis, state.savedView));
  // A view whose focus went away (deleted, moved) falls back to the start view.
  useEffect(() => {
    if (!viewExists(analysis, view)) setViewRaw(startView(analysis));
  }, [analysis]);
  useEffect(() => {
    void window.codemap.saveView(view);
  }, [viewKey(view), view.level]);
  const [jumping, setJumping] = useState(false);
  // Hide the sidebar and inspector for the whole canvas; bring them back with the same buttons or keys.
  const [panes, setPanesRaw] = useState<Panes>(readPanes);
  const setPanes = useCallback((p: Panes) => {
    localStorage.setItem(PANES_KEY, JSON.stringify(p));
    setPanesRaw(p);
  }, []);
  // Components whose nested components are shown inside them (peek), this session.
  const [peeked, setPeeked] = useState<ReadonlySet<string>>(() => new Set());
  const togglePeek = useCallback((id: string) => setPeeked((p) => {
    const next = new Set(p);
    if (!next.delete(id)) next.add(id);
    return next;
  }), []);
  // Containers expanded in place on the system canvas (DECISIONS D25). Everything starts closed; a focus request
  // (Claude's change, `--select`) opens what it points at.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const graph: Canvas = useMemo(() => {
    // Now draws the map as it works today; the inspector still reads the whole map.
    const drawn = show === "now" ? { ...state, analysis: nowAnalysis(analysis) } : state;
    return view.level === 2 ? buildCanvas(drawn, { showLibraryUse }, open, peeked) : { ...buildGraph(drawn, { showLibraryUse }, view, peeked), origins: new Map() };
  }, [state.analysis, state.layout, state.changes, showLibraryUse, show, viewKey(view), view.level, peeked, open]);
  const [nodes, setNodes, onNodesChange] = useNodesState<CanvasNode>(graph.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge<LineEdgeData>>(graph.edges);
  const [selection, setSelectionRaw] = useState<Selection>();
  // Lifted so double-clicking a component on the canvas can open the rename form in the inspector.
  const [editing, setEditing] = useState(false);
  const [creating, setCreating] = useState<NewComponentSeed>();
  const [deleting, setDeleting] = useState<string>();
  const [connecting, setConnecting] = useState<ConnectSeed>();
  // `{ codebase: undefined }` adds a new one.
  const [editingCodebase, setEditingCodebase] = useState<{ codebase?: Codebase }>();
  const [settings, setSettings] = useState(false);
  // The component being described (grouped into nested components).
  const [describing, setDescribing] = useState<string>();
  const setSelection = useCallback((sel: Selection | undefined) => {
    setSelectionRaw(sel);
    setEditing(false);
  }, []);
  const flow = useReactFlow();
  const [hovered, setHovered] = useState<string>();
  // `codemap open [id]`, `--change <id>`, or from a Claude session (at launch, or to an editor already open): go to
  // the target's view and select it. Waits for the first analysis; runs once per request.
  const focusAt = state.focus?.at;
  const focusDone = useRef<number>();
  useEffect(() => {
    if (!state.focus || !state.analysis || focusDone.current === focusAt) return;
    focusDone.current = focusAt;
    const target = openTarget(state.analysis, state.focus);
    if (!target) return;
    const { select: sel } = target;
    if (sel?.kind === "change") {
      // Open the containers holding what the change touches, on the system canvas.
      const change = state.analysis.map.changes.find((c) => c.id === sel.id);
      const scope = changeScope(state.analysis.map.components, state.analysis.map.lines, sel.id, change?.notes);
      const holding = [...scope.components].map((id) => containerFor(state, id)).filter((c): c is string => !!c);
      changeOpen(new Set([...open, ...holding]));
      if (view.level !== 2) navigate(SYSTEM);
      setSelection({ kind: "change", id: sel.id });
    } else if (sel?.kind === "container") {
      if (!open.has(sel.id)) toggleOpen(sel.id);
      else select({ kind: "container", id: sel.id });
    } else if (sel) select({ kind: "component", id: sel.id });
    else {
      // `--level 2`: the system with everything closed.
      changeOpen(new Set());
      navigate(SYSTEM);
    }
  }, [focusAt, !!state.analysis]);

  // `codemap open --describe <component>` (Claude's proposal, or just the dialog) opens the Describe dialog.
  const describeAt = state.describe?.at;
  useEffect(() => {
    const id = state.describe?.component;
    if (id && state.analysis?.map.components.some((b) => b.id === id)) {
      setSelection({ kind: "component", id });
      setDescribing(id);
    }
  }, [describeAt, !!state.analysis]);

  // Hovering a component wins over the selection, so you can peek without losing your place.
  const focus: Focus | undefined = hovered
    ? { component: hovered }
    : selection?.kind === "component"
      ? { component: selection.id }
      : selection?.kind === "line" || selection?.kind === "rollup"
        ? { line: { from: selection.from, to: selection.to } }
        : selection?.kind === "container"
          ? { component: selection.id }
        : selection?.kind === "change"
          ? { change: selection.id }
          : undefined;
  // A component is in focus when it's the focused one or inside it; for a container, also when the container holds
  // it (Ungrouped and a codebase hold components that aren't under their ID).
  const inFocus = (focusId: string, id: string) => isWithin(focusId, id) || analysis.containerOf[id] === focusId;
  // A selected change lights up its goals, the components its lines reach, and those lines.
  const scope = focus && "change" in focus ? changeScope(analysis.map.components, analysis.map.lines, focus.change, analysis.map.changes.find((c) => c.id === focus.change)?.notes) : undefined;

  // Each line leaves and enters by the sides facing each other; recomputed as components move.
  // Lines through a named port keep the port's handle.
  const routedEdges = useMemo(() => {
    const rects = absoluteRects(nodes);
    return edges.map((e) => {
      const a = rects.get(e.source);
      const b = rects.get(e.target);
      if (!a || !b) return e;
      const { source, target } = nearestSides(a, b);
      return {
        ...e,
        sourceHandle: e.sourceHandle?.startsWith("port:") ? e.sourceHandle : `out-${source}`,
        targetHandle: e.targetHandle?.startsWith("port:") ? e.targetHandle : `in-${target}`,
      };
    });
  }, [edges, nodes]);

  // Keep a box where it was dragged or pushed to. The view's top-level boxes keep their place in
  // .codemap/layout.json; nested ones follow auto-layout. A component in an open container is saved where its
  // container's own view keeps it.
  const place = (n: Node) => {
    if (n.type === "band" || n.type === "ghost") return;
    dragged.current.add(`${viewKey(view)}\0${n.id}`);
    const origin = n.parentId ? graph.origins.get(n.parentId) : undefined;
    if (origin) void window.codemap.savePosition(n.parentId!, n.id, { x: n.position.x + origin.x, y: n.position.y + origin.y });
    else if (!n.parentId) void window.codemap.savePosition(viewKey(view), n.id, n.position);
  };
  // A resize moved the boxes beside it: keep them there, and redraw the band round the view.
  const resized = (moved: Node[]) => {
    moved.forEach(place);
    setNodes(reframe);
  };

  const pickLine = useCallback((from: string, to: string) => setSelection({ kind: "line", from, to }), [setSelection]);

  const shownEdges = useMemo(() => {
    const edges = routedEdges;
    if (!focus) return edges;
    const lit = (e: Edge<LineEdgeData>) =>
      "change" in focus
        ? !!scope?.lines.has(lineKey(e.data!))
        : "component" in focus
          ? inFocus(focus.component, e.data!.from) || inFocus(focus.component, e.data!.to)
          : e.data!.from === focus.line.from && e.data!.to === focus.line.to;
    // Lit lines are drawn last, so they sit above the dimmed ones; never above the boxes, or they'd cover
    // the handles that new connections are dragged from.
    const shown = edges.map((e) =>
      lit(e)
        ? { ...e, className: `${e.className} focused`, label: e.data!.focusLabel }
        : { ...e, className: `${e.className} dimmed`, label: undefined, data: { ...e.data!, dimmed: true } },
    );
    return [...shown.filter((e) => e.className.includes("dimmed")), ...shown.filter((e) => !e.className.includes("dimmed"))];
  }, [routedEdges, focus && JSON.stringify(focus)]);

  const shownNodes = useMemo(() => {
    if (!focus) return nodes;
    const ends = new Set<string>();
    for (const e of shownEdges) if (e.className?.includes("focused")) ends.add(e.source).add(e.target);
    if ("component" in focus) ends.add(focus.component);
    if (scope) for (const id of scope.components) ends.add(id);
    // A group stays lit when anything inside it is.
    const lit = (id: string) => [...ends].some((x) => isWithin(id, x) || isWithin(x, id) || inFocus(x, id) || inFocus(id, x));
    return nodes.map((n) => (n.id === BAND_ID || lit(n.id) ? n : { ...n, className: "dimmed" }));
  }, [nodes, shownEdges]);

  // Components the user dragged this session keep their spot; the rest follow the fresh auto-layout,
  // so a newly created component doesn't land on top of one still sitting at its old position.
  // Keyed by view, since a component can be a box in one view and nested in another.
  const dragged = useRef(new Set<string>());
  const shownView = useRef(viewKey(view));
  const shownPeeked = useRef(peeked);
  // Fit the canvas to a node (or the whole view) once the next view's nodes are in.
  // Fit the next view once it's drawn: on `node`, or the whole view. A transition asks for an instant fit and is
  // told when it's done, so it can measure the box it shrinks into.
  // neighbours: also fit what the node's lines reach, if that still leaves the node readable.
  // A box just opened in place that can't be read whole on this canvas: the pill offers Focus on it.
  const [tooBig, setTooBig] = useState<string>();
  const pendingFit = useRef<{ node?: string; neighbours?: boolean; instant?: boolean; padding?: number; done?: () => void } | undefined>(undefined);
  const canvasRef = useRef<HTMLElement>(null);
  const transitioning = useRef(false);
  useEffect(() => {
    const changedView = shownView.current !== viewKey(view);
    shownView.current = viewKey(view);
    // Peeking changes how big boxes are: the ones pushed clear win over this session's drags (which are saved, so
    // the graph starts from them).
    if (shownPeeked.current !== peeked) dragged.current.clear();
    shownPeeked.current = peeked;
    // Reuse existing node objects so React Flow keeps their measured size and handle bounds;
    // replacing them outright drops every edge until the nodes are re-measured. A new view starts fresh.
    setNodes((current) => {
      if (changedView) return graph.nodes.map((n) => ({ ...n, selected: n.id === pendingFit.current?.node }));
      const existing = new Map(current.map((n) => [n.id, n]));
      return reframe(graph.nodes.map((n) => {
        const prev = existing.get(n.id);
        if (!prev) return n;
        // A resize sets the box's width and height directly; the rebuilt style (from the saved size) takes over.
        return { ...prev, width: undefined, height: undefined, data: n.data, style: n.style, parentId: n.parentId, extent: n.extent, expandParent: n.expandParent, position: dragged.current.has(`${viewKey(view)}\0${n.id}`) ? prev.position : n.position } as CanvasNode;
      }));
    });
    setEdges(graph.edges);
    const fit = pendingFit.current;
    if (fit) {
      pendingFit.current = undefined;
      // After React Flow has measured the new nodes (and any boxes have finished gliding to their new places).
      const after = (go: () => void) => (fit.padding !== undefined ? setTimeout(go, 240) : requestAnimationFrame(go));
      after(() => {
        const duration = fit.instant ? 0 : undefined;
        let ids = fit.node ? [fit.node] : [];
        const el = document.querySelector(".canvas");
        // The zoom fitting these boxes needs; below 0.6 cards are hard to read.
        const zoomFor = (fitIds: string[]) => {
          const b = flow.getNodesBounds(fitIds);
          return el && b.width && b.height ? Math.min(el.clientWidth / b.width, el.clientHeight / b.height) / (1 + 2 * (fit.padding ?? 0.6)) : 1;
        };
        if (fit.node && fit.neighbours) setTooBig(zoomFor(ids) < READABLE_ZOOM ? fit.node : undefined);
        if (fit.node && fit.neighbours) {
          const node = fit.node;
          const inside = new Set(graph.nodes.filter((n) => n.id === node || n.parentId === node).map((n) => n.id));
          const reached = new Set(ids);
          for (const e of graph.edges) {
            if (inside.has(e.source)) reached.add(e.target);
            if (inside.has(e.target)) reached.add(e.source);
          }
          const wider = [...reached];
          // Fit what its lines reach too, unless that makes the cards hard to read.
          if (zoomFor(wider) >= READABLE_ZOOM) ids = wider;
        }
        void flow
          .fitView(fit.node ? { nodes: ids.map((id) => ({ id })), duration: duration ?? 300, padding: fit.padding ?? 0.6, maxZoom: 1.2 } : { padding: 0.2, duration: duration ?? 200, maxZoom: 1.2 })
          .then(() => requestAnimationFrame(() => fit.done?.()));
      });
    }
  }, [graph, setNodes, setEdges]);

  /** Go to a view, selecting a node there on arrival (going up ends with the box you came from selected). */
  const navigate = useCallback(
    (to: View, node?: string) => {
      setHovered(undefined);
      // At L2 a container is selected as a container (its inspector), not as the component it is.
      setSelection(node ? { kind: to.level === 2 && containerById(analysis, node) ? "container" : "component", id: node } : undefined);
      if (sameView(to, view)) {
        if (node) {
          setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === node })));
          void flow.fitView({ nodes: [{ id: node }], duration: 300, padding: 0.6, maxZoom: 1.2 });
        }
        return;
      }
      // Drilling into a box on the canvas grows it; going up to a view that holds the box we came from shrinks into
      // it; any other jump crossfades.
      const comingFrom = view.level === 3 ? view.focus : undefined;
      const kind: TransitionKind =
        to.level === 3 && !node && nodes.some((n) => n.id === to.focus)
          ? "in"
          : node && comingFrom && (comingFrom === node || comingFrom.startsWith(node + "/") || analysis.containerOf[comingFrom] === node)
            ? "out"
            : "fade";
      const canvas = canvasRef.current;
      if (!canvas || transitioning.current) {
        pendingFit.current = { node };
        setViewRaw(to);
        return;
      }
      transitioning.current = true;
      let arrived = () => {};
      const fitted = new Promise<void>((done) => (arrived = done));
      void playTransition({
        canvas,
        kind,
        box: kind === "in" && to.level === 3 ? to.focus : node,
        swap: () => {
          pendingFit.current = { node, instant: true, done: arrived };
          setViewRaw(to);
        },
        // Never wait on a fit that doesn't come.
        arrived: () => Promise.race([fitted, new Promise<void>((done) => setTimeout(done, 600))]),
      }).finally(() => (transitioning.current = false));
    },
    [view, flow, setNodes, setSelection, nodes, analysis],
  );

  // Expand in place (DECISIONS D25): while containers open or close, boxes glide to their new places.
  const reflowTimer = useRef<ReturnType<typeof setTimeout>>();
  const reflow = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.classList.add("reflowing");
    clearTimeout(reflowTimer.current);
    reflowTimer.current = setTimeout(() => canvas.classList.remove("reflowing"), 260);
  }, []);
  const glidePeek = useCallback(
    (id: string) => {
      reflow();
      togglePeek(id);
    },
    [reflow, togglePeek],
  );
  /** Set which containers are open; false when nothing changed. Boxes pushed aside win over this session's drags. */
  const changeOpen = useCallback(
    (next: ReadonlySet<string>) => {
      if (next.size === open.size && [...next].every((id) => open.has(id))) return false;
      reflow();
      dragged.current.clear();
      setOpen(next);
      return true;
    },
    [open, reflow],
  );
  /** Open a container in place (and bring it into view), or close it. From a container's own view, go back to the system with it open. */
  const toggleOpen = useCallback(
    (id: string) => {
      const next = new Set(open);
      const opening = !next.delete(id);
      if (opening) next.add(id);
      if (view.level !== 2) {
        changeOpen(new Set([...open, id]));
        return navigate(SYSTEM, id);
      }
      setSelection({ kind: "container", id });
      setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === id })));
      changeOpen(next);
      if (opening) pendingFit.current = { node: id, neighbours: true, padding: 0.15 };
    },
    [open, view.level, changeOpen, navigate, setSelection, setNodes],
  );
  /** Show a component on the system canvas: open its container and the components it's nested in, then select it. */
  const reveal = useCallback(
    (id: string) => {
      const ct = containerFor(state, id);
      const roots = ct ? viewRoots(analysis, ct) : [];
      const missing = analysis.map.components
        .filter((c) => c.id !== id && isWithin(c.id, id) && roots.some((r) => isWithin(r, c.id)) && !peeked.has(c.id))
        .map((c) => c.id);
      if (missing.length) setPeeked((p) => new Set([...p, ...missing]));
      const changed = changeOpen(ct && !open.has(ct) ? new Set([...open, ct]) : open) || missing.length > 0;
      if (view.level !== 2) return navigate(SYSTEM, id);
      setSelection({ kind: "component", id });
      setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === id })));
      if (changed) pendingFit.current = { node: id, padding: 0.6 };
      else void flow.fitView({ nodes: [{ id }], duration: 300, padding: 0.6, maxZoom: 1.2 });
    },
    [state, analysis, open, peeked, view.level, changeOpen, navigate, setSelection, setNodes, flow],
  );

  // Selecting something takes the canvas to it: on the system canvas its container opens; in a container's own
  // view, a component inside is shown (peeked at if nested) and anything else goes back to the system canvas.
  const select = useCallback(
    (sel: Selection) => {
      if (sel.kind === "container") {
        // In a container's own view, a ghost stands for it: select it there without leaving.
        if (view.level === 3 && nodes.some((n) => n.type === "ghost" && (n.data as GhostNodeData).target === sel.id)) return setSelection(sel);
        if (view.level === 3) return navigate(SYSTEM, sel.id);
        setSelection(sel);
        setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === sel.id })));
        void flow.fitView({ nodes: [{ id: sel.id }], duration: 300, padding: 0.3, maxZoom: 1.2 });
        return;
      }
      if (sel.kind !== "component") return setSelection(sel);
      if (view.level === 3 && isInside(analysis, view.focus, sel.id)) {
        const roots = viewRoots(analysis, view.focus);
        const ancestors = analysis.map.components.filter((c) => isWithin(c.id, sel.id) && c.id !== sel.id && roots.some((r) => isWithin(r, c.id)));
        if (ancestors.some((c) => !peeked.has(c.id))) setPeeked((p) => new Set([...p, ...ancestors.map((c) => c.id)]));
        return navigate(view, sel.id);
      }
      reveal(sel.id);
    },
    [analysis, view, navigate, setSelection, peeked, nodes, flow, setNodes, reveal],
  );

  // A component just created, or just made from a container (`plain`): shown once the map has reloaded with it, since
  // the container it's drawn in is only known then.
  const [arriving, setArriving] = useState<{ id: string; plain?: boolean }>();
  useEffect(() => {
    if (!arriving || !analysis.map.components.some((c) => c.id === arriving.id)) return;
    const isContainer = !!containerById(analysis, arriving.id);
    if (arriving.plain && isContainer) return;
    setArriving(undefined);
    select({ kind: isContainer ? "container" : "component", id: arriving.id });
  }, [arriving, analysis, select]);

  /**
   * Enter, or double-click on a container. On the system canvas: a container opens or closes in place, a component with nested
   * components shows them inside it. In a container's own view: drills in. A leaf is selected.
   */
  const drill = useCallback(
    (id: string) => {
      if (view.level === 2) {
        if (containerById(analysis, id)) return toggleOpen(id);
        if (analysis.map.components.some((c) => c.parent === id) && nodes.some((n) => n.id === id)) return glidePeek(id);
        return select({ kind: "component", id });
      }
      if (canDrill(analysis, id)) navigate({ level: 3, focus: id });
      else select({ kind: "component", id });
    },
    [analysis, view.level, nodes, navigate, select, toggleOpen, glidePeek],
  );
  /** Double-click on a component: edit it in the inspector, showing the inspector if it's hidden. The canvas stays put. */
  const editComponent = useCallback(
    (id: string) => {
      if (!panes.inspector) setPanes({ ...panes, inspector: true });
      setSelection({ kind: "component", id });
      // Another repo's component is only edited there: its summary shows instead.
      if (editableHere(analysis, id)) setEditing(true);
    },
    [analysis, panes, setPanes, setSelection],
  );
  // L4: code opens in the user's own editor; a notice (too many files, editor not found) shows as a toast.
  const [toast, setToast] = useState<string>();
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(undefined), 7000);
    return () => clearTimeout(t);
  }, [toast]);
  const report = useCallback((p: Promise<{ notice?: string }>) => void p.then((r) => r.notice && setToast(r.notice), (e) => setToast(errorText(e))), []);
  const codeActions: CodeActions = useMemo(
    () => ({
      openCode: (id) => report(window.codemap.openCode(id)),
      openFile: (file, line) => report(window.codemap.openFile(file, line)),
      drill: (id) => drill(id),
    }),
    [report, drill],
  );
  const goUp = useCallback(() => {
    if (view.level === 2) {
      // On the system canvas: from a component up to its open container, then close the container.
      if (selection?.kind === "component") {
        const ct = containerFor(state, selection.id);
        if (ct && open.has(ct)) return select({ kind: "container", id: ct });
      }
      if (selection?.kind === "container" && open.has(selection.id)) toggleOpen(selection.id);
      return;
    }
    const up = parentView(analysis, view);
    if (!up) return;
    // Up from a container's own view: back to the system canvas with that container open, as you left it.
    if (up.view.level === 2 && up.select && containerById(analysis, up.select)) changeOpen(new Set([...open, up.select]));
    navigate(up.view, up.select);
  }, [analysis, view, navigate, selection, state, open, select, toggleOpen, changeOpen]);

  // Keys (never while typing or in a dialog): Enter or ⌘↓ drills in, Esc, Backspace or ⌘↑ goes up,
  // Delete or ⌘⌫ asks to delete the selected component or container, ⌘K jumps anywhere, ⌘O (or Enter on a leaf) opens its code.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable]") || creating || deleting || connecting || editing || describing || jumping || editingCodebase) return;
      const mod = e.metaKey || e.ctrlKey;
      const component = selection?.kind === "component" ? selection.id : undefined;
      const drillable = component ?? (selection?.kind === "container" ? selection.id : undefined);
      // A component or a virtual container of this map; Ungrouped and whole codebases aren't components.
      const deletable = drillable && analysis.map.components.some((c) => c.id === drillable) && editableHere(analysis, drillable) ? drillable : undefined;
      if (mod && e.key === "\\") setPanes(panes.side || panes.inspector ? { side: false, inspector: false } : { side: true, inspector: true });
      else if (mod && e.code === "KeyB" && e.altKey) setPanes({ ...panes, inspector: !panes.inspector });
      else if (mod && e.code === "KeyB") setPanes({ ...panes, side: !panes.side });
      else if (mod && e.key.toLowerCase() === "k") setJumping(true);
      else if (mod && e.key.toLowerCase() === "o" && component) codeActions.openCode(component);
      // Enter on a selected component with nothing nested opens its code (drilling stops at a leaf).
      else if (component && e.key === "Enter" && !canDrill(analysis, component)) codeActions.openCode(component);
      // On the system canvas ⌘↓ shows a container, or a component with nested ones, on its own (Focus).
      else if (drillable && mod && e.key === "ArrowDown" && view.level === 2 && (containerById(analysis, drillable) || canDrill(analysis, drillable))) navigate({ level: 3, focus: drillable });
      else if (drillable && (e.key === "Enter" || (mod && e.key === "ArrowDown"))) drill(drillable);
      // The Mac's delete key is Backspace, which goes up on its own; with ⌘ it deletes, as in Finder.
      else if (deletable && (e.key === "Delete" || (mod && e.key === "Backspace"))) setDeleting(deletable);
      else if (e.key === "Escape" || e.key === "Backspace" || (mod && e.key === "ArrowUp")) goUp();
      else if (e.key === " " && component && analysis.map.components.some((c) => c.parent === component)) glidePeek(component);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selection, creating, deleting, connecting, editing, describing, jumping, editingCodebase, drill, goUp, glidePeek, analysis, codeActions, panes, setPanes, view.level, navigate]);

  // New components go inside the view's focus when it's a component (a virtual container, or a component drilled into).
  // Repo setup lives in Settings → Repos (spec §7).
  const systemActions = useMemo(() => ({ addCodebase: () => setSettings(true), toggleOpen, manageRepos: () => setSettings(true) }), [toggleOpen]);
  // On the system canvas the primary action asks what to make (a component, a container or a repo), unless you're working inside an open one: then a
  // component goes in it (a virtual container is a component; a codebase or Ungrouped takes top-level ones).
  const workingIn =
    view.level === 2
      ? selection?.kind === "container" && open.has(selection.id)
        ? selection.id
        : selection?.kind === "component"
          ? containerFor(state, selection.id)
          : undefined
      : undefined;
  const newHere =
    view.level === 2
      ? workingIn
        ? analysis.map.components.some((c) => c.id === workingIn)
          ? { parent: workingIn }
          : workingIn.startsWith("codebase:") && workingIn !== "codebase:."
            ? { codebase: workingIn.slice("codebase:".length) }
            : {}
        : { container: true }
      : view.level === 3 && analysis.map.components.some((c) => c.id === view.focus)
        ? { parent: view.focus }
        : {};

  const errors = analysis.findings.filter((f) => f.severity === "error").length;
  const warnings = analysis.findings.filter((f) => f.severity === "warning").length;

  return (
    <div className={`app${panes.side ? "" : " hide-side"}${panes.inspector ? "" : " hide-inspector"}`}>
      <header className="topbar">
        <PaneToggle side="left" shown={panes.side} keys="⌘B" onClick={() => setPanes({ ...panes, side: !panes.side })} />
        <div className="brand">Codemap</div>
        <Breadcrumb analysis={analysis} view={view} onNavigate={navigate} />
        <MapSwitcher compact label={analysis.map.systemLabel} root={state.root} mapRoot={analysis.config.mapRoot} />
        <LevelChip analysis={analysis} view={view} onNavigate={navigate} />
        {view.level === 2 && analysis.containers.length > 1 && (
          <div className="expand-all">
            <button
              className="button button-quiet button-small"
              disabled={open.size === analysis.containers.length}
              onClick={() => {
                changeOpen(new Set(analysis.containers.map((c) => c.id)));
                pendingFit.current = {};
              }}
            >
              Expand all
            </button>
            <button
              className="button button-quiet button-small"
              disabled={open.size === 0}
              onClick={() => {
                changeOpen(new Set());
                pendingFit.current = {};
              }}
            >
              Collapse all
            </button>
          </div>
        )}
        <div className="spacer" />
        <div className="chips">
          <button className={`chip ${errors ? "chip-error" : "chip-ok"}`} onClick={() => setSelection(undefined)}>
            {errors ? `${errors} error${errors === 1 ? "" : "s"}` : "checks clear"}
          </button>
          {warnings > 0 && (
            <button className="chip chip-warning" onClick={() => setSelection(undefined)}>
              {warnings} warning{warnings === 1 ? "" : "s"}
            </button>
          )}
          <span className="chip">{analysis.unmapped.length} unmapped</span>
        </div>
        <div className="actions">
          <button className="button" onClick={() => setCreating(newHere)}>
            {"container" in newHere ? "+ New…" : "+ New component"}
          </button>
          <button className="button button-quiet" onClick={() => window.codemap.refresh()} disabled={state.running}>
            {state.running ? "Check…" : "Run checks"}
          </button>
          <button className="button button-quiet" onClick={() => setSettings(true)} title={analysis.workspace ? `Workspace ${analysis.workspace.name}: its repos` : "Repos and workspaces"}>
            {analysis.workspace ? `⚙ ${analysis.workspace.name}` : "⚙ Settings"}
          </button>
        </div>
        <PaneToggle side="right" shown={panes.inspector} keys="⌘⌥B" onClick={() => setPanes({ ...panes, inspector: !panes.inspector })} />
      </header>
      <Sidebar
        analysis={analysis}
        changes={state.changes ?? []}
        selection={selection}
        onSelect={select}
        onNewComponent={() => setCreating(newHere)}
        onMoved={(id) => select({ kind: "component", id })}
        onCodebase={(c) => setEditingCodebase({ codebase: c })}
        onManageRepos={() => setSettings(true)}
        view={view}
        onNavigate={navigate}
        onOpenContainer={(id) => (view.level === 2 && open.has(id) ? select({ kind: "container", id }) : toggleOpen(id))}
      />
      <main className="canvas" ref={canvasRef}>
        <SystemActionsContext.Provider value={systemActions}>
        <PeekContext.Provider value={glidePeek}>
        <PickLine.Provider value={pickLine}>
        <ResizedContext.Provider value={resized}>
        <ReactFlow
          nodes={shownNodes}
          edges={shownEdges}
          onNodeMouseEnter={(_, n) => (n.type === "component" || n.type === "container") && setHovered(n.id)}
          onNodeMouseLeave={() => setHovered(undefined)}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeClick={(_, n) => {
            // A ghost selects what it stands for, here: the inspector shows its summary without leaving the view.
            if (n.type === "ghost") {
              const target = (n.data as GhostNodeData).target;
              const isComponent = analysis.map.components.some((c) => c.id === target);
              return setSelection(isComponent ? { kind: "component", id: target } : { kind: "container", id: target });
            }
            if (n.type === "frame") return;
            if (n.type === "container") return setSelection({ kind: "container", id: n.id });
            if (selection?.kind !== "component" || selection.id !== n.id) setSelection({ kind: "component", id: n.id });
          }}
          onNodeDragStop={(_, n) => {
            setNodes(reframe);
            place(n);
          }}
          // Double-click edits a component; it opens or closes a container, and goes to what a ghost stands for.
          onNodeDoubleClick={(_, n) => {
            if (n.type === "component") editComponent(n.id);
            else if (n.type === "ghost") drill((n.data as GhostNodeData).target);
            else if (n.type === "container") drill(n.id);
          }}
          zoomOnDoubleClick={false}
          onEdgeClick={(_, e) => setSelection({ kind: e.data!.rollup ? "rollup" : "line", from: e.data!.from, to: e.data!.to })}
          onPaneClick={(e) => {
            if (e.detail === 2) setCreating(newHere);
            else setSelection(undefined);
          }}
          // Connections are drawn by hand only while planning (one end is a planned component, or the line is
          // for an open goal; the dialog picks which), or across codebases (code in this repo can't show those).
          nodesConnectable
          isValidConnection={(c) =>
            // Between components, virtual containers included; not ghosts, Ungrouped or a whole codebase.
            analysis.map.components.some((b) => b.id === c.source) &&
            analysis.map.components.some((b) => b.id === c.target) &&
            !isWithin(c.source, c.target) &&
            !isWithin(c.target, c.source)
            // Between built components the dialog plans the connection for a goal, and can add one.
          }
          // A new connection is planned (for a goal or a planned component): show it.
          onConnect={(c: Connection) => {
            setShow("planned");
            setConnecting(connectSeed(c));
          }}
          deleteKeyCode={null}
          edgesFocusable
          fitView
          fitViewOptions={{ padding: 0.2, maxZoom: 1.2 }}
          minZoom={0.1}
          maxZoom={4}
          snapToGrid
          snapGrid={[8, 8]}
          proOptions={{ hideAttribution: true }}
          onError={(code, message) => console.warn(`react-flow ${code}: ${message}`)}
        >
          <Background gap={16} />
          <EdgePrompts
            canvas={canvasRef}
            level={view.level}
            onBack={goUp}
            tooBig={view.level === 2 && tooBig && open.has(tooBig) ? (containerById(analysis, tooBig)?.label ?? tooBig) : undefined}
            onFocus={() => tooBig && navigate({ level: 3, focus: tooBig })}
          />
          <Controls showInteractive={false} />
          <MiniMap pannable zoomable className="minimap" />
        </ReactFlow>
        </ResizedContext.Provider>
        </PickLine.Provider>
        </PeekContext.Provider>
        </SystemActionsContext.Provider>
        <Legend show={show} onShow={setShow} showLibraryUse={showLibraryUse} onToggleLibraryUse={setShowLibraryUse} />
      </main>
      <CodeActionsContext.Provider value={codeActions}>
      <Inspector onNewComponent={setCreating} onMadeComponent={(id) => setArriving({ id, plain: true })} onDelete={setDeleting} onDescribe={setDescribing} editing={editing} setEditing={setEditing} state={state} analysis={analysis} selection={selection} onSelect={select} open={open} onToggleOpen={toggleOpen} onFocus={(id) => navigate({ level: 3, focus: id })} />
      </CodeActionsContext.Provider>
      {toast && (
        <div className="toast" role="status" onClick={() => setToast(undefined)}>
          {toast}
        </div>
      )}
      {creating && (
        <NewComponentDialog
          analysis={analysis}
          seed={creating}
          onClose={() => setCreating(undefined)}
          onCreated={(id) => {
            setCreating(undefined);
            if (id.startsWith("codebase:")) select({ kind: "container", id });
            else setArriving({ id });
          }}
        />
      )}
      {describing && (
        <DescribeDialog
          analysis={analysis}
          component={describing}
          proposal={state.describe?.component === describing ? state.describe : undefined}
          onClose={() => setDescribing(undefined)}
          onWritten={() => {
            setDescribing(undefined);
            select({ kind: "component", id: describing });
          }}
        />
      )}
      {jumping && (
        <JumpDialog
          analysis={analysis}
          onClose={() => setJumping(false)}
          onJump={(t) => {
            setJumping(false);
            if (t.kind === "container") {
              if (view.level !== 2 || !open.has(t.id)) toggleOpen(t.id);
              else select({ kind: "container", id: t.id });
            } else select({ kind: "component", id: t.id });
          }}
        />
      )}
      {editingCodebase && <CodebaseDialog analysis={analysis} codebase={editingCodebase.codebase} onClose={() => setEditingCodebase(undefined)} />}
      {settings && <SettingsDialog state={state} analysis={analysis} onClose={() => setSettings(false)} />}
      {connecting && (
        <ConnectDialog
          analysis={analysis}
          seed={connecting}
          onClose={() => setConnecting(undefined)}
          onConnected={(l) => {
            setConnecting(undefined);
            setSelection({ kind: "line", from: l.from, to: l.to });
          }}
        />
      )}
      {deleting && (
        <DeleteComponentDialog
          id={deleting}
          onClose={() => setDeleting(undefined)}
          onDeleted={() => {
            setDeleting(undefined);
            setSelection(undefined);
          }}
        />
      )}
      <footer className="bottombar">
        <span className={errors ? "text-error" : "text-ok"}>{errors ? "✖ checks failed" : "✔ checks clear"}</span>
        <span>
          {analysis.edges.length} references · {analysis.durationMs}ms
        </span>
        <span>last run {new Date(state.ranAt).toLocaleTimeString()}</span>
        <span className="spacer" />
        <span>{state.running ? "check…" : "watching for changes"}</span>
        <span className="version" title="Codemap editor version">Codemap v{state.version}</span>
      </footer>
    </div>
  );
}

export function App() {
  const [state, setState] = useState<EditorState>();
  useEffect(() => window.codemap.onState(setState), []);

  if (!state) return <div className="splash">Opening map…</div>;
  if (state.error && !state.analysis) {
    return (
      <div className="splash">
        <div>
          <p className="text-error">Couldn't read the map in {state.root}:</p>
          <pre>{state.error}</pre>
          <button className="button" onClick={() => window.codemap.refresh()}>
            Retry
          </button>
        </div>
      </div>
    );
  }
  if (!state.analysis) return <div className="splash">Taking checks…</div>;
  return (
    <ReactFlowProvider>
      <Editor state={state} />
    </ReactFlowProvider>
  );
}
