import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { componentBrief, fileBrief, loadBriefInput } from "../src/brief.js";
import { loadMap } from "../src/map.js";
import { checkConnect, connectComponents, disconnectComponents, isPlannedLine, keepLine, planRemoval, setLineNote } from "../src/connect.js";
import { createComponent, editGoal } from "../src/edit.js";
import { markBuilt, NotBuiltError, NotesChoiceError } from "../src/built.js";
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

describe("a goal that removes a line that works today", () => {
  const adapter = fileURLToPath(new URL("../../../node_modules/codemap-adapter-node/adapter.mjs", import.meta.url));
  const withAdapter = () => {
    const config = join(root, ".codemap/config.yaml");
    writeFileSync(config, readFileSync(config, "utf8").replace("node ../../node_modules/codemap-adapter-node/adapter.mjs", `node ${adapter}`));
  };
  const line = { from: "orders", to: "payments", via: "ChargeCustomer" };

  it("marks the line with a new goal, and keeps it until the goal is built", () => {
    const r = planRemoval(root, line, { add: { text: "Charge through the checkout queue instead of calling Payments" } });
    expect(r.goal).toBe("charge-through-checkout-queue");
    const text = read("docs/arch/orders/orders.md");
    expect(text).toContain(`  - { to: payments, via: ChargeCustomer, remove: ${r.goal} }`);
    expect(text).toContain("orders --x|ChargeCustomer| payments");
    expect(map().lines.find((l) => l.to === "payments")).toMatchObject({ remove: r.goal });
    expect(() => planRemoval(root, line, { id: r.goal })).toThrow(/already to be removed/);
    const brief = componentBrief(loadBriefInput(root), `orders`, r.goal);
    expect(brief).toContain("Connections it removes");
    expect(brief).toContain("- ✕ **Payments** `payments` via **ChargeCustomer**");
  });

  it("refuses planned lines and goals that aren't open", () => {
    connectComponents(root, { from: "orders", to: "billing", note: "Invoice" });
    expect(() => planRemoval(root, { from: "orders", to: "billing" }, { add: { text: "x" } })).toThrow(/remove the connection instead/);
    expect(() => planRemoval(root, line, { id: "nope" })).toThrow(/no open goal nope/);
  });

  it("keeps the line when the removal is cancelled or the goal is dropped", () => {
    const { goal } = planRemoval(root, line, { add: { text: "Drop the direct call", id: "drop-call" } });
    keepLine(root, line);
    expect(map().lines.find((l) => l.to === "payments")!.remove).toBeUndefined();
    expect(map().components.find((b) => b.id === "orders")!.goals?.map((g) => g.id)).toEqual([goal]);
    planRemoval(root, line, { id: goal });
    editGoal(root, "orders", { remove: goal, lines: "drop" });
    expect(map().lines.find((l) => l.to === "payments")).toEqual({ from: "orders", to: "payments", via: "ChargeCustomer" });
  });

  it("is marked built only once the code no longer uses the line, which then goes", async () => {
    withAdapter();
    const { goal } = planRemoval(root, line, { add: { text: "Drop the direct call", id: "drop-call" } });
    const err = await markBuilt(root, `orders#${goal}`).catch((e: NotBuiltError) => e);
    expect(err).toBeInstanceOf(NotBuiltError);
    expect((err as NotBuiltError).message).toMatch(/still uses payments/);
    expect((err as NotBuiltError).refs.map((r) => `${r.from}:${r.line}`)).toContain("src/orders/checkout.ts:1");
    const file = join(root, "src/orders/checkout.ts");
    writeFileSync(file, readFileSync(file, "utf8").replace(/^import \{ charge \}.*\n/m, "").replace("await charge(customerId, amountCents)", "{ customerId, amountCents }"));
    // Past the line check now: only the fixture's own check errors in Orders hold it.
    await expect(markBuilt(root, `orders#${goal}`)).rejects.toThrow(/check errors in its files/);
    const r = await markBuilt(root, `orders#${goal}`, { force: true });
    expect(r.removedLines).toEqual([{ to: "payments", via: "ChargeCustomer" }]);
    expect(map().lines.some((l) => l.from === "orders" && l.to === "payments")).toBe(false);
    expect(map().components.find((b) => b.id === "orders")!.goals).toBeUndefined();
  });

  it("flags a `remove` that names no open goal", () => {
    const file = join(root, "docs/arch/orders/orders.md");
    writeFileSync(file, readFileSync(file, "utf8").replace("via: ChargeCustomer }", "via: ChargeCustomer, remove: gone }"));
    const { map: m, findings } = loadMap(root, "docs/arch");
    expect(findings.some((f) => /removed by goal gone/.test(f.message))).toBe(true);
    expect(m.lines.find((l) => l.to === "payments")!.remove).toBeUndefined();
  });
});
