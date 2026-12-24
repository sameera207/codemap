import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Node } from "@xyflow/react";
import { analyze, createComponent, readLayout, saveLayoutSize, type Analysis } from "@codemap/core";
import { buildGraph } from "../src/renderer/graph.js";
import { movedSince, resizeLayout, resizeStart } from "../src/renderer/resize.js";
import type { EditorState } from "../src/shared/state.js";

const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
const adapter = fileURLToPath(new URL("../../../node_modules/codemap-adapter-node/adapter.mjs", import.meta.url));

describe("resizing boxes", () => {
  let root: string;
  let a: Analysis;
  const graph = () => {
    const state = { root, analysis: a, layout: readLayout(root), coverStats: {}, ranAt: 0, running: false } as unknown as EditorState;
    return buildGraph(state, { showLibraryUse: false }, { level: 3, focus: "codebase:." }, new Set(["orders"]));
  };
  const size = (id: string) => {
    const n = graph().nodes.find((x) => x.id === id)!;
    return { w: n.style!.width as number, h: n.style!.height as number, min: (n.data as { minSize?: { w: number; h: number } }).minSize };
  };
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "codemap-resize-"));
    cpSync(fixture, root, { recursive: true });
    const config = join(root, ".codemap/config.yaml");
    writeFileSync(config, readFileSync(config, "utf8").replace("node ../../node_modules/codemap-adapter-node/adapter.mjs", `node ${adapter}`));
    createComponent(root, { id: "orders/checkout", label: "Checkout", status: "planned" });
    a = await analyze(root);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("draws a box at its saved size, never smaller than its content", () => {
    const before = size("payments");
    saveLayoutSize(root, "payments", { w: before.w + 100, h: before.h + 50 });
    expect(size("payments")).toMatchObject({ w: before.w + 100, h: before.h + 50 });
    saveLayoutSize(root, "payments", { w: 10, h: 10 });
    expect(size("payments")).toMatchObject({ w: before.min!.w, h: before.min!.h });
  });

  it("grows the box a resized nested box sits in", () => {
    const parent = size("orders");
    const kid = size("orders/checkout");
    saveLayoutSize(root, "orders/checkout", { w: kid.w + 200, h: kid.h + 120 });
    expect(size("orders/checkout")).toMatchObject({ w: kid.w + 200, h: kid.h + 120 });
    expect(size("orders").w).toBe(parent.w + 200);
    expect(size("orders").h).toBe(parent.h + 120);
    expect(size("orders").min!.w).toBe(parent.min!.w + 200);
  });

  it("while resizing, grows the boxes round it and pushes the ones beside it, at every level", () => {
    const n = (id: string, parentId: string | undefined, x: number, y: number, w: number, h: number): Node => ({ id, parentId, position: { x, y }, data: {}, style: { width: w, height: h } });
    const nodes = [
      n("c", undefined, 0, 0, 300, 300),
      n("d", undefined, 320, 0, 100, 100), // right of c
      n("e", undefined, 0, 320, 100, 100), // below c
      n("c/a", "c", 20, 20, 200, 200),
      n("c/z", "c", 240, 20, 40, 40), // right of c/a, inside c
      n("c/a/b", "c/a", 20, 20, 100, 100),
    ];
    const start = resizeStart(nodes);
    const out = resizeLayout(nodes, "c/a/b", { w: 400, h: 100 }, start, 24);
    const at = (id: string) => out.find((x) => x.id === id)!;
    expect(at("c/a/b").width).toBe(400);
    expect(at("c/a").width).toBe(20 + 400 + 24); // 444: grew by 244
    expect(at("c/z").position).toEqual({ x: 240 + 244, y: 20 }); // pushed right inside c
    expect(at("c").width).toBe(300 + 244); // holds c/z at its new place: grew as much as it moved
    expect(at("d").position).toEqual({ x: 320 + 244, y: 0 }); // pushed right at the top
    expect(at("e").position).toEqual({ x: 0, y: 320 }); // c didn't grow down
    expect(movedSince(out, start).map((x) => x.id).sort()).toEqual(["c/z", "d"]);
    // Shrinking back puts everything back.
    const back = resizeLayout(out, "c/a/b", { w: 100, h: 100 }, start, 24);
    expect(movedSince(back, start)).toEqual([]);
    expect(back.find((x) => x.id === "c")!.width).toBe(300);
  });
});
