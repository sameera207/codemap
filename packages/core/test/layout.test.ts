import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createComponent, deleteComponent, moveComponent } from "../src/edit.js";
import { LAYOUT_FILE, readLayout, readSavedView, saveLayoutPosition, saveLayoutSize, saveView, viewPositions } from "../src/layout.js";

const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));

describe("per-view layout and the saved view", () => {
  let root: string;
  const raw = () => JSON.parse(readFileSync(join(root, LAYOUT_FILE), "utf8"));

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "codemap-layout-"));
    cpSync(fixture, root, { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("keeps positions per view, and reads an older flat file as positions any view can use", () => {
    writeFileSync(join(root, LAYOUT_FILE), JSON.stringify({ orders: { x: 1, y: 2 }, payments: { x: 5, y: 6 } }));
    saveLayoutPosition(root, "codebase:.", "orders", { x: 10.4, y: 20.6 });
    expect(raw()).toEqual({ payments: { x: 5, y: 6 }, "codebase:.": { orders: { x: 10, y: 21 } } });
    const layout = readLayout(root);
    expect(viewPositions(layout, "codebase:.")).toEqual({ payments: { x: 5, y: 6 }, orders: { x: 10, y: 21 } });
    expect(viewPositions(layout, "system")).toEqual({ payments: { x: 5, y: 6 } });
  });

  it("follows moves and deletes in every view, including views keyed by a moved component", () => {
    createComponent(root, { id: "commerce", label: "Commerce", container: true });
    saveLayoutPosition(root, "system", "commerce", { x: 0, y: 0 });
    saveLayoutPosition(root, "codebase:.", "orders", { x: 1, y: 1 });
    saveLayoutPosition(root, "orders", "orders/x", { x: 2, y: 2 });
    moveComponent(root, "orders", "commerce");
    expect(raw()).toEqual({ system: { commerce: { x: 0, y: 0 } }, "codebase:.": { "commerce/orders": { x: 1, y: 1 } }, "commerce/orders": { "commerce/orders/x": { x: 2, y: 2 } } });
    deleteComponent(root, "commerce/orders");
    expect(raw()).toEqual({ system: { commerce: { x: 0, y: 0 } }, "codebase:.": {} });
  });

  it("remembers the last view in a gitignored view.json", () => {
    expect(readSavedView(root)).toBeUndefined();
    saveView(root, { level: 3, focus: "orders" });
    expect(readSavedView(root)).toEqual({ level: 3, focus: "orders" });
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toContain(".codemap/view.json");
  });

  it("keeps resized sizes by component, beside the views, and follows moves", () => {
    saveLayoutPosition(root, "system", "orders", { x: 1, y: 2 });
    saveLayoutSize(root, "orders", { w: 300.4, h: 140 });
    expect(readLayout(root).sizes).toEqual({ orders: { w: 300, h: 140 } });
    expect(readLayout(root).views["@sizes"]).toBeUndefined();
    createComponent(root, { id: "commerce", label: "Commerce", container: true });
    moveComponent(root, "orders", "commerce");
    expect(readLayout(root).sizes).toEqual({ "commerce/orders": { w: 300, h: 140 } });
    saveLayoutSize(root, "commerce/orders", undefined);
    expect(raw()["@sizes"]).toBeUndefined();
    expect(viewPositions(readLayout(root), "system")).toEqual({ "commerce/orders": { x: 1, y: 2 } });
  });
});
