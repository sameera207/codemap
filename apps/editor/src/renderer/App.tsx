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
import { absoluteRects, BAND_ID, buildGraph, changeScope, frameLayout, hasOpenGoals, isGhostId, lineKey, isCross, isPlanned, isWithin, nearestSides, type CanvasNode, type GhostNodeData, type LineEdgeData } from "./graph";
import { BandNode, GhostNode, PeekContext } from "./FrameNodes";
import { ContainerNode, FrameNode, SystemActionsContext } from "./ContainerNodes";
import { buildSystemGraph } from "./systemGraph";
import { CodeActionsContext, type CodeActions } from "./CodeActions";
import { playTransition, type TransitionKind } from "./transition";
import { EdgePrompts } from "./EdgePrompts";
import { Inspector } from "./Inspector";
import { ConnectDialog, type ConnectSeed } from "./ConnectDialog";
import { DeleteComponentDialog } from "./DeleteComponentDialog";
import { NewComponentDialog, type NewComponentSeed } from "./NewComponentDialog";
import { Sidebar } from "./Sidebar";
import { CodebaseDialog } from "./CodebaseDialog";
import { MapSwitcher } from "./MapSwitcher";
import { DescribeDialog } from "./DescribeDialog";
import { Breadcrumb, JumpDialog, LevelChip } from "./Navigation";
import { canDrill, containerById, isInside, openTarget, parentView, sameView, startView, viewExists, viewKey, viewOf, viewRoots, type View } from "./views";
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

/** What the canvas is focused on: lines touching it stay lit, the rest dim. */
type Focus = { component: string } | { line: { from: string; to: string } } | { change: string };

