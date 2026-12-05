import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { componentBrief, fileBrief, loadBriefInput, systemBrief } from "../src/brief.js";
import { loadConfig } from "../src/config.js";
import { applyGoalEdit, editGoal, goalIdFor } from "../src/edit.js";
import { loadMap } from "../src/map.js";
import { checkConnect, connectComponents, isPlannedLine } from "../src/connect.js";

const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
const FILE = "---\ncodemap: 1\nid: orders\nlabel: Orders\n# keep me\ncovers: [\"src/orders/**\"]\n---\n\n# Orders\n\nNotes.\n";

describe("goal IDs", () => {
  it("slugs the first words, skipping filler, and avoids taken IDs", () => {
    expect(goalIdFor("Export the canvas as PNG via core", [])).toBe("export-canvas-as-png");
    expect(goalIdFor("Export the canvas as PNG!", ["export-canvas-as-png"])).toBe("export-canvas-as-png-2");
    expect(goalIdFor("!!!", [])).toBe("goal");
  });
});

describe("applyGoalEdit", () => {
  it("adds goals after the label, keeping comments and notes; removing the last drops the list", () => {
    const one = applyGoalEdit(FILE, { add: { text: "Refund cancelled orders\nvia Payments" } });
    expect(one.id).toBe("refund-cancelled-orders-via");
    expect(one.text).toContain("label: Orders\ngoals:\n  - id: refund-cancelled-orders-via\n    text: |-\n      Refund cancelled orders\n      via Payments\n# keep me");
    expect(one.text).toContain("\n# Orders\n\nNotes.\n");
    const two = applyGoalEdit(one.text, { add: { text: "Split checkout", id: "split" } });
    const changed = applyGoalEdit(two.text, { update: { id: "split", text: "Split checkout into steps" } });
    expect(changed.text).toContain("  - id: split\n    text: Split checkout into steps");
    const removed = applyGoalEdit(applyGoalEdit(changed.text, { remove: "split" }).text, { remove: "refund-cancelled-orders-via" });
    // The YAML writer re-spaces flow lists (`[ "x" ]`), as every frontmatter edit does; the goals key is gone.
    expect(removed.text).toBe(FILE.replace('["src/orders/**"]', '[ "src/orders/**" ]'));
  });

  it("rejects empty text, bad or duplicate IDs and unknown goals", () => {
    expect(() => applyGoalEdit(FILE, { add: { text: "  " } })).toThrow("needs text");
    expect(() => applyGoalEdit(FILE, { add: { text: "x", id: "Not OK" } })).toThrow("lowercase words");
    const one = applyGoalEdit(FILE, { add: { text: "x", id: "dup" } }).text;
    expect(() => applyGoalEdit(one, { add: { text: "y", id: "dup" } })).toThrow("already exists");
    expect(() => applyGoalEdit(one, { remove: "nope" })).toThrow("no goal nope");
  });
});

describe("goals in a map", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "codemap-goals-"));
    cpSync(fixture, root, { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const load = () => loadMap(root, loadConfig(root).mapRoot);

  it("loads goals written by editGoal, and reports malformed ones", () => {
    const { id } = editGoal(root, "orders", { add: { text: "Refund cancelled orders through Payments" } });
    expect(load().map.components.find((b) => b.id === "orders")?.goals).toEqual([{ id, text: "Refund cancelled orders through Payments" }]);

    const file = join(root, "docs/arch/orders/orders.md");
    writeFileSync(file, readFileSync(file, "utf8").replace(/goals:[\s\S]*?(?=\n\w)/, "goals:\n  - id: Bad Id\n    text: x\n  - id: ok\n  - id: twice\n    text: a\n  - id: twice\n    text: b"));
    const { map, findings } = load();
    expect(map.components.find((b) => b.id === "orders")?.goals).toEqual([{ id: "twice", text: "a" }]);
    const messages = findings.filter((f) => f.check === "parse").map((f) => f.message);
    expect(messages).toEqual(expect.arrayContaining([expect.stringContaining("lowercase words"), "goal ok needs a `text` saying what to build", "goal twice is listed twice"]));
  });

  it("puts open goals in the map, the component brief, a focused brief and file cards", () => {
    editGoal(root, "orders", { add: { text: "Refund cancelled orders\nthrough Payments", id: "refunds" } });
    editGoal(root, "orders", { add: { text: "Split checkout", id: "split" } });
    const input = loadBriefInput(root);

    const overview = systemBrief(input);
    expect(overview).toContain("  open goal `orders#refunds`: Refund cancelled orders through Payments");
    expect(overview).toContain("Open goals (agreed changes, not built yet): `orders#refunds`, `orders#split`.");

    const brief = componentBrief(input, "orders");
    expect(brief).toContain("## Open goals\n\nAgreed changes to this component, not built yet:\n- `refunds`: Refund cancelled orders\n  through Payments\n- `split`: Split checkout");
    expect(brief).toContain("Build an open goal only if the user asked (`/codemap:build orders#<goal>`)");

    const focused = componentBrief(input, "orders", "refunds");
    expect(focused).toContain("## Goal to build: `orders#refunds`\n\nRefund cancelled orders\nthrough Payments");
    expect(focused).toContain("## Other open goals\n\nAgreed changes to this component, not built yet:\n- `split`: Split checkout");
    expect(focused).toContain("remove `refunds` from `goals:` in `docs/arch/orders/orders.md`");
    expect(() => componentBrief(input, "orders", "nope")).toThrow("no goal nope in orders. Open goals: refunds, split");

    const card = fileBrief(input, loadConfig(root), "src/orders/checkout.ts");
    expect(card?.text).toContain("- Open goals (agreed, not built yet): `orders#refunds` (Refund cancelled orders through Payments), `orders#split` (Split checkout).");
  });
});

