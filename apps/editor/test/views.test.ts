import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyze, createComponent, moveComponent, type Analysis } from "@codemap/core";
import { canDrill, crumbs, jumpTargets, levelCounts, parentView, searchTargets, startView, viewComponents, viewExists, viewOf, viewRoots } from "../src/renderer/views.js";

const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
const adapter = fileURLToPath(new URL("../../../adapters/node/dist/cli.js", import.meta.url));

describe("views on fixtures/node-sample as is: one container", () => {
  let a: Analysis;
  beforeAll(async () => {
    a = await analyze(fixture);
  });

  it("opens on the repo's container, holding its top-level components (not externals)", () => {
    expect(startView(a)).toEqual({ level: 3, focus: "codebase:." });
    expect(viewRoots(a, "codebase:.")).toEqual(["legacy", "notifications", "orders", "payments", "shared"]);
    expect(crumbs(a, { level: 3, focus: "codebase:." })).toEqual([{ label: "Node Sample" }, { label: "Node Sample" }]);
  });

  it("keeps a saved view only while its focus exists", () => {
    expect(startView(a, { level: 3, focus: "gone" })).toEqual({ level: 3, focus: "codebase:." });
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
    writeFileSync(config, readFileSync(config, "utf8").replace("node ../../adapters/node/dist/cli.js", `node ${adapter}`));
    createComponent(root, { id: "commerce", label: "Commerce", container: true });
    moveComponent(root, "orders", "commerce");
    moveComponent(root, "payments", "commerce");
    createComponent(root, { id: "commerce/payments/refunds", label: "Refunds" });
    a = await analyze(root);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("draws a virtual container's children, with their nested components inside", () => {
    expect(viewRoots(a, "commerce")).toEqual(["commerce/orders", "commerce/payments"]);
    expect(viewComponents(a, "commerce").map((c) => c.id)).toEqual(["commerce/orders", "commerce/payments", "commerce/payments/refunds"]);
    expect(viewRoots(a, "ungrouped:.")).toEqual(["legacy", "notifications", "shared"]);
    expect(startView(a)).toEqual({ level: 3, focus: "commerce" }); // the busiest; the first on a tie
  });

  it("builds the breadcrumb: system, container, then components (an unlisted repo's frame would repeat the system)", () => {
    expect(crumbs(a, { level: 3, focus: "commerce/payments" })).toEqual([
      { label: "Node Sample" },
      { label: "Commerce", view: { level: 3, focus: "commerce" }, select: "commerce/payments" },
      { label: "Payments" },
    ]);
  });

  it("goes up one level with the box you came from selected, and finds where any component is drawn", () => {
    expect(parentView(a, { level: 3, focus: "commerce/payments" })).toEqual({ view: { level: 3, focus: "commerce" }, select: "commerce/payments" });
    expect(parentView(a, { level: 3, focus: "commerce" })).toBeUndefined(); // L2 isn't drawn yet
    expect(viewOf(a, "commerce/payments/refunds")).toEqual({ level: 3, focus: "commerce/payments" });
    expect(viewOf(a, "legacy")).toEqual({ level: 3, focus: "ungrouped:." });
  });

  it("counts the levels and finds jump targets", () => {
    expect(levelCounts(a, { level: 3, focus: "commerce" })).toEqual({ l2: 3, l3: { focus: "commerce", label: "Commerce", count: 3 } });
    const hits = searchTargets(jumpTargets(a), "ref");
    expect(hits[0]).toMatchObject({ id: "commerce/payments/refunds", where: "Payments", view: { level: 3, focus: "commerce/payments" } });
    expect(searchTargets(jumpTargets(a), "comm")[0]).toMatchObject({ id: "commerce", kind: "container" });
  });
});