function Legend({ showLibraryUse, onToggleLibraryUse }: { showLibraryUse: boolean; onToggleLibraryUse(v: boolean): void }) {
  return (
    <div className="legend">
      <span>
        <i className="swatch swatch-present" /> declared, in code
      </span>
      <span>
        <i className="swatch swatch-types" /> types only
      </span>
      <span>
        <i className="swatch swatch-declared" /> declared, not yet in code
      </span>
      <span>
        <i className="swatch swatch-planned" /> planned connection
      </span>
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
      <span>
        <i className="swatch-component-planned" /> planned component
      </span>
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
  // Components whose nested components are shown inside them (peek), this session.
  const [peeked, setPeeked] = useState<ReadonlySet<string>>(() => new Set());
  const togglePeek = useCallback((id: string) => setPeeked((p) => {
    const next = new Set(p);
    if (!next.delete(id)) next.add(id);
    return next;
  }), []);
  const graph = useMemo(
    () => (view.level === 2 ? buildSystemGraph(state) : buildGraph(state, { showLibraryUse }, view, peeked)),
    [state.analysis, state.layout, state.changes, showLibraryUse, viewKey(view), view.level, peeked],
  );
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
    const { view: to, select: sel } = target;
    if (sel?.kind === "change") {
      navigate(to);
      setSelection({ kind: "change", id: sel.id });
    } else if (sel?.kind === "container") select({ kind: "container", id: sel.id });
    else if (sel) navigate(to, sel.id);
    else navigate(to);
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

  const shownEdges = useMemo(() => {
    const edges = routedEdges;
    if (!focus) return edges;
    const lit = (e: Edge<LineEdgeData>) =>
      "change" in focus
        ? !!scope?.lines.has(lineKey(e.data!))
        : "component" in focus
          ? isWithin(focus.component, e.data!.from) || isWithin(focus.component, e.data!.to)
          : e.data!.from === focus.line.from && e.data!.to === focus.line.to;
    return edges.map((e) =>
      lit(e) ? { ...e, className: `${e.className} focused`, label: e.data!.focusLabel, zIndex: 1000 } : { ...e, className: `${e.className} dimmed`, label: undefined },
    );
  }, [routedEdges, focus && JSON.stringify(focus)]);

  const shownNodes = useMemo(() => {
    if (!focus) return nodes;
    const ends = new Set<string>();
    for (const e of shownEdges) if (e.className?.includes("focused")) ends.add(e.source).add(e.target);
    if ("component" in focus) ends.add(focus.component);
    if (scope) for (const id of scope.components) ends.add(id);
    // A group stays lit when anything inside it is.
    const lit = (id: string) => [...ends].some((x) => isWithin(id, x) || isWithin(x, id));
    return nodes.map((n) => (n.id === BAND_ID || lit(n.id) ? n : { ...n, className: "dimmed" }));
  }, [nodes, shownEdges]);

  // Components the user dragged this session keep their spot; the rest follow the fresh auto-layout,
  // so a newly created component doesn't land on top of one still sitting at its old position.
  // Keyed by view, since a component can be a box in one view and nested in another.
  const dragged = useRef(new Set<string>());
  const shownView = useRef(viewKey(view));
  // Fit the canvas to a node (or the whole view) once the next view's nodes are in.
  // Fit the next view once it's drawn: on `node`, or the whole view. A transition asks for an instant fit and is
  // told when it's done, so it can measure the box it shrinks into.
  const pendingFit = useRef<{ node?: string; instant?: boolean; done?: () => void } | undefined>(undefined);
  const canvasRef = useRef<HTMLElement>(null);
  const transitioning = useRef(false);
  useEffect(() => {
    const changedView = shownView.current !== viewKey(view);
    shownView.current = viewKey(view);
    // Reuse existing node objects so React Flow keeps their measured size and handle bounds;
    // replacing them outright drops every edge until the nodes are re-measured. A new view starts fresh.
    setNodes((current) => {
      if (changedView) return graph.nodes.map((n) => ({ ...n, selected: n.id === pendingFit.current?.node }));
      const existing = new Map(current.map((n) => [n.id, n]));
      return reframe(graph.nodes.map((n) => {
        const prev = existing.get(n.id);
        if (!prev) return n;
        return { ...prev, data: n.data, style: n.style, parentId: n.parentId, extent: n.extent, position: dragged.current.has(`${viewKey(view)}\0${n.id}`) ? prev.position : n.position } as CanvasNode;
      }));
    });
    setEdges(graph.edges);
    const fit = pendingFit.current;
    if (fit) {
      pendingFit.current = undefined;
      // After React Flow has measured the new nodes.
      requestAnimationFrame(() => {
        const duration = fit.instant ? 0 : undefined;
        void flow
          .fitView(fit.node ? { nodes: [{ id: fit.node }], duration: duration ?? 300, padding: 0.6, maxZoom: 1.2 } : { padding: 0.2, duration: duration ?? 200, maxZoom: 1.2 })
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

  // A component drawn in another view takes the canvas there first; one nested out of sight here is peeked at.
  const select = useCallback(
    (sel: Selection) => {
      // A container is a box at L2: go there and select it, unless it's already a ghost on this canvas.
      if (sel.kind === "container") {
        const ghostHere = nodes.some((n) => n.type === "ghost" && (n.data as GhostNodeData).target === sel.id);
        if (view.level === 2 || !ghostHere) {
          navigate({ level: 2 }, undefined);
          setSelection(sel);
          setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === sel.id })));
          pendingFit.current = { node: sel.id };
          if (view.level === 2) void flow.fitView({ nodes: [{ id: sel.id }], duration: 300, padding: 0.6, maxZoom: 1.2 });
          return;
        }
        return setSelection(sel);
      }
      if (sel.kind !== "component") return setSelection(sel);
      const here = view.level === 3 && isInside(analysis, view.focus, sel.id);
      if (here && view.level === 3) {
        const roots = viewRoots(analysis, view.focus);
        const ancestors = analysis.map.components.filter((c) => isWithin(c.id, sel.id) && c.id !== sel.id && roots.some((r) => isWithin(r, c.id)));
        if (ancestors.some((c) => !peeked.has(c.id))) setPeeked((p) => new Set([...p, ...ancestors.map((c) => c.id)]));
      }
      const there = here ? view : viewOf(analysis, sel.id);
      if (there) navigate(there, sel.id);
      else if (canDrill(analysis, sel.id)) navigate({ level: 3, focus: sel.id });
      else setSelection(sel);
    },
    [analysis, view, navigate, setSelection, peeked, nodes, flow, setNodes],
  );

  /** Drill into a container or a component with nested components; a leaf is selected instead. */
  const drill = useCallback(
    (id: string) => {
      if (canDrill(analysis, id)) navigate({ level: 3, focus: id });
      else select({ kind: "component", id });
    },
    [analysis, navigate, select],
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
    const up = parentView(analysis, view);
    if (up) navigate(up.view, up.select);
  }, [analysis, view, navigate]);

  // Keys (never while typing or in a dialog): Enter or ⌘↓ drills in, Esc, Backspace or ⌘↑ goes up,
  // Delete asks to delete the selected component, ⌘K jumps anywhere, ⌘O (or Enter on a leaf) opens its code.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable]") || creating || deleting || connecting || editing || describing || jumping || editingCodebase) return;
      const mod = e.metaKey || e.ctrlKey;
      const component = selection?.kind === "component" ? selection.id : undefined;
      const drillable = component ?? (selection?.kind === "container" ? selection.id : undefined);
      if (mod && e.key.toLowerCase() === "k") setJumping(true);
      else if (mod && e.key.toLowerCase() === "o" && component) codeActions.openCode(component);
      // Enter on a selected component with nothing nested opens its code (drilling stops at a leaf).
      else if (component && e.key === "Enter" && !canDrill(analysis, component)) codeActions.openCode(component);
      else if (drillable && (e.key === "Enter" || (mod && e.key === "ArrowDown"))) drill(drillable);
      else if (e.key === "Escape" || e.key === "Backspace" || (mod && e.key === "ArrowUp")) goUp();
      else if (e.key === "Delete" && component) setDeleting(component);
      else if (e.key === " " && component && analysis.map.components.some((c) => c.parent === component)) togglePeek(component);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selection, creating, deleting, connecting, editing, describing, jumping, editingCodebase, drill, goUp, togglePeek, analysis, codeActions]);

  // New components go inside the view's focus when it's a component (a virtual container, or a component drilled into).
  const systemActions = useMemo(() => ({ addCodebase: () => setEditingCodebase({}) }), []);
  // At L2 the primary action makes a container instead.
  const newHere = view.level === 2 ? { container: true } : view.level === 3 && analysis.map.components.some((c) => c.id === view.focus) ? { parent: view.focus } : {};

  const errors = analysis.findings.filter((f) => f.severity === "error").length;
  const warnings = analysis.findings.filter((f) => f.severity === "warning").length;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">Codemap</div>
        <Breadcrumb analysis={analysis} view={view} onNavigate={navigate} />
        <MapSwitcher compact label={analysis.map.systemLabel} root={state.root} mapRoot={analysis.config.mapRoot} />
        <LevelChip analysis={analysis} view={view} onNavigate={navigate} />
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
            {view.level === 2 ? "+ New container" : "+ New component"}
          </button>
          <button className="button button-quiet" onClick={() => window.codemap.refresh()} disabled={state.running}>
            {state.running ? "Check…" : "Run checks"}
          </button>
        </div>
      </header>
      <Sidebar
        analysis={analysis}
        changes={state.changes ?? []}
        selection={selection}
        onSelect={select}
        onNewComponent={() => setCreating(newHere)}
        onMoved={(id) => select({ kind: "component", id })}
        onCodebase={(c) => setEditingCodebase({ codebase: c })}
        view={view}
        onNavigate={navigate}
      />
      <main className="canvas" ref={canvasRef}>
        <SystemActionsContext.Provider value={systemActions}>
        <PeekContext.Provider value={togglePeek}>
        <ReactFlow
          nodes={shownNodes}
          edges={shownEdges}
          onNodeMouseEnter={(_, n) => (n.type === "component" || n.type === "container") && setHovered(n.id)}
          onNodeMouseLeave={() => setHovered(undefined)}
          nodeTypes={nodeTypes}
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
            dragged.current.add(`${viewKey(view)}\0${n.id}`);
            setNodes(reframe);
            // The view's top-level boxes keep their place in .codemap/layout.json; nested ones follow auto-layout.
            if (!n.parentId) void window.codemap.savePosition(viewKey(view), n.id, n.position);
          }}
          // Double-click drills in; on a component with nothing nested, it selects it.
          onNodeDoubleClick={(_, n) => n.type !== "frame" && drill(n.type === "ghost" ? (n.data as GhostNodeData).target : n.id)}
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
            view.level === 3 &&
            !!c.source &&
            !!c.target &&
            !isGhostId(c.source) &&
            !isGhostId(c.target) &&
            !isWithin(c.source, c.target) &&
            !isWithin(c.target, c.source) &&
            (isPlanned(analysis.map.components, { from: c.source, to: c.target }) ||
              hasOpenGoals(analysis.map.components, { from: c.source, to: c.target }) ||
              isCross(analysis.map.components, analysis.map.codebases, { from: c.source, to: c.target }))
          }
          onConnect={(c: Connection) => setConnecting(connectSeed(c))}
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
            onOpen={(id) => navigate({ level: 3, focus: id })}
            onBack={() => navigate({ level: 2 }, view.level === 3 ? (analysis.containerOf[view.focus] ?? view.focus) : undefined)}
          />
          <Controls showInteractive={false} />
          <MiniMap pannable zoomable className="minimap" />
        </ReactFlow>
        </PeekContext.Provider>
        </SystemActionsContext.Provider>
        <Legend showLibraryUse={showLibraryUse} onToggleLibraryUse={setShowLibraryUse} />
      </main>
      <CodeActionsContext.Provider value={codeActions}>
      <Inspector onNewComponent={setCreating} onDelete={setDeleting} onDescribe={setDescribing} editing={editing} setEditing={setEditing} state={state} analysis={analysis} selection={selection} onSelect={select} onOpen={(id) => navigate({ level: 3, focus: id })} />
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
            select({ kind: "component", id });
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
            navigate(t.view, t.select);
          }}
        />
      )}
      {editingCodebase && <CodebaseDialog analysis={analysis} codebase={editingCodebase.codebase} onClose={() => setEditingCodebase(undefined)} />}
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
          onSelectComponent={(id) => {
            setDeleting(undefined);
            select({ kind: "component", id });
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
