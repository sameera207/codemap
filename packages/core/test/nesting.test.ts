import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { analyze } from "../src/analyze.js";
import { connectNotice } from "../src/connect.js";
import { createComponent, updateComponent } from "../src/edit.js";
import { nestingDepth, nestingFindings, nestingParent, parentLine, tooDeep } from "../src/nesting.js";
import type { CodeMap, Component } from "../src/types.js";

const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
const adapter = fileURLToPath(new URL("../../../node_modules/codemap-adapter-node/adapter.mjs", import.meta.url));

const c = (id: string, extra: Partial<Component> = {}) => ({ id, label: id, kind: "module", covers: [], ports: [], file: `docs/arch/${id}.md`, extra: {}, ...extra }) as unknown as Component;
// commerce is a container; payments has a nested refunds; orders has a nested fulfilment.
const components: CodeMap["components"] = [
  c("commerce", { container: true }),
  c("commerce/payments"),
  c("commerce/payments/refunds"),
  c("commerce/payments/capture"),
  c("orders"),
  c("orders/fulfilment"),
  c("shared"),
];

describe("nesting rules (D26)", () => {
  it("doesn't count containers as a level", () => {
    expect(nestingDepth(components, "commerce/payments")).toBe(0);
    expect(nestingDepth(components, "commerce/payments/refunds")).toBe(1);
    expect(nestingDepth(components, "orders/fulfilment")).toBe(1);
    expect(nestingParent(components, "commerce/payments")).toBeUndefined();
    expect(nestingParent(components, "commerce/payments/refunds")?.id).toBe("commerce/payments");
  });

  it("stops one level below a component", () => {
    expect(tooDeep(components, "orders/fulfilment")).toBeUndefined();
    expect(tooDeep(components, "commerce/payments/refunds/partial")).toMatch(/nested in commerce\/payments\/refunds, which is itself nested in commerce\/payments/);
  });

  it("moves an end past its parent up to the parent", () => {
    // Inside the same parent: fine.
    expect(parentLine(components, "commerce/payments/refunds", "commerce/payments/capture")).toBeUndefined();
    // Top-level components: fine.
    expect(parentLine(components, "orders", "commerce/payments")).toBeUndefined();
    // Nested to nested in another parent: both ends move up.
    expect(parentLine(components, "orders/fulfilment", "commerce/payments/refunds")).toEqual({ from: "orders", to: "commerce/payments" });
    // Nested to a top-level component: the nested end moves up.
    expect(parentLine(components, "orders/fulfilment", "shared")).toEqual({ from: "orders", to: "shared" });
    expect(parentLine(components, "shared", "commerce/payments/refunds")).toEqual({ from: "shared", to: "commerce/payments" });
  });

  it("finds lines past a parent (warning) and components nested too deep (error)", () => {
    const deep = [...components, c("orders/fulfilment/picking")];
    const lines = [
      { from: "orders/fulfilment", to: "commerce/payments/refunds" },
      { from: "commerce/payments/refunds", to: "commerce/payments/capture" },
    ] as CodeMap["lines"];
    expect(nestingFindings({ components: deep, lines })).toMatchObject([
      { check: "nesting", severity: "error", component: "orders/fulfilment/picking" },
      { check: "nesting", severity: "warning", component: "orders/fulfilment", target: "commerce/payments/refunds", message: expect.stringContaining("draw orders → commerce/payments instead") },
    ]);
    expect(connectNotice({ components }, { from: "orders/fulfilment", to: "shared" })).toMatch(/orders → shared covers this/);
    expect(connectNotice({ components }, { from: "orders", to: "shared" })).toBeUndefined();
  });
});

describe("nesting on a copy of fixtures/node-sample", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "codemap-nesting-"));
    cpSync(fixture, root, { recursive: true });
    const config = join(root, ".codemap/config.yaml");
    writeFileSync(config, readFileSync(config, "utf8").replace("node ../../node_modules/codemap-adapter-node/adapter.mjs", `node ${adapter}`));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("asks for the line between the parents when a nested component's code reaches past its parent", async () => {
    // Orders' checkout references notifications/email.ts; nest notifications' email code in an email component.
    createComponent(root, { id: "notifications/email", label: "Email", covers: ["src/notifications/**"] });
    updateComponent(root, "notifications", { covers: [] });
    const a = await analyze(root);
    const boundary = a.findings.find((f) => f.check === "boundary" && f.target === "notifications/email");
    expect(boundary?.message).toMatch(/there is no line orders → notifications$/);
  });
});
