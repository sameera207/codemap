import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Edge,
  type Node,
} from "@xyflow/react";
import type { EditorState, PortolanBridge } from "../shared/state";
import { BoxNode } from "./BoxNode";
import { buildGraph, type BoxNodeData, type LineEdgeData } from "./graph";
import { Inspector } from "./Inspector";
import { Sidebar } from "./Sidebar";

declare global {
  interface Window {
    portolan: PortolanBridge;
  }
}

export type Selection = { kind: "box"; id: string } | { kind: "line"; from: string; to: string } | { kind: "file"; file: string };

const nodeTypes = { box: BoxNode };

function Legend() {
  return (
    <div className="legend">
      <span>
        <i className="swatch swatch-present" /> declared, in code
      </span>
      <span>
        <i className="swatch swatch-declared" /> declared, not yet in code
      </span>
      <span>
        <i className="swatch swatch-violation" /> violation
      </span>
      <span>
        <i className="swatch swatch-uses" /> library use
      </span>
    </div>
  );
}

function Editor({ state }: { state: EditorState }) {
  const analysis = state.analysis!;
  // Rebuild only when soundings produce a new result, not when `running` toggles.
  const graph = useMemo(() => buildGraph(state), [state.analysis, state.layout]);
  const [nodes, setNodes, onNodesChange] = useNodesState<Node<BoxNodeData>>(graph.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge<LineEdgeData>>(graph.edges);
  const [selection, setSelectionRaw] = useState<Selection>();
  // Lifted so double-clicking a box on the canvas can open the rename form in the inspector.
  const [editing, setEditing] = useState(false);
  const setSelection = useCallback((sel: Selection | undefined) => {
    setSelectionRaw(sel);
    setEditing(false);
  }, []);
  const flow = useReactFlow();

  // Keep positions the user dragged to during this session across live refreshes.
  useEffect(() => {
    // Reuse existing node objects so React Flow keeps their measured size and handle bounds;
    // replacing them outright drops every edge until the nodes are re-measured.
    setNodes((current) => {
      const existing = new Map(current.map((n) => [n.id, n]));
      return graph.nodes.map((n) => {
        const prev = existing.get(n.id);
        return prev ? { ...prev, data: n.data, style: n.style, parentId: n.parentId } : n;
      });
    });
    setEdges(graph.edges);
  }, [graph, setNodes, setEdges]);

  const select = useCallback(
    (sel: Selection) => {
      setSelection(sel);
      if (sel.kind === "box") {
        setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === sel.id })));
        void flow.fitView({ nodes: [{ id: sel.id }], duration: 300, padding: 0.6, maxZoom: 1.2 });
      }
    },
    [flow, setNodes, setSelection],
  );

  const errors = analysis.findings.filter((f) => f.severity === "error").length;
  const warnings = analysis.findings.filter((f) => f.severity === "warning").length;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">Portolan</div>
        <div className="repo" title={state.root}>
          {state.root}/<b>{analysis.config.chartRoot}</b>
        </div>
        <div className="chips">
          <button className={`chip ${errors ? "chip-error" : "chip-ok"}`} onClick={() => setSelection(undefined)}>
            {errors ? `${errors} error${errors === 1 ? "" : "s"}` : "soundings clear"}
          </button>
          {warnings > 0 && (
            <button className="chip chip-warning" onClick={() => setSelection(undefined)}>
              {warnings} warning{warnings === 1 ? "" : "s"}
            </button>
          )}
          <span className="chip">{analysis.uncharted.length} uncharted</span>
        </div>
        <div className="actions">
          <button className="button" onClick={() => window.portolan.refresh()} disabled={state.running}>
            {state.running ? "Sounding…" : "Run soundings"}
          </button>
          <button className="button button-quiet" onClick={() => window.portolan.openRepo()}>
            Open repo…
          </button>
        </div>
      </header>
      <Sidebar analysis={analysis} selection={selection} onSelect={select} />
      <main className="canvas">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeClick={(_, n) => {
            if (selection?.kind !== "box" || selection.id !== n.id) setSelection({ kind: "box", id: n.id });
          }}
          onNodeDoubleClick={(_, n) => {
            setSelection({ kind: "box", id: n.id });
            setEditing(true);
          }}
          zoomOnDoubleClick={false}
          onEdgeClick={(_, e) => setSelection({ kind: "line", from: e.data!.from, to: e.data!.to })}
          onPaneClick={() => setSelection(undefined)}
          nodesConnectable={false}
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
        <Legend />
      </main>
      <Inspector editing={editing} setEditing={setEditing} state={state} analysis={analysis} selection={selection} onSelect={select} />
      <footer className="bottombar">
        <span className={errors ? "text-error" : "text-ok"}>{errors ? "✖ soundings failed" : "✔ soundings clear"}</span>
        <span>
          {analysis.edges.length} references · {analysis.durationMs}ms
        </span>
        <span>last run {new Date(state.ranAt).toLocaleTimeString()}</span>
        <span className="spacer" />
        <span>{state.running ? "sounding…" : "watching for changes"}</span>
      </footer>
    </div>
  );
}

export function App() {
  const [state, setState] = useState<EditorState>();
  useEffect(() => window.portolan.onState(setState), []);

  if (!state) return <div className="splash">Opening chart…</div>;
  if (state.error && !state.analysis) {
    return (
      <div className="splash">
        <div>
          <p className="text-error">Couldn't read the chart in {state.root}:</p>
          <pre>{state.error}</pre>
          <button className="button" onClick={() => window.portolan.refresh()}>
            Retry
          </button>
        </div>
      </div>
    );
  }
  if (!state.analysis) return <div className="splash">Taking soundings…</div>;
  return (
    <ReactFlowProvider>
      <Editor state={state} />
    </ReactFlowProvider>
  );
}
