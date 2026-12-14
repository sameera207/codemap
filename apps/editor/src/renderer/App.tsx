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
import { absoluteRects, buildGraph, changeScope, hasOpenGoals, lineKey, isCross, isPlanned, isWithin, nearestSides, type ComponentNodeData, type LineEdgeData } from "./graph";
import { Inspector } from "./Inspector";
import { ConnectDialog, type ConnectSeed } from "./ConnectDialog";
import { DeleteComponentDialog } from "./DeleteComponentDialog";
import { NewComponentDialog, type NewComponentSeed } from "./NewComponentDialog";
import { Sidebar } from "./Sidebar";
import { CodebaseDialog } from "./CodebaseDialog";
import { MapSwitcher } from "./MapSwitcher";
import { DescribeDialog } from "./DescribeDialog";
import type { Codebase } from "@codemap/core";

declare global {
  interface Window {
    codemap: CodemapBridge;
  }
}

export type Selection = { kind: "component"; id: string } | { kind: "line"; from: string; to: string } | { kind: "file"; file: string } | { kind: "change"; id: string };

const nodeTypes = { component: ComponentNode };

/** A drag between two handles: the port comes from a port handle (`port:<name>`), if either end used one. */
function connectSeed(c: Connection): ConnectSeed {
  const port = (h: string | null | undefined) => (h?.startsWith("port:") ? h.slice(5) : undefined);
  return { from: c.source, to: c.target, via: port(c.targetHandle) ?? port(c.sourceHandle) };
}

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
  const graph = useMemo(() => buildGraph(state, { showLibraryUse }), [state.analysis, state.layout, state.changes, showLibraryUse]);
  const [nodes, setNodes, onNodesChange] = useNodesState<Node<ComponentNodeData>>(graph.nodes);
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
  // `codemap open --change <id>` (at launch, or to an editor already open) selects that change.
  const focusAt = state.focus?.at;
  useEffect(() => {
    const change = state.focus?.change;
    if (change && state.analysis?.map.changes.some((c) => c.id === change)) setSelection({ kind: "change", id: change });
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
      : selection?.kind === "line"
        ? { line: { from: selection.from, to: selection.to } }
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
    return nodes.map((n) => (lit(n.id) ? n : { ...n, className: "dimmed" }));
  }, [nodes, shownEdges]);

  // Components the user dragged this session keep their spot; the rest follow the fresh auto-layout,
  // so a newly created component doesn't land on top of one still sitting at its old position.
  const dragged = useRef(new Set<string>());
  useEffect(() => {
    // Reuse existing node objects so React Flow keeps their measured size and handle bounds;
    // replacing them outright drops every edge until the nodes are re-measured.
    setNodes((current) => {
      const existing = new Map(current.map((n) => [n.id, n]));
      return graph.nodes.map((n) => {
        const prev = existing.get(n.id);
        if (!prev) return n;
        return { ...prev, data: n.data, style: n.style, parentId: n.parentId, position: dragged.current.has(n.id) ? prev.position : n.position };
      });
    });
    setEdges(graph.edges);
  }, [graph, setNodes, setEdges]);

  const select = useCallback(
    (sel: Selection) => {
      setSelection(sel);
      if (sel.kind === "component") {
        setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === sel.id })));
        void flow.fitView({ nodes: [{ id: sel.id }], duration: 300, padding: 0.6, maxZoom: 1.2 });
      }
    },
    [flow, setNodes, setSelection],
  );

  // Delete/Backspace on a selected component asks to delete it (never while typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable]") || creating || deleting || connecting || editing || describing) return;
      if ((e.key === "Delete" || e.key === "Backspace") && selection?.kind === "component") {
        e.preventDefault();
        setDeleting(selection.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selection, creating, deleting, connecting, editing, describing]);

  const errors = analysis.findings.filter((f) => f.severity === "error").length;
  const warnings = analysis.findings.filter((f) => f.severity === "warning").length;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">Codemap</div>
        <MapSwitcher label={analysis.map.systemLabel} root={state.root} mapRoot={analysis.config.mapRoot} />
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
          <button className="button" onClick={() => setCreating({})}>
            + New component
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
        onNewComponent={() => setCreating({})}
        onMoved={(id) => select({ kind: "component", id })}
        onCodebase={(c) => setEditingCodebase({ codebase: c })}
      />
      <main className="canvas">
        <ReactFlow
          nodes={shownNodes}
          edges={shownEdges}
          onNodeMouseEnter={(_, n) => setHovered(n.id)}
          onNodeMouseLeave={() => setHovered(undefined)}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeClick={(_, n) => {
            if (selection?.kind !== "component" || selection.id !== n.id) setSelection({ kind: "component", id: n.id });
          }}
          onNodeDragStop={(_, n) => dragged.current.add(n.id)}
          onNodeDoubleClick={(_, n) => {
            setSelection({ kind: "component", id: n.id });
            setEditing(true);
          }}
          zoomOnDoubleClick={false}
          onEdgeClick={(_, e) => setSelection({ kind: "line", from: e.data!.from, to: e.data!.to })}
          onPaneClick={(e) => {
            if (e.detail === 2) setCreating({});
            else setSelection(undefined);
          }}
          // Connections are drawn by hand only while planning (one end is a planned component, or the line is
          // for an open goal; the dialog picks which), or across codebases (code in this repo can't show those).
          nodesConnectable
          isValidConnection={(c) =>
            !!c.source &&
            !!c.target &&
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
          fitViewOptions={{ padding: 0.2 }}
          minZoom={0.1}
          snapToGrid
          snapGrid={[8, 8]}
          proOptions={{ hideAttribution: true }}
          onError={(code, message) => console.warn(`react-flow ${code}: ${message}`)}
        >
          <Background gap={16} />
          <Controls showInteractive={false} />
          <MiniMap pannable zoomable className="minimap" />
        </ReactFlow>
        <Legend showLibraryUse={showLibraryUse} onToggleLibraryUse={setShowLibraryUse} />
      </main>
      <Inspector onNewComponent={setCreating} onDelete={setDeleting} onDescribe={setDescribing} editing={editing} setEditing={setEditing} state={state} analysis={analysis} selection={selection} onSelect={select} />
      {creating && (
        <NewComponentDialog
          analysis={analysis}
          seed={creating}
          onClose={() => setCreating(undefined)}
          onCreated={(id) => {
            setCreating(undefined);
            setSelection({ kind: "component", id });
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