describe("connections planned for a goal", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "codemap-goal-lines-"));
    cpSync(fixture, root, { recursive: true });
    editGoal(root, "notifications", { add: { text: "Email a receipt after payment", id: "receipts" } });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const load = () => loadMap(root, loadConfig(root).mapRoot);
  const line = { from: "notifications", to: "payments", note: "Reads the charge to put on the receipt" };

  it("lets two built components connect only for an open goal of the starting one", () => {
    expect(checkConnect(root, line)).toMatch(/pick which of Notifications's open goals/);
    expect(checkConnect(root, { ...line, from: "payments", to: "notifications" })).toMatch(/add a goal to Payments first/);
    expect(checkConnect(root, { ...line, goal: "nope" })).toMatch(/no open goal nope/);
    expect(checkConnect(root, { ...line, goal: "receipts" })).toBeUndefined();
    connectComponents(root, { ...line, goal: "receipts" });
    const { map, findings } = load();
    const l = map.lines.find((x) => x.from === "notifications" && x.to === "payments")!;
    expect(l).toMatchObject({ goal: "receipts", note: line.note });
    expect(isPlannedLine(map, l)).toBe(true);
    expect(findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(readFileSync(join(root, "docs/arch/notifications/notifications.md"), "utf8")).toContain("goal: receipts");
  });

  it("puts the goal's connections in its brief", () => {
    connectComponents(root, { ...line, goal: "receipts" });
    const input = loadBriefInput(root);
    expect(componentBrief(input, "notifications")).toContain("- `receipts`: Email a receipt after payment (1 planned connection)");
    expect(componentBrief(input, "notifications")).toContain("`payments` (planned for goal `notifications#receipts`)");
    const focused = componentBrief(input, "notifications", "receipts");
    expect(focused).toContain("Connections planned for it (approved: build each as its note says):\n- → **Payments** `payments`: Reads the charge to put on the receipt");
    expect(focused).toContain("and remove `goal: receipts` from its lines");
    expect(componentBrief(input, "payments")).toContain("**Notifications** `notifications` (planned for goal `notifications#receipts`): Reads the charge");
  });

  it("keeps the lines as ordinary lines when the goal is built, and drops them when it's abandoned", () => {
    connectComponents(root, { ...line, goal: "receipts" });
    editGoal(root, "notifications", { remove: "receipts" });
    let l = load().map.lines.find((x) => x.from === "notifications" && x.to === "payments")!;
    expect(l.goal).toBeUndefined();
    expect(l.note).toBe(line.note);

    editGoal(root, "notifications", { add: { text: "Text a receipt", id: "sms" } });
    connectComponents(root, { from: "notifications", to: "orders", goal: "sms", note: "Looks up the order" });
    editGoal(root, "notifications", { remove: "sms", lines: "drop" });
    const { map } = load();
    expect(map.lines.some((x) => x.from === "notifications" && x.to === "orders")).toBe(false);
    expect(map.lines.some((x) => x.from === "notifications" && x.to === "payments")).toBe(true);
  });

  it("reports a line planned for a goal that isn't open", () => {
    const file = join(root, "docs/arch/notifications/notifications.md");
    connectComponents(root, { ...line, goal: "receipts" });
    writeFileSync(file, readFileSync(file, "utf8").replace(/goals:[\s\S]*?(?=\n\w)/, ""));
    const { map, findings } = load();
    expect(findings.map((f) => f.message)).toContain(
      "line to payments is planned for goal receipts, but notifications has no open goal receipts. Remove `goal:` from the line once the goal is built, or the line if it's dropped",
    );
    expect(map.lines.find((x) => x.from === "notifications" && x.to === "payments")?.goal).toBeUndefined();
  });
});
