import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyze, connectComponents, editGoal, planRemoval, readLayout, type Analysis } from "@codemap/core";
import { buildGraph, goalMerges, nowAnalysis, pairLines } from "../src/renderer/graph.js";
import type { EditorState } from "../src/shared/state.js";

const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
const adapter = fileURLToPath(new URL("../../../node_modules/codemap-adapter-node/adapter.mjs", import.meta.url));

// A goal planned on a line that already works: one edge on the canvas, with the goal as a chip.
describe("goals on a line that already works", () => {
  let root: string;
  let a: Analysis;
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "codemap-goal-lines-"));
    cpSync(fixture, root, { recursive: true });
    const config = join(root, ".codemap/config.yaml");
    writeFileSync(config, readFileSync(config, "utf8").replace("node ../../node_modules/codemap-adapter-node/adapter.mjs", `node ${adapter}`));
    editGoal(root, "orders", { add: { text: "Refund cancelled orders", id: "refunds" } });
    connectComponents(root, { from: "orders", to: "payments", via: "ChargeCustomer", goal: "refunds", note: "Refunds a cancelled order" });
    a = await analyze(root);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("splits the pair into the line that works today and the goals on it", () => {
    const { today, goals } = pairLines(a.map.components, a.map.lines, "orders", "payments");
    expect(today).toMatchObject({ from: "orders", to: "payments", via: "ChargeCustomer" });
    expect(today!.goal).toBeUndefined();
    expect(goals.map((l) => l.goal)).toEqual(["refunds"]);
    expect(goalMerges(a.map.lines, "orders", "refunds")).toEqual([{ to: "payments", via: "ChargeCustomer", note: "Refunds a cancelled order", existingNote: undefined }]);
  });

  it("draws one edge for the pair, carrying the goal for its chip", () => {
    const state = { root, analysis: a, layout: readLayout(root), coverStats: {}, ranAt: 0, running: false } as unknown as EditorState;
    const g = buildGraph(state, { showLibraryUse: false }, { level: 3, focus: "codebase:." });
    const edges = g.edges.filter((e) => e.data!.from === "orders" && e.data!.to === "payments");
    expect(edges).toHaveLength(1);
    expect(edges[0].type).toBe("line");
    expect(edges[0].data!.status).not.toBe("planned");
    expect(edges[0].data!.goals).toEqual([{ goal: "refunds", note: "Refunds a cancelled order" }]);
  });

  it("Now draws the line that works today, without the goals planned on it", () => {
    const now = nowAnalysis(a);
    expect(now.map.lines.some((l) => l.goal === "refunds")).toBe(false);
    expect(now.map.lines.filter((l) => l.from === "orders" && l.to === "payments")).toHaveLength(1);
    const state = { root, analysis: now, layout: readLayout(root), coverStats: {}, ranAt: 0, running: false } as unknown as EditorState;
    const g = buildGraph(state, { showLibraryUse: false }, { level: 3, focus: "codebase:." });
    const edges = g.edges.filter((e) => e.data!.from === "orders" && e.data!.to === "payments");
    expect(edges).toHaveLength(1);
    expect(edges[0].data!.goals).toBeUndefined();
    // The goal itself stays on its component, for the inspector.
    expect(now.map.components.find((b) => b.id === "orders")!.goals?.map((g) => g.id)).toContain("refunds");
  });
});

// A goal that removes a line that works today: the same edge, marked, with a `− goal` chip; Now draws it plain.
describe("a goal that removes a line", () => {
  let root: string;
  let a: Analysis;
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "codemap-removal-"));
    cpSync(fixture, root, { recursive: true });
    const config = join(root, ".codemap/config.yaml");
    writeFileSync(config, readFileSync(config, "utf8").replace("node ../../node_modules/codemap-adapter-node/adapter.mjs", `node ${adapter}`));
    planRemoval(root, { from: "orders", to: "payments", via: "ChargeCustomer" }, { add: { text: "Charge through a queue", id: "queue-charges" } });
    a = await analyze(root);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const edge = (analysis: Analysis) => {
    const state = { root, analysis, layout: readLayout(root), coverStats: {}, ranAt: 0, running: false } as unknown as EditorState;
    return buildGraph(state, { showLibraryUse: false }, { level: 3, focus: "codebase:." }).edges.find((e) => e.data!.from === "orders" && e.data!.to === "payments")!;
  };

  it("draws the line that works today, marked for removal by its goal", () => {
    const e = edge(a);
    expect(e.data!.status).toBe("present");
    expect(e.data!.removal).toBe("queue-charges");
    expect(e.className).toContain("line-removing");
  });

  it("Now draws it as it works today", () => {
    const e = edge(nowAnalysis(a));
    expect(e.data!.removal).toBeUndefined();
    expect(e.className).not.toContain("line-removing");
  });
});
