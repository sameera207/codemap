import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { componentBrief, fileBrief, findComponent, loadBriefInput, systemBrief } from "../src/brief.js";
import { loadConfig } from "../src/config.js";
import { createComponent } from "../src/edit.js";

const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "codemap-brief-"));
  cpSync(fixture, root, { recursive: true });
  createComponent(root, {
    id: "billing",
    label: "Billing",
    description: "Invoices for paid orders",
    status: "planned",
    goal: "Generate an invoice when an order is paid.\nOrders calls it.",
    covers: ["src/billing/**"],
  });
  createComponent(root, { id: "billing/xero", label: "Xero Adaptor", status: "planned", goal: "Sync invoices to Xero" });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("briefs", () => {
  it("maps every component, nesting, locations, lines and planned goals", () => {
    const overview = systemBrief(loadBriefInput(root));
    expect(overview).toContain("- **Billing** `billing` (PLANNED): Invoices for paid orders\n  code: `src/billing/**` (nothing there yet)");
    expect(overview).toContain("  goal: Generate an invoice when an order is paid. Orders calls it.");
    expect(overview).toContain("  - **Xero Adaptor** `billing/xero` (PLANNED)\n    code: location not decided yet (no covers)");
    expect(overview).toContain("code: `src/orders/**` (1 file) · uses: payments via ChargeCustomer");
    expect(overview).toContain("Planned, not built yet: `billing`, `billing/xero`.");
  });

  it("briefs a planned component: goal, location, nested components, what it can use, rules", () => {
    const brief = componentBrief(loadBriefInput(root), "billing");
    expect(brief).toMatch(/^# Billing \(planned, not built yet\)/);
    expect(brief).toContain("## Goal\n\nGenerate an invoice when an order is paid.\nOrders calls it.");
    expect(brief).toContain("## Where the code goes\n\n- `src/billing/**`\n\nNothing is there yet.");
    expect(brief).toContain("- **Xero Adaptor** `billing/xero` (planned)\n  code: location not decided yet (no covers)\n  goal: Sync invoices to Xero");
    expect(brief).toContain("- **Shared** `shared` (library, usable without a line)");
    expect(brief).toContain("- **Payments** `payments` — ports: ChargeCustomer");
    expect(brief).toContain("remove `status: planned`");
  });

  it("briefs a built component with its ports' operations and dependencies", () => {
    const orders = componentBrief(loadBriefInput(root), "orders");
    expect(orders).toContain("- **Payments** `payments` via **ChargeCustomer**");
    expect(orders).toContain("`charge(customerId: string, amountCents: int, idempotencyKey?: string) → { chargeId: string, status: ok | declined } raises InsufficientFunds`");
    expect(orders).not.toContain("status: planned");
    expect(componentBrief(loadBriefInput(root), "payments")).toContain("## Used by\n\n- **Orders** `orders` via ChargeCustomer");
  });

  it("finds components by ID or label", () => {
    const { map } = loadBriefInput(root);
    expect(findComponent(map, "Xero Adaptor")?.id).toBe("billing/xero");
    expect(findComponent(map, "BILLING")?.id).toBe("billing");
    expect(findComponent(map, "nope")).toBeUndefined();
  });

  it("gives a file card: its component, dependencies with port operations, libraries, users", () => {
    const card = (f: string) => fileBrief(loadBriefInput(root), loadConfig(root), f);
    const orders = card("src/orders/new-file.ts")!;
    expect(orders.key).toBe("orders");
    expect(orders.text).toContain("`src/orders/new-file.ts` is in component **Orders** `orders`.");
    expect(orders.text).toContain("It may depend on: **Payments** `payments` via ChargeCustomer (charge); libraries anyone may use: **Shared** `shared`.");
    expect(card("src/payments/charge.ts")!.text).toContain("Used by: **Orders** via ChargeCustomer; keep its ports (ChargeCustomer, PaymentGateway) compatible.");
    const billing = card("src/billing/invoice.ts")!;
    expect(billing.key).toBe("billing");
    expect(billing.text).toContain("It's **planned, not built yet**. Build it only if the user asked");
  });

  it("lists where each component's code lives for an unmapped path, and stays quiet outside the map", () => {
    const card = (f: string) => fileBrief(loadBriefInput(root), loadConfig(root), f);
    const loose = card("src/reports/weekly.ts")!;
    expect(loose.key).toBe("unmapped");
    expect(loose.text).toContain("isn't in any component");
    expect(loose.text).toContain("- **Orders** `orders`: `src/orders/**`");
    expect(loose.text).toContain("- **Xero Adaptor** `billing/xero` (planned): location not decided yet");
    // fixtures/node-sample only maps src/**; the map itself is excluded.
    expect(card("README.md")).toBeUndefined();
    expect(card("docs/arch/orders/orders.md")).toBeUndefined();
  });

  it("flags a file two components cover", () => {
    const overlap = fileBrief(loadBriefInput(root), loadConfig(root), "src/orders/old.ts")!;
    expect(overlap.key).toBe("overlap:legacy,orders");
    expect(overlap.text).toContain("an overlap");
  });
});

