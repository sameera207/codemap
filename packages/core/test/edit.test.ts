import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadChart } from "../src/chart.js";
import { applyBoxUpdate, checkMoveBox, checkNewBoxId, createBox, deleteBox, moveBox, retargetBoxFile, updateBox, planDeleteBox, previewCovers, removeLinesTo, toCover } from "../src/edit.js";
import { listRepoFiles } from "../src/files.js";
import { resolveOwnership } from "../src/ownership.js";
import { loadConfig } from "../src/config.js";
import { analyze } from "../src/soundings.js";
import { splitFrontmatter } from "../src/markdown.js";

const BOX = `---
portolan: 1
id: core
label: Core
kind: component
covers:
  - "packages/core/**"
lines:
  - { to: contract, via: PilotContract }
---

# Core

Notes stay.
`;

describe("applyBoxUpdate", () => {
  it("renames the label and the matching heading, keeping formatting", () => {
    const out = applyBoxUpdate(BOX, { label: "Core Engine" });
    expect(out).toContain("label: Core Engine\nkind: component");
    expect(out).toContain('  - "packages/core/**"');
    expect(out).toContain("  - { to: contract, via: PilotContract }");
    expect(out).toContain("# Core Engine\n\nNotes stay.");
  });

  it("leaves a heading alone when it differs from the old label", () => {
    const out = applyBoxUpdate(BOX.replace("# Core", "# The core"), { label: "Engine" });
    expect(out).toContain("# The core");
  });

  it("adds a description after the label, then updates and removes it", () => {
    const added = applyBoxUpdate(BOX, { description: "Chart model and CLI: shared by everything" });
    expect(added).toContain("label: Core\ndescription: \"Chart model and CLI: shared by everything\"\nkind:");
    expect(splitFrontmatter(added).frontmatter?.description).toBe("Chart model and CLI: shared by everything");
    const changed = applyBoxUpdate(added, { description: "New" });
    expect(splitFrontmatter(changed).frontmatter?.description).toBe("New");
    expect(applyBoxUpdate(changed, { description: "" })).toBe(BOX);
  });

  it("rejects empty and multi-line values", () => {
    expect(() => applyBoxUpdate(BOX, { label: "  " })).toThrow(/empty/);
    expect(() => applyBoxUpdate(BOX, { description: "a\nb" })).toThrow(/single line/);
  });
});

describe("applyBoxUpdate covers", () => {
  it("replaces covers with a quoted block list, and an empty list inline", () => {
    const out = applyBoxUpdate(BOX, { covers: ["packages/core/**", "./scripts/x.mjs", "packages/core/**", " "] });
    expect(out).toContain('covers:\n  - "packages/core/**"\n  - "scripts/x.mjs"\nlines:');
    expect(applyBoxUpdate(BOX, { covers: [] })).toContain("covers: []\nlines:");
  });
});

