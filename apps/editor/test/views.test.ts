import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyze, createComponent, moveComponent, type Analysis } from "@codemap/core";
import { readLayout } from "@codemap/core";
import { buildGraph, isGhostId } from "../src/renderer/graph.js";
import { buildSystemGraph } from "../src/renderer/systemGraph.js";
import type { EditorState } from "../src/shared/state.js";
import { openTarget, systemTree, treePath, unmappedIn } from "../src/renderer/views.js";
import { zoomTier } from "../src/renderer/EdgePrompts.js";
import { canDrill, crumbs, ghostFor, jumpTargets, levelCounts, parentView, searchTargets, startView, viewComponents, viewExists, viewOf, viewRoots } from "../src/renderer/views.js";

const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
const adapter = fileURLToPath(new URL("../../../node_modules/codemap-adapter-node/adapter.mjs", import.meta.url));

describe("views on fixtures/node-sample as is: one container", () => {
  let a: Analysis;
  beforeAll(async () => {
    a = await analyze(fixture);
  });

  it("opens on the repo's container, holding its top-level components (not externals)", () => {
    expect(startView(a)).toEqual({ level: 2 });
    expect(viewRoots(a, "codebase:.")).toEqual(["legacy", "notifications", "orders", "payments", "shared"]);
    expect(crumbs(a, { level: 3, focus: "codebase:." })).toEqual([{ label: "Node Sample", view: { level: 2 }, select: "codebase:." }, { label: "Node Sample" }]);
  });

  it("keeps a saved view only while its focus exists", () => {
    expect(startView(a, { level: 3, focus: "gone" })).toEqual({ level: 2 });
    expect(startView(a, { level: 3, focus: "codebase:." })).toEqual({ level: 3, focus: "codebase:." });
    expect(viewExists(a, { level: 3, focus: "orders" })).toBe(false); // nothing nested in it
    expect(canDrill(a, "orders")).toBe(false);
  });
});

