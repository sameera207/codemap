import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyze, connectComponents, createComponent, moveComponent, readLayout, saveLayoutPosition, type Analysis } from "@codemap/core";
import { buildCanvas, containerFor, OPEN_HEADER, OPEN_PAD } from "../src/renderer/canvas.js";
import { buildGraph } from "../src/renderer/graph.js";
import { buildSystemGraph, CARD_H, CARD_W } from "../src/renderer/systemGraph.js";
import { pushApart } from "../src/renderer/pushApart.js";
import type { EditorState } from "../src/shared/state.js";

const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
const adapter = fileURLToPath(new URL("../../../node_modules/codemap-adapter-node/adapter.mjs", import.meta.url));
const opts = { showLibraryUse: false };

describe("pushApart", () => {
  it("pushes what's right of a grown box right, and what's below it down, keeping gaps", () => {
    const moved = pushApart([
      { id: "a", x: 0, y: 0, w0: 200, h0: 100, w: 500, h: 300 },
      { id: "right", x: 260, y: 20, w0: 200, h0: 100, w: 200, h: 100 },
      { id: "below", x: 0, y: 160, w0: 200, h0: 100, w: 200, h: 100 },
      { id: "far", x: 900, y: 900, w0: 50, h0: 50, w: 50, h: 50 },
    ]);
    expect(moved.get("a")).toEqual({ x: 0, y: 0 });
    expect(moved.get("right")).toEqual({ x: 560, y: 20 });
    expect(moved.get("below")).toEqual({ x: 0, y: 360 });
    expect(moved.get("far")).toEqual({ x: 900, y: 900 });
  });

  it("leaves everything in place when nothing grew", () => {
    const moved = pushApart([{ id: "a", x: 5, y: 6, w0: 10, h0: 10, w: 10, h: 10 }]);
    expect(moved.get("a")).toEqual({ x: 5, y: 6 });
  });

  it("clears the boxes a pushed box would land on, and moves nothing the second time", () => {
    const boxes = [
      { id: "a", x: 0, y: 0, w0: 200, h0: 100, w: 200, h: 400 },
      { id: "b", x: 20, y: 180, w0: 200, h0: 100, w: 200, h: 100 },
      { id: "c", x: 0, y: 460, w0: 200, h0: 100, w: 200, h: 100 },
    ];
    const moved = pushApart(boxes);
    expect(moved.get("b")).toEqual({ x: 20, y: 460 });
    expect(moved.get("c")).toEqual({ x: 0, y: 620 });
    expect(pushApart(boxes.map((b) => ({ ...b, ...moved.get(b.id)! })))).toEqual(moved);
  });

  it("separates boxes saved on top of each other", () => {
    const moved = pushApart([
      { id: "a", x: 0, y: 0, w0: 200, h0: 100, w: 200, h: 100 },
      { id: "b", x: 10, y: 60, w0: 200, h0: 100, w: 200, h: 100 },
    ]);
    expect(moved.get("b")!.y).toBeGreaterThan(100);
  });
});