describe("creating boxes on a copy of fixtures/node-sample", () => {
  const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "portolan-edit-"));
    cpSync(fixture, root, { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("validates new IDs", () => {
    expect(checkNewBoxId(root, "reports")).toBeUndefined();
    expect(checkNewBoxId(root, "Reports")).toMatch(/lowercase/);
    expect(checkNewBoxId(root, "orders")).toMatch(/already exists/);
    expect(checkNewBoxId(root, "nope/child")).toMatch(/parent box nope/);
    expect(checkNewBoxId(root, "orders/ports")).toMatch(/reserved/);
    expect(checkNewBoxId(root, "orders/refunds")).toBeUndefined();
  });

  it("writes a box file that loads, owns its files and renders", () => {
    const written = createBox(root, { id: "misc", label: "Misc: odds & ends", description: "Loose files", covers: ["src/uncharted.ts"] });
    expect(written).toContain("docs/arch/misc/misc.md");
    expect(written).toContain("docs/arch/system.md");
    const { chart } = loadChart(root, "docs/arch");
    expect(chart.boxes.find((b) => b.id === "misc")).toMatchObject({ label: "Misc: odds & ends", description: "Loose files", kind: "component", covers: ["src/uncharted.ts"] });
    const text = readFileSync(join(root, "docs/arch/misc/misc.md"), "utf8");
    expect(text).toContain("# Misc: odds & ends");
    expect(text).toContain("<!-- portolan:generated:start -->");
    expect(() => createBox(root, { id: "misc", label: "Again" })).toThrow(/already exists/);
  });

  it("plans a delete: chart files, owned files, inbound lines", () => {
    expect(planDeleteBox(root, "payments")).toEqual({
      id: "payments",
      label: "Payments",
      chartFiles: ["docs/arch/payments/payments.md", "docs/arch/payments/ports/charge_customer.yaml", "docs/arch/payments/ports/payment_gateway.yaml"],
      ownedFiles: 1,
      linesRemoved: [{ from: "orders", to: "payments", via: "ChargeCustomer" }],
      nested: [],
    });
  });

  it("deletes a box: folder and inbound lines go, source files stay and become uncharted", () => {
    mkdirSync(join(root, ".portolan"), { recursive: true });
    writeFileSync(join(root, ".portolan/layout.json"), JSON.stringify({ payments: { x: 1, y: 2 }, orders: { x: 3, y: 4 } }));
    const changed = deleteBox(root, "payments");
    expect(changed).toEqual(expect.arrayContaining(["docs/arch/payments/payments.md", "docs/arch/orders/orders.md"]));
    expect(existsSync(join(root, "docs/arch/payments"))).toBe(false);
    expect(existsSync(join(root, "src/payments/charge.ts"))).toBe(true);
    const orders = readFileSync(join(root, "docs/arch/orders/orders.md"), "utf8");
    expect(orders).not.toContain("lines:");
    expect(orders).toContain('  - "src/orders/**"\n---');
    const { chart, findings } = loadChart(root, "docs/arch");
    expect(chart.boxes.map((b) => b.id)).not.toContain("payments");
    expect(findings.filter((f) => f.check === "chart")).toEqual([]);
    const config = loadConfig(root);
    expect(resolveOwnership(chart, listRepoFiles(root), config).uncharted).toContain("src/payments/charge.ts");
    expect(JSON.parse(readFileSync(join(root, ".portolan/layout.json"), "utf8"))).toEqual({ orders: { x: 3, y: 4 } });
  });

  it("refuses to delete a box that has nested boxes", () => {
    createBox(root, { id: "payments/gateway", label: "Gateway" });
    expect(planDeleteBox(root, "payments").nested).toEqual(["payments/gateway"]);
    expect(() => deleteBox(root, "payments")).toThrow(/nested boxes \(payments\/gateway\)/);
    expect(existsSync(join(root, "docs/arch/payments/payments.md"))).toBe(true);
    deleteBox(root, "payments/gateway");
    expect(existsSync(join(root, "docs/arch/payments/gateway"))).toBe(false);
  });

  it("moves a box inside another: folder, id, ports and inbound lines follow", () => {
    mkdirSync(join(root, ".portolan"), { recursive: true });
    writeFileSync(join(root, ".portolan/layout.json"), JSON.stringify({ payments: { x: 1, y: 2 } }));
    const { id } = moveBox(root, "payments", "shared");
    expect(id).toBe("shared/payments");
    expect(existsSync(join(root, "docs/arch/payments"))).toBe(false);
    const moved = readFileSync(join(root, "docs/arch/shared/payments/payments.md"), "utf8");
    expect(moved).toContain("id: shared/payments\nlabel: Payments");
    expect(moved).toContain("  - { to: stripe, via: PaymentGateway }");
    expect(readFileSync(join(root, "docs/arch/shared/payments/ports/charge_customer.yaml"), "utf8")).toContain("box: shared/payments\n");
    expect(readFileSync(join(root, "docs/arch/orders/orders.md"), "utf8")).toContain("  - { to: shared/payments, via: ChargeCustomer }");
    expect(JSON.parse(readFileSync(join(root, ".portolan/layout.json"), "utf8"))).toEqual({ "shared/payments": { x: 1, y: 2 } });
    expect(readFileSync(join(root, "docs/arch/stripe/stripe.md"), "utf8")).toContain("adapter: shared/payments\n");

    const { chart, findings } = loadChart(root, "docs/arch");
    expect(findings.filter((f) => f.check === "chart" || f.check === "parse")).toEqual([]);
    expect(chart.boxes.find((b) => b.id === "shared/payments")?.parent).toBe("shared");
    const { owner } = resolveOwnership(chart, listRepoFiles(root), loadConfig(root));
    expect(owner.get("src/payments/charge.ts")).toBe("shared/payments");

    expect(moveBox(root, "shared/payments", undefined).id).toBe("payments");
    expect(readFileSync(join(root, "docs/arch/orders/orders.md"), "utf8")).toContain("  - { to: payments, via: ChargeCustomer }");
    expect(readFileSync(join(root, "docs/arch/payments/payments.md"), "utf8")).toContain("id: payments\n");
  });

  it("moves nested boxes along with their parent", () => {
    createBox(root, { id: "payments/gateway", label: "Gateway" });
    moveBox(root, "payments", "orders");
    const { chart } = loadChart(root, "docs/arch");
    expect(chart.boxes.map((b) => b.id)).toEqual(expect.arrayContaining(["orders/payments", "orders/payments/gateway"]));
    expect(readFileSync(join(root, "docs/arch/orders/payments/gateway/gateway.md"), "utf8")).toContain("id: orders/payments/gateway\n");
  });

  it("refuses moves into itself, a nested box, the same place or onto an existing box", () => {
    createBox(root, { id: "payments/gateway", label: "Gateway" });
    expect(checkMoveBox(root, "payments", "payments")).toMatch(/inside itself/);
    expect(checkMoveBox(root, "payments", "payments/gateway")).toMatch(/inside itself/);
    expect(checkMoveBox(root, "payments/gateway", "payments")).toMatch(/already inside/);
    expect(checkMoveBox(root, "orders", undefined)).toMatch(/already at the top level/);
    createBox(root, { id: "gateway", label: "Other gateway" });
    expect(checkMoveBox(root, "payments/gateway", undefined)).toMatch(/already exists/);
    expect(checkMoveBox(root, "orders", "nope")).toMatch(/no box nope/);
  });

  it("turns picked paths into covers", () => {
    expect(toCover(root, join(root, "src/orders"))).toBe("src/orders/**");
    expect(toCover(root, join(root, "src/uncharted.ts"))).toBe("src/uncharted.ts");
    expect(() => toCover(root, tmpdir())).toThrow(/outside the repo/);
  });

  it("previews what covers would own, newly charted files and overlaps", () => {
    const p = previewCovers(root, ["src/uncharted.ts", "src/payments/**", "src/nothing/**"]);
    expect(p.files).toEqual(["src/payments/charge.ts", "src/uncharted.ts"]);
    expect(p.newlyCharted).toBe(1);
    expect(p.conflicts).toEqual([{ file: "src/payments/charge.ts", owner: "payments" }]);
    expect(p.covers.find((c) => c.glob === "src/nothing/**")?.count).toBe(0);
    // A box nested under payments doesn't overlap with it: the deepest box wins, so the files move.
    const nested = previewCovers(root, ["src/payments/**"], "payments/gateway");
    expect(nested.conflicts).toEqual([]);
    expect(nested.moved).toEqual([{ file: "src/payments/charge.ts", from: "payments" }]);
  });

  it("moves a parent's files into a new nested box without an overlap", async () => {
    createBox(root, { id: "payments/charging", label: "Charging", covers: ["src/payments/charge.ts"] });
    const a = await analyze(root);
    expect(a.filesByBox["payments/charging"]).toEqual(["src/payments/charge.ts"]);
    expect(a.filesByBox.payments).toEqual([]);
    expect(a.findings.filter((f) => f.check === "overlap" && f.file === "src/payments/charge.ts")).toEqual([]);
    // The parent's files a child already owns don't count as the parent's in its own preview.
    expect(previewCovers(root, ["src/payments/**"], "payments").files).toEqual([]);
  });
});