describe("views with virtual containers", () => {
  let root: string;
  let a: Analysis;
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "codemap-views-"));
    cpSync(fixture, root, { recursive: true });
    const config = join(root, ".codemap/config.yaml");
    writeFileSync(config, readFileSync(config, "utf8").replace("node ../../node_modules/codemap-adapter-node/adapter.mjs", `node ${adapter}`));
    createComponent(root, { id: "commerce", label: "Commerce", container: true });
    moveComponent(root, "orders", "commerce");
    moveComponent(root, "payments", "commerce");
    createComponent(root, { id: "commerce/payments/refunds", label: "Refunds", covers: ["src/payments/**"] });
    a = await analyze(root);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("draws a virtual container's children, with their nested components inside", () => {
    expect(viewRoots(a, "commerce")).toEqual(["commerce/orders", "commerce/payments"]);
    expect(viewComponents(a, "commerce").map((c) => c.id)).toEqual(["commerce/orders", "commerce/payments", "commerce/payments/refunds"]);
    expect(viewRoots(a, "ungrouped:.")).toEqual(["legacy", "notifications", "shared"]);
    expect(startView(a)).toEqual({ level: 2 });
  });

  it("builds the breadcrumb: system, container, then components (an unlisted repo's frame would repeat the system)", () => {
    expect(crumbs(a, { level: 3, focus: "commerce/payments" })).toEqual([
      { label: "Node Sample", view: { level: 2 }, select: "commerce" },
      { label: "Commerce", view: { level: 3, focus: "commerce" }, select: "commerce/payments" },
      { label: "Payments" },
    ]);
  });

  it("goes up one level with the box you came from selected, and finds where any component is drawn", () => {
    expect(parentView(a, { level: 3, focus: "commerce/payments" })).toEqual({ view: { level: 3, focus: "commerce" }, select: "commerce/payments" });
    expect(parentView(a, { level: 3, focus: "commerce" })).toEqual({ view: { level: 2 }, select: "commerce" });
    expect(viewOf(a, "stripe")).toEqual({ level: 2 });
    expect(viewOf(a, "commerce/payments/refunds")).toEqual({ level: 3, focus: "commerce/payments" });
    expect(viewOf(a, "legacy")).toEqual({ level: 3, focus: "ungrouped:." });
  });

  it("counts the levels and finds jump targets", () => {
    expect(levelCounts(a, { level: 3, focus: "commerce" })).toEqual({ l2: 3, l3: { focus: "commerce", label: "Commerce", count: 3 } });
    const hits = searchTargets(jumpTargets(a), "ref");
    expect(hits[0]).toMatchObject({ id: "commerce/payments/refunds", where: "Payments", view: { level: 3, focus: "commerce/payments" } });
    expect(searchTargets(jumpTargets(a), "comm")[0]).toMatchObject({ id: "commerce", kind: "container", view: { level: 2 }, select: "commerce" });
  });

  it("finds the neighbour drawn for a component outside the view", () => {
    expect(ghostFor(a, "commerce", "notifications")).toBe("ungrouped:.");
    expect(ghostFor(a, "commerce", "stripe")).toBe("stripe");
    expect(ghostFor(a, "commerce", "commerce/payments/refunds")).toBeUndefined();
    // Drilled into a component: a sibling in the same container is its own neighbour.
    expect(ghostFor(a, "commerce/payments", "commerce/orders")).toBe("commerce/orders");
  });

  it("frames an L3 view: a band, callers left and callees right, nested components behind a badge until peeked", () => {
    const state = { root, analysis: a, layout: readLayout(root), coverStats: {}, ranAt: 0, running: false } as EditorState;
    const g = buildGraph(state, { showLibraryUse: false }, { level: 3, focus: "commerce" });
    const ids = g.nodes.map((n) => n.id);
    expect(ids).toContain("band");
    expect(ids).not.toContain("commerce/payments/refunds");
    expect(g.nodes.find((n) => n.id === "commerce/payments")?.data).toMatchObject({ nested: 1, peeked: false });
    const ghosts = g.nodes.filter((n) => n.type === "ghost").map((n) => [n.id, n.data.side]);
    // Ungrouped is both: orders reaches into notifications, and shared (a library) reaches into orders. A tie is a callee.
    expect(Object.fromEntries(ghosts)).toMatchObject({ "ghost:ungrouped:.": "right", "ghost:stripe": "right" });
    // The line from payments' nested refunds to stripe is drawn from payments, ending on the ghost.
    const toStripe = g.edges.find((e) => e.target === "ghost:stripe");
    expect(toStripe).toMatchObject({ source: "commerce/payments", data: { from: "commerce/payments", to: "stripe" } });
    expect(g.edges.every((e) => !(isGhostId(e.source) && isGhostId(e.target)))).toBe(true);

    const peeked = buildGraph(state, { showLibraryUse: false }, { level: 3, focus: "commerce" }, new Set(["commerce/payments"]));
    expect(peeked.nodes.find((n) => n.id === "commerce/payments/refunds")).toMatchObject({ parentId: "commerce/payments" });
    // Ghosts sit outside the band.
    const band = peeked.nodes.find((n) => n.id === "band")!;
    for (const n of peeked.nodes.filter((n) => n.type === "ghost")) expect(n.position.x).toBeGreaterThan(band.position.x + (band.style!.width as number));
  });

  it("draws L2: the repo's frame holding its containers, externals to the right, rolled-up lines between them", () => {
    const state = { root, analysis: a, layout: readLayout(root), coverStats: {}, ranAt: 0, running: false } as EditorState;
    const g = buildSystemGraph(state);
    const frame = g.nodes.find((n) => n.type === "frame")!;
    expect(frame).toMatchObject({ id: "frame:.", data: { name: "Node Sample", where: "this repo", meta: expect.stringMatching(/^1 virtual container · \d+ files$/) } });
    expect(g.nodes.filter((n) => n.parentId === "frame:.").map((n) => n.id)).toEqual(["commerce", "ungrouped:."]);
    expect(g.nodes.find((n) => n.id === "ungrouped:.")?.data).toMatchObject({ meta: "3 components not in a container" });
    expect(new Set(g.nodes.map((n) => n.id)).size).toBe(g.nodes.length);
    const stripe = g.nodes.find((n) => n.id === "stripe")!;
    expect(stripe.type).toBe("component");
    expect(stripe.position.x).toBeGreaterThan(frame.position.x + (frame.style!.width as number));
    const line = (from: string, to: string) => g.edges.find((e) => e.source === from && e.target === to);
    expect(line("commerce", "ungrouped:.")).toMatchObject({ label: "✕ 1", className: "line line-violation" });
    expect(line("commerce", "stripe")).toMatchObject({ className: "line line-present", data: { rollup: true } });
  });

  it("builds the sidebar's System tree: codebase, containers, components, then externals", () => {
    const tree = systemTree(a);
    const shape = (n: { kind: string; id: string; children: unknown[] }): unknown => [n.kind, n.id, ...(n.children as never[]).map(shape)];
    expect(tree.map(shape)).toEqual([
      [
        "codebase",
        ".",
        ["container", "commerce", ["component", "commerce/orders"], ["component", "commerce/payments", ["component", "commerce/payments/refunds"]]],
        ["container", "ungrouped:.", ["component", "legacy"], ["component", "notifications"], ["component", "shared"]],
        ["component", "stripe"],
      ],
    ]);
    expect(treePath(tree, "commerce/payments/refunds")).toEqual(["codebase:.", "container:commerce", "component:commerce/payments", "component:commerce/payments/refunds"]);
  });

  it("scopes Unmapped to the view's folders at L3, and to the system at L2", () => {
    expect(unmappedIn(a, { level: 2 })).toEqual(["src/unmapped.ts"]);
    expect(unmappedIn(a, { level: 3, focus: "commerce" })).toEqual([]);
  });

  it("opens a target where it's drawn: a container at L2, a component in its view, the file Claude changed last", () => {
    expect(openTarget(a, { select: "commerce" })).toEqual({ view: { level: 2 }, select: { kind: "container", id: "commerce" } });
    expect(openTarget(a, { select: "commerce/payments/refunds" })).toEqual({ view: { level: 3, focus: "commerce/payments" }, select: { kind: "component", id: "commerce/payments/refunds" } });
    // The deepest owner: refunds covers src/payments/** inside payments.
    expect(openTarget(a, { file: "src/payments/charge.ts" })).toEqual({ view: { level: 3, focus: "commerce/payments" }, select: { kind: "component", id: "commerce/payments/refunds" } });
    expect(openTarget(a, { file: "src/orders/checkout.ts" })).toEqual({ view: { level: 3, focus: "commerce" }, select: { kind: "component", id: "commerce/orders" } });
    expect(openTarget(a, { select: "gone" })).toBeUndefined();
    expect(openTarget(a, { level: 2 })).toEqual({ view: { level: 2 } });
    expect(openTarget(a, { change: "gone" })).toBeUndefined();
  });

  it("sets card detail by zoom", () => {
    expect([0.3, 0.5, 1, 1.2, 2].map(zoomTier)).toEqual(["far", "mid", "mid", "near", "near"]);
  });
});
