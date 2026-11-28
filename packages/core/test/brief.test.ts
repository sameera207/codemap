import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { boxBrief, fileBrief, findBox, loadBriefInput, systemBrief } from "../src/brief.js";
import { loadConfig } from "../src/config.js";
import { createBox } from "../src/edit.js";

const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "portolan-brief-"));
  cpSync(fixture, root, { recursive: true });
  createBox(root, {
    id: "billing",
    label: "Billing",
    description: "Invoices for paid orders",
    status: "planned",
    goal: "Generate an invoice when an order is paid.\nOrders calls it.",
    covers: ["src/billing/**"],
  });
  createBox(root, { id: "billing/xero", label: "Xero Adaptor", status: "planned", goal: "Sync invoices to Xero" });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("briefs", () => {
  it("maps every box, nesting, locations, lines and planned goals", () => {
    const map = systemBrief(loadBriefInput(root));
    expect(map).toContain("- **Billing** `billing` (PLANNED): Invoices for paid orders\n  code: `src/billing/**` (nothing there yet)");
    expect(map).toContain("  goal: Generate an invoice when an order is paid. Orders calls it.");
    expect(map).toContain("  - **Xero Adaptor** `billing/xero` (PLANNED)\n    code: location not decided yet (no covers)");
    expect(map).toContain("code: `src/orders/**` (1 file) · uses: payments via ChargeCustomer");
    expect(map).toContain("Planned, not built yet: `billing`, `billing/xero`.");
  });

  it("briefs a planned box: goal, location, nested boxes, what it can use, rules", () => {
    const brief = boxBrief(loadBriefInput(root), "billing");
    expect(brief).toMatch(/^# Billing \(planned, not built yet\)/);
    expect(brief).toContain("## Goal\n\nGenerate an invoice when an order is paid.\nOrders calls it.");
    expect(brief).toContain("## Where the code goes\n\n- `src/billing/**`\n\nNothing is there yet.");
    expect(brief).toContain("- **Xero Adaptor** `billing/xero` (planned)\n  code: location not decided yet (no covers)\n  goal: Sync invoices to Xero");
    expect(brief).toContain("- **Shared** `shared` (library, usable without a line)");
    expect(brief).toContain("- **Payments** `payments` — ports: ChargeCustomer");
    expect(brief).toContain("remove `status: planned`");
  });

  it("briefs a built box with its ports' operations and dependencies", () => {
    const orders = boxBrief(loadBriefInput(root), "orders");
    expect(orders).toContain("- **Payments** `payments` via **ChargeCustomer**");
    expect(orders).toContain("`charge(customerId: string, amountCents: int, idempotencyKey?: string) → { chargeId: string, status: ok | declined } raises InsufficientFunds`");
    expect(orders).not.toContain("status: planned");
    expect(boxBrief(loadBriefInput(root), "payments")).toContain("## Used by\n\n- **Orders** `orders` via ChargeCustomer");
  });

  it("finds boxes by ID or label", () => {
    const { chart } = loadBriefInput(root);
    expect(findBox(chart, "Xero Adaptor")?.id).toBe("billing/xero");
    expect(findBox(chart, "BILLING")?.id).toBe("billing");
    expect(findBox(chart, "nope")).toBeUndefined();
  });

  it("gives a file card: its box, dependencies with port operations, libraries, users", () => {
    const card = (f: string) => fileBrief(loadBriefInput(root), loadConfig(root), f);
    const orders = card("src/orders/new-file.ts")!;
    expect(orders.key).toBe("orders");
    expect(orders.text).toContain("`src/orders/new-file.ts` is in box **Orders** `orders`.");
    expect(orders.text).toContain("It may depend on: **Payments** `payments` via ChargeCustomer (charge); libraries anyone may use: **Shared** `shared`.");
    expect(card("src/payments/charge.ts")!.text).toContain("Used by: **Orders** via ChargeCustomer; keep its ports (ChargeCustomer, PaymentGateway) compatible.");
    const billing = card("src/billing/invoice.ts")!;
    expect(billing.key).toBe("billing");
    expect(billing.text).toContain("It's **planned, not built yet**. Build it only if the user asked");
  });

  it("lists where each box's code lives for an uncharted path, and stays quiet outside the chart", () => {
    const card = (f: string) => fileBrief(loadBriefInput(root), loadConfig(root), f);
    const loose = card("src/reports/weekly.ts")!;
    expect(loose.key).toBe("uncharted");
    expect(loose.text).toContain("isn't in any box");
    expect(loose.text).toContain("- **Orders** `orders`: `src/orders/**`");
    expect(loose.text).toContain("- **Xero Adaptor** `billing/xero` (planned): location not decided yet");
    // fixtures/node-sample only charts src/**; the chart itself is excluded.
    expect(card("README.md")).toBeUndefined();
    expect(card("docs/arch/orders/orders.md")).toBeUndefined();
  });

  it("flags a file two boxes cover", () => {
    const overlap = fileBrief(loadBriefInput(root), loadConfig(root), "src/orders/old.ts")!;
    expect(overlap.key).toBe("overlap:legacy,orders");
    expect(overlap.text).toContain("an overlap");
  });
});

