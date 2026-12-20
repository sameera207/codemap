import { describe, expect, it } from "vitest";
import { nestingParent, parentLine } from "../src/renderer/graph";

// Same cases as core's nesting tests: the renderer's copy must agree (D26).
const components = [
  { id: "commerce", container: true as const },
  { id: "commerce/payments" },
  { id: "commerce/payments/refunds" },
  { id: "commerce/payments/capture" },
  { id: "orders" },
  { id: "orders/fulfilment" },
  { id: "shared" },
];

describe("nesting in the editor (D26)", () => {
  it("finds the parent, not counting containers", () => {
    expect(nestingParent(components, "commerce/payments")).toBeUndefined();
    expect(nestingParent(components, "commerce/payments/refunds")).toBe("commerce/payments");
  });

  it("names the line between parents", () => {
    expect(parentLine(components, "commerce/payments/refunds", "commerce/payments/capture")).toBeUndefined();
    expect(parentLine(components, "orders", "commerce/payments")).toBeUndefined();
    expect(parentLine(components, "orders/fulfilment", "commerce/payments/refunds")).toEqual({ from: "orders", to: "commerce/payments" });
    expect(parentLine(components, "shared", "commerce/payments/refunds")).toEqual({ from: "shared", to: "commerce/payments" });
  });
});
