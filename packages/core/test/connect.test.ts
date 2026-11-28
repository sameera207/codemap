import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { boxBrief, fileBrief, loadBriefInput } from "../src/brief.js";
import { loadChart } from "../src/chart.js";
import { checkConnect, connectBoxes, disconnectBoxes, isPlannedLine, setLineNote } from "../src/connect.js";
import { createBox } from "../src/edit.js";
import { loadConfig } from "../src/config.js";
import { analyze } from "../src/soundings.js";

const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
let root: string;
const chart = () => loadChart(root, "docs/arch").chart;
const read = (f: string) => readFileSync(join(root, f), "utf8");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "portolan-connect-"));
  cpSync(fixture, root, { recursive: true });
  createBox(root, { id: "billing", label: "Billing", status: "planned", goal: "Invoice paid orders", covers: ["src/billing/**"] });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("planned connections", () => {
  it("connects a built box to a planned one with a note on what it means", () => {
    const files = connectBoxes(root, { from: "orders", to: "billing", note: "Orders asks Billing to invoice a paid order" });
    expect(files).toContain("docs/arch/orders/orders.md");
    const text = read("docs/arch/orders/orders.md");
    expect(text).toContain("  - { to: payments, via: ChargeCustomer }\n  - to: billing\n    note: Orders asks Billing to invoice a paid order\n");
    expect(text).toContain("orders -.->|Orders asks Billing to invoice a paid order| billing");
    const line = chart().lines.find((l) => l.to === "billing")!;
    expect(line).toEqual({ from: "orders", to: "billing", note: "Orders asks Billing to invoice a paid order" });
    expect(isPlannedLine(chart(), line)).toBe(true);
  });

  it("connects a planned box onward, through a port", () => {
    connectBoxes(root, { from: "billing", to: "payments", via: "ChargeCustomer", note: "Refunds an invoice" });
    expect(read("docs/arch/billing/billing.md")).toMatch(/lines:\n {2}- to: payments\n {4}via: ChargeCustomer\n {4}note: Refunds an invoice\n/);
    expect(chart().lines.find((l) => l.from === "billing")).toMatchObject({ via: "ChargeCustomer", note: "Refunds an invoice" });
  });

  it("refuses lines that the code should decide, or that make no sense", () => {
    expect(checkConnect(root, { from: "orders", to: "notifications" })).toMatch(/both boxes are built/);
    expect(checkConnect(root, { from: "billing", to: "billing" })).toMatch(/itself/);
    expect(checkConnect(root, { from: "billing", to: "nope" })).toMatch(/no box nope/);
    expect(checkConnect(root, { from: "billing", to: "payments", via: "Nope" })).toMatch(/neither a port/);
    expect(() => connectBoxes(root, { from: "orders", to: "billing", note: " " })).toThrow(/what the connection means/);
    connectBoxes(root, { from: "orders", to: "billing", note: "Invoice" });
    expect(checkConnect(root, { from: "orders", to: "billing" })).toMatch(/already connects/);
    createBox(root, { id: "billing/xero", label: "Xero", status: "planned", goal: "Sync invoices" });
    expect(checkConnect(root, { from: "billing/xero", to: "billing" })).toMatch(/nested/);
  });

  it("edits and removes the note, on any declared line", () => {
    setLineNote(root, { from: "orders", to: "payments", via: "ChargeCustomer" }, "Charges the card at checkout");
    expect(read("docs/arch/orders/orders.md")).toContain("  - { to: payments, via: ChargeCustomer, note: Charges the card at checkout }");
    setLineNote(root, { from: "orders", to: "payments", via: "ChargeCustomer" }, "");
    expect(read("docs/arch/orders/orders.md")).toContain("  - { to: payments, via: ChargeCustomer }");
  });

  it("removes planned connections only", () => {
    connectBoxes(root, { from: "orders", to: "billing", note: "Invoice" });
    disconnectBoxes(root, { from: "orders", to: "billing" });
    expect(read("docs/arch/orders/orders.md")).not.toContain("billing");
    expect(() => disconnectBoxes(root, { from: "orders", to: "payments", via: "ChargeCustomer" })).toThrow(/built boxes/);
  });

  it("passes the note on in briefs, and soundings stay clean", async () => {
    connectBoxes(root, { from: "orders", to: "billing", note: "Orders asks Billing to invoice a paid order" });
    const input = loadBriefInput(root);
    const billing = boxBrief(input, "billing");
    expect(billing).toContain("- **Orders** `orders`: Orders asks Billing to invoice a paid order");
    expect(billing).toContain("build each one as its note says");
    const orders = boxBrief(input, "orders");
    expect(orders).toContain("- **Billing** `billing` (planned)");
    expect(orders).toContain("  - What it means: Orders asks Billing to invoice a paid order");
    expect(fileBrief(input, loadConfig(root), "src/orders/checkout.ts")!.text).toContain("(Orders asks Billing to invoice a paid order)");
    const a = await analyze(root);
    expect(a.findings.filter((f) => f.severity === "error" && f.box === "orders")).toEqual([]);
  });
});