describe("the system canvas, with containers expanded in place", () => {
  let root: string;
  let a: Analysis;
  let state: EditorState;
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "codemap-canvas-"));
    cpSync(fixture, root, { recursive: true });
    const config = join(root, ".codemap/config.yaml");
    writeFileSync(config, readFileSync(config, "utf8").replace("node ../../node_modules/codemap-adapter-node/adapter.mjs", `node ${adapter}`));
    createComponent(root, { id: "commerce", label: "Commerce", container: true });
    moveComponent(root, "orders", "commerce");
    moveComponent(root, "payments", "commerce");
    createComponent(root, { id: "commerce/payments/refunds", label: "Refunds", covers: ["src/payments/**"] });
    a = await analyze(root);
    state = { root, analysis: a, layout: readLayout(root), coverStats: {}, ranAt: 0, running: false, changes: [] } as unknown as EditorState;
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("with nothing open, is the L2 canvas", () => {
    const c = buildCanvas(state, opts, new Set());
    const l2 = buildSystemGraph(state);
    expect(c.nodes.map((n) => n.id)).toEqual(l2.nodes.map((n) => n.id));
    expect(c.edges.map((e) => e.id)).toEqual(l2.edges.map((e) => e.id));
  });

  it("an open container holds its components, sized to fit them, and grows its frame", () => {
    const closed = buildCanvas(state, opts, new Set());
    const c = buildCanvas(state, opts, new Set(["commerce"]));
    const commerce = c.nodes.find((n) => n.id === "commerce")!;
    expect(commerce.data).toMatchObject({ open: true });
    const kids = c.nodes.filter((n) => n.parentId === "commerce");
    expect(kids.map((n) => n.id).sort()).toEqual(["commerce/orders", "commerce/payments"]);
    // Inside the header and padding, and within the container.
    for (const k of kids) {
      expect(k.position.x).toBeGreaterThanOrEqual(OPEN_PAD);
      expect(k.position.y).toBeGreaterThanOrEqual(OPEN_HEADER + OPEN_PAD);
      expect(k.position.x + (k.style!.width as number)).toBeLessThanOrEqual(commerce.style!.width as number);
    }
    expect(commerce.style!.width as number).toBeGreaterThan(CARD_W);
    expect(commerce.style!.height as number).toBeGreaterThan(CARD_H);
    const frame = (nodes: typeof c.nodes) => nodes.find((n) => n.id === "frame:.")!.style!.width as number;
    expect(frame(c.nodes)).toBeGreaterThan(frame(closed.nodes));
    // Parents come before their children.
    const index = new Map(c.nodes.map((n, i) => [n.id, i]));
    for (const n of c.nodes) if (n.parentId) expect(index.get(n.parentId)!).toBeLessThan(index.get(n.id)!);
  });

  it("nested components stay folded inside their parent until peeked", () => {
    expect(buildCanvas(state, opts, new Set(["commerce"])).nodes.some((n) => n.id === "commerce/payments/refunds")).toBe(false);
    const peeked = buildCanvas(state, opts, new Set(["commerce"]), new Set(["commerce/payments"]));
    expect(peeked.nodes.find((n) => n.id === "commerce/payments/refunds")?.parentId).toBe("commerce/payments");
  });

  it("a peeked component pushes a box saved just below it clear, and folding puts it back", () => {
    const layout = { ...state.layout, views: { ...state.layout.views, commerce: { "commerce/payments": { x: 0, y: 0 }, "commerce/orders": { x: 16, y: 130 } } } };
    const s = { ...state, layout } as EditorState;
    const at = (peeked: Set<string>) => {
      const c = buildCanvas(s, opts, new Set(["commerce"]), peeked);
      const n = (id: string) => c.nodes.find((x) => x.id === id)!;
      return { payments: n("commerce/payments"), orders: n("commerce/orders"), commerce: n("commerce") };
    };
    const folded = at(new Set());
    const open = at(new Set(["commerce/payments"]));
    const bottom = (n: (typeof open)["orders"]) => n.position.y + (n.style!.height as number);
    // It does grow over where Orders was, and Orders is moved clear, inside a container that grew to hold it.
    expect(bottom(open.payments)).toBeGreaterThan(folded.orders.position.y);
    expect(open.orders.position.y).toBeGreaterThan(bottom(open.payments));
    expect(bottom(open.orders)).toBeLessThanOrEqual(open.commerce.style!.height as number);
    expect(at(new Set()).orders.position).toEqual(folded.orders.position);
  });

  it("draws lines to the components on screen, keeping roll-ups only between closed containers", () => {
    const closed = buildCanvas(state, opts, new Set());
    expect(closed.edges.every((e) => e.data!.rollup)).toBe(true);
    const one = buildCanvas(state, opts, new Set(["commerce"]));
    // No roll-up touches the open container; its lines start or end on its components.
    expect(one.edges.filter((e) => e.data!.rollup).some((e) => e.source === "commerce" || e.target === "commerce")).toBe(false);
    const lines = one.edges.filter((e) => !e.data!.rollup);
    expect(lines.length).toBeGreaterThan(0);
    for (const e of lines) expect([e.source, e.target].some((id) => id.startsWith("commerce/"))).toBe(true);
    // With Ungrouped open too, every line ends on a box that is on the canvas, and some join components at both ends.
    const both = buildCanvas(state, opts, new Set(["commerce", "ungrouped:."]));
    const ids = new Set(both.nodes.map((n) => n.id));
    for (const e of both.edges) expect(ids.has(e.source) && ids.has(e.target)).toBe(true);
    const ungrouped = new Set(["legacy", "notifications", "shared"]);
    const across = both.edges.filter((e) => (e.source.startsWith("commerce/") && ungrouped.has(e.target)) || (e.target.startsWith("commerce/") && ungrouped.has(e.source)));
    expect(across.length).toBeGreaterThan(0);
  });

  it("places components where the container's own view does, and saves back in that view's coordinates", () => {
    saveLayoutPosition(root, "commerce", "commerce/orders", { x: 400, y: 160 });
    const s = { ...state, layout: readLayout(root) };
    const c = buildCanvas(s, opts, new Set(["commerce"]));
    const inView = buildGraph(s, opts, { level: 3, focus: "commerce" }).nodes.find((n) => n.id === "commerce/orders")!;
    const onCanvas = c.nodes.find((n) => n.id === "commerce/orders")!;
    const origin = c.origins.get("commerce")!;
    expect({ x: onCanvas.position.x + origin.x, y: onCanvas.position.y + origin.y }).toEqual(inView.position);
  });

  it("draws a closed card at its saved size, never under the default, and an open one at its content's size", () => {
    const sized = { ...state, layout: { ...state.layout, sizes: { commerce: { w: 420, h: 260 } } } } as EditorState;
    const card = buildSystemGraph(sized).nodes.find((n) => n.id === "commerce")!;
    expect(card.style).toMatchObject({ width: 420, height: 260 });
    expect(card.data.minSize).toEqual({ w: CARD_W, h: CARD_H });
    const small = { ...state, layout: { ...state.layout, sizes: { commerce: { w: 50, h: 50 } } } } as EditorState;
    expect(buildSystemGraph(small).nodes.find((n) => n.id === "commerce")!.style).toMatchObject({ width: CARD_W, height: CARD_H });
    const open = buildCanvas(sized, opts, new Set(["commerce"])).nodes.find((n) => n.id === "commerce")!;
    expect(open.data.minSize).toBeUndefined();
  });

  it("finds the container to open for a component", () => {
    expect(containerFor(state, "commerce/payments/refunds")).toBe("commerce");
    expect(containerFor(state, "legacy")).toBe("ungrouped:.");
    expect(containerFor(state, "stripe")).toBeUndefined();
  });
});

describe("a connection between two virtual containers", () => {
  let root: string;
  let state: EditorState;
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "codemap-connect-"));
    cpSync(fixture, root, { recursive: true });
    const config = join(root, ".codemap/config.yaml");
    writeFileSync(config, readFileSync(config, "utf8").replace("node ../../node_modules/codemap-adapter-node/adapter.mjs", `node ${adapter}`));
    createComponent(root, { id: "core", label: "Core", container: true, status: "planned" });
    createComponent(root, { id: "model-port", label: "Model port", container: true, status: "planned" });
    connectComponents(root, { from: "core", to: "model-port", note: "Core asks for a completion" });
    state = { root, analysis: await analyze(root), layout: readLayout(root), coverStats: {}, ranAt: 0, running: false, changes: [] } as unknown as EditorState;
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it.each([[[]], [["core"]], [["model-port"]], [["core", "model-port"]]])("is drawn once between them with %j open", (open) => {
    const c = buildCanvas(state, opts, new Set(open));
    expect(c.edges.filter((e) => e.source === "core" && e.target === "model-port")).toHaveLength(1);
  });
});
