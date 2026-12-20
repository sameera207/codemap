import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { componentBrief, fileBrief, loadBriefInput } from "../src/brief.js";
import { loadMap } from "../src/map.js";
import { checkConnect, connectComponents, disconnectComponents, isPlannedLine, setLineNote } from "../src/connect.js";
import { createComponent, editGoal } from "../src/edit.js";
import { markBuilt, NotesChoiceError } from "../src/built.js";
import { loadConfig } from "../src/config.js";
import { analyze } from "../src/analyze.js";

const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
let root: string;
const map = () => loadMap(root, "docs/arch").map;
const read = (f: string) => readFileSync(join(root, f), "utf8");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "codemap-connect-"));
  cpSync(fixture, root, { recursive: true });
  createComponent(root, { id: "billing", label: "Billing", status: "planned", goal: "Invoice paid orders", covers: ["src/billing/**"] });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("planned connections", () => {
  it("connects a built component to a planned one with a note on what it means", () => {
    const files = connectComponents(root, { from: "orders", to: "billing", note: "Orders asks Billing to invoice a paid order" });
    expect(files).toContain("docs/arch/orders/orders.md");
    const text = read("docs/arch/orders/orders.md");
    expect(text).toContain("  - { to: payments, via: ChargeCustomer }\n  - to: billing\n    note: Orders asks Billing to invoice a paid order\n");
    expect(text).toContain("orders -.->|Orders asks Billing to invoice a paid order| billing");
    const line = map().lines.find((l) => l.to === "billing")!;
    expect(line).toEqual({ from: "orders", to: "billing", note: "Orders asks Billing to invoice a paid order" });
    expect(isPlannedLine(map(), line)).toBe(true);
  });

  it("connects a planned component onward, through a port", () => {
    connectComponents(root, { from: "billing", to: "payments", via: "ChargeCustomer", note: "Refunds an invoice" });
    expect(read("docs/arch/billing/billing.md")).toMatch(/lines:\n {2}- to: payments\n {4}via: ChargeCustomer\n {4}note: Refunds an invoice\n/);
    expect(map().lines.find((l) => l.from === "billing")).toMatchObject({ via: "ChargeCustomer", note: "Refunds an invoice" });
  });

  it("refuses lines that the code should decide, or that make no sense", () => {
    expect(checkConnect(root, { from: "orders", to: "notifications" })).toMatch(/both components are built/);
    expect(checkConnect(root, { from: "billing", to: "billing" })).toMatch(/itself/);
    expect(checkConnect(root, { from: "billing", to: "nope" })).toMatch(/no component nope/);
    expect(checkConnect(root, { from: "billing", to: "payments", via: "Nope" })).toMatch(/neither a port/);
    expect(() => connectComponents(root, { from: "orders", to: "billing", note: " " })).toThrow(/what the connection means/);
    connectComponents(root, { from: "orders", to: "billing", note: "Invoice" });
    expect(checkConnect(root, { from: "orders", to: "billing" })).toMatch(/already connects/);
    createComponent(root, { id: "billing/xero", label: "Xero", status: "planned", goal: "Sync invoices" });
    expect(checkConnect(root, { from: "billing/xero", to: "billing" })).toMatch(/nested/);
  });

  it("edits and removes the note, on any declared line", () => {
    setLineNote(root, { from: "orders", to: "payments", via: "ChargeCustomer" }, "Charges the card at checkout");
    expect(read("docs/arch/orders/orders.md")).toContain("  - { to: payments, via: ChargeCustomer, note: Charges the card at checkout }");
    setLineNote(root, { from: "orders", to: "payments", via: "ChargeCustomer" }, "");
    expect(read("docs/arch/orders/orders.md")).toContain("  - { to: payments, via: ChargeCustomer }");
  });

  it("removes planned connections only", () => {
    connectComponents(root, { from: "orders", to: "billing", note: "Invoice" });
    disconnectComponents(root, { from: "orders", to: "billing" });
    expect(read("docs/arch/orders/orders.md")).not.toContain("billing");
    expect(() => disconnectComponents(root, { from: "orders", to: "payments", via: "ChargeCustomer" })).toThrow(/built components/);
  });

  it("passes the note on in briefs, and checks stay clean", async () => {
    connectComponents(root, { from: "orders", to: "billing", note: "Orders asks Billing to invoice a paid order" });
    const input = loadBriefInput(root);
    const billing = componentBrief(input, "billing");
    expect(billing).toContain("- **Orders** `orders`: Orders asks Billing to invoice a paid order");
    expect(billing).toContain("build each one as its note says");
    const orders = componentBrief(input, "orders");
    expect(orders).toContain("- **Billing** `billing` (planned)");
    expect(orders).toContain("  - What it means: Orders asks Billing to invoice a paid order");
    expect(fileBrief(input, loadConfig(root), "src/orders/checkout.ts")!.text).toContain("(Orders asks Billing to invoice a paid order)");
    const a = await analyze(root);
    expect(a.findings.filter((f) => f.severity === "error" && f.component === "orders")).toEqual([]);
  });

  describe("a goal on a line that already works", () => {
    const plan = () => {
      const { id } = editGoal(root, "orders", { add: { text: "Refund cancelled orders", id: "refunds" } });
      connectComponents(root, { from: "orders", to: "payments", via: "ChargeCustomer", goal: id, note: "Refunds a cancelled order" });
    };

    it("plans a second line beside it, told apart by its goal", () => {
      plan();
      const lines = map().lines.filter((l) => l.from === "orders" && l.to === "payments");
      expect(lines).toHaveLength(2);
      expect(lines.find((l) => l.goal)).toMatchObject({ goal: "refunds", note: "Refunds a cancelled order" });
      expect(checkConnect(root, { from: "orders", to: "payments", via: "ChargeCustomer", goal: "refunds" })).toMatch(/planned for goal refunds/);
      setLineNote(root, { from: "orders", to: "payments", via: "ChargeCustomer", goal: "refunds" }, "Refunds before shipping");
      expect(map().lines.find((l) => l.goal === "refunds")!.note).toBe("Refunds before shipping");
      expect(map().lines.find((l) => l.to === "payments" && !l.goal)!.note).toBeUndefined();
      disconnectComponents(root, { from: "orders", to: "payments", via: "ChargeCustomer", goal: "refunds" });
      expect(map().lines.filter((l) => l.from === "orders" && l.to === "payments")).toHaveLength(1);
    });

    it("asks whether to fold the goal's note in when the goal is built", async () => {
      plan();
      await expect(markBuilt(root, "orders#refunds", { force: true })).rejects.toBeInstanceOf(NotesChoiceError);
      const r = await markBuilt(root, "orders#refunds", { force: true, notes: "fold" });
      expect(r.merged).toEqual([{ to: "payments", via: "ChargeCustomer", note: "Refunds a cancelled order", folded: true }]);
      expect(read("docs/arch/orders/orders.md")).toContain("  - { to: payments, via: ChargeCustomer, note: Refunds a cancelled order }");
      expect(map().lines.filter((l) => l.from === "orders" && l.to === "payments")).toEqual([{ from: "orders", to: "payments", via: "ChargeCustomer", note: "Refunds a cancelled order" }]);
    });

    it("keeps the line's note when told to", async () => {
      setLineNote(root, { from: "orders", to: "payments", via: "ChargeCustomer" }, "Charges the card");
      plan();
      const r = await markBuilt(root, "orders#refunds", { force: true, notes: "keep" });
      expect(r.merged[0].folded).toBe(false);
      expect(map().lines.filter((l) => l.from === "orders" && l.to === "payments")).toEqual([{ from: "orders", to: "payments", via: "ChargeCustomer", note: "Charges the card" }]);
    });
  });
});
