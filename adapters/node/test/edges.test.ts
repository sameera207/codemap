import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { extractEdges } from "../src/edges.js";
import { extractSignatures } from "../src/signatures.js";

const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));

describe("node adapter", () => {
  it("extracts file and package edges with lines", () => {
    const { edges } = extractEdges(fixture, ["src/orders/checkout.ts", "src/shared/money.ts"]);
    expect(edges).toEqual([
      { from: "src/orders/checkout.ts", to: "src/payments/charge.ts", kind: "import", line: 1 },
      { from: "src/orders/checkout.ts", to: "src/notifications/email.ts", kind: "import", line: 2 },
      { from: "src/orders/checkout.ts", to: "src/shared/money.ts", kind: "import", line: 3 },
      { from: "src/orders/checkout.ts", package: "stripe", kind: "package", line: 4 },
      { from: "src/shared/money.ts", to: "src/orders/checkout.ts", kind: "type-import", line: 1 },
    ]);
  });

  it("extracts signatures", () => {
    expect(extractSignatures(fixture, "src/payments/charge.ts", "charge")).toEqual([
      {
        name: "charge",
        arity: 2,
        params: [
          { name: "customerId", kind: "req" },
          { name: "amountCents", kind: "req" },
          { name: "idempotencyKey", kind: "opt" },
        ],
      },
    ]);
  });
});