describe("retargetBoxFile", () => {
  it("follows a moved box in ids, lines and kind-specific fields, leaving others alone", () => {
    const text = [
      "---",
      "id: a/b",
      "owner: a",
      "adapter: ab",
      "messages:",
      "  - { name: x, publishers: [a, c], consumers: [a/b] }",
      "lines:",
      "  - { to: a/b/c, via: P }",
      "  - a",
      "---",
      "",
    ].join("\n");
    const out = retargetBoxFile(text, "a", "z/a");
    expect(out).toContain("id: z/a/b\nowner: z/a\nadapter: ab\n");
    expect(out).toContain("publishers: [ z/a, c ]");
    expect(out).toContain("consumers: [ z/a/b ]");
    expect(out).toContain("  - { to: z/a/b/c, via: P }\n  - z/a\n");
  });
});

describe("removeLinesTo", () => {
  it("drops matching flow-map and string lines, keeps the rest", () => {
    const text = "---\nid: a\nlines:\n  - { to: b, via: P }\n  - c\n  - b\n---\n# A\n";
    expect(removeLinesTo(text, "b")).toBe("---\nid: a\nlines:\n  - c\n---\n# A\n");
    expect(removeLinesTo(text, "zzz")).toBe(text);
  });
});

describe("planned boxes", () => {
  const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "portolan-planned-"));
    cpSync(fixture, root, { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const GOAL = "Generate an invoice when an order is paid.\n\nOrders calls it; it uses Payments for refunds.";

  it("creates a planned box with a multi-line goal that loads back intact", () => {
    createBox(root, { id: "billing", label: "Billing", status: "planned", goal: GOAL + "  \n", covers: ["src/billing/**"] });
    const text = readFileSync(join(root, "docs/arch/billing/billing.md"), "utf8");
    expect(text).toContain("status: planned\ngoal: |\n  Generate an invoice when an order is paid.\n\n  Orders calls it;");
    const box = loadChart(root, "docs/arch").chart.boxes.find((b) => b.id === "billing");
    expect(box).toMatchObject({ status: "planned", goal: GOAL });
    expect(text).toContain('billing["Billing (planned)"]');
    expect(text).toContain("classDef planned");
  });

  it("doesn't warn about a planned box's covers matching nothing, until it's built", async () => {
    createBox(root, { id: "billing", label: "Billing", status: "planned", goal: "x", covers: ["src/billing/**"] });
    const stale = async () => (await analyze(root)).findings.filter((f) => f.check === "stale-cover" && f.box === "billing");
    expect(await stale()).toEqual([]);
    updateBox(root, "billing", { status: null });
    expect(await stale()).toHaveLength(1);
  });

  it("sets, edits and clears status and goal in place", () => {
    const planned = applyBoxUpdate(BOX, { status: "planned", goal: GOAL });
    expect(planned).toContain("label: Core\nstatus: planned\ngoal: |-\n  Generate an invoice when an order is paid.\n\n  Orders");
    expect(splitFrontmatter(planned).frontmatter).toMatchObject({ status: "planned", goal: GOAL });
    const edited = applyBoxUpdate(planned, { goal: "One line now" });
    expect(edited).toContain("status: planned\ngoal: One line now\nkind:");
    expect(applyBoxUpdate(edited, { status: null, goal: "" })).toBe(BOX);
  });

  it("rejects an unknown status", () => {
    writeFileSync(join(root, "docs/arch/orders/orders.md"), readFileSync(join(root, "docs/arch/orders/orders.md"), "utf8").replace("label: Orders", "label: Orders\nstatus: maybe"));
    expect(loadChart(root, "docs/arch").findings.some((f) => f.check === "parse" && /status/.test(f.message))).toBe(true);
  });
});
