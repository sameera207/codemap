import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { changeBrief, changeExport, componentBrief, loadBriefInput, systemBrief } from "../src/brief.js";
import { changeGoals } from "../src/change.js";
import { loadConfig } from "../src/config.js";
import { connectComponents } from "../src/connect.js";
import { checkNewComponentId, createChange, createComponent, editGoal, finishChange, updateComponent } from "../src/edit.js";
import { loadMap } from "../src/map.js";

const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
let root: string;
const load = () => loadMap(root, loadConfig(root).mapRoot);
const file = () => readFileSync(join(root, "docs/arch/changes/refunds.md"), "utf8");

/** Refunds: a new component, a goal on Orders, and the lines between them and Payments. */
function design() {
  createChange(root, { id: "refunds", title: "Refunds for cancelled orders", body: "## Problem\n\nCustomers wait days for refunds.\n\n## Decisions\n\n- Refund through the provider." });
  createComponent(root, { id: "refunds", label: "Refunds", status: "planned", change: "refunds", goal: "Refund a cancelled order", covers: ["src/refunds/**"] });
  editGoal(root, "orders", { add: { id: "refund-on-cancel", text: "Start a refund when an order is cancelled", change: "refunds" } });
  connectComponents(root, { from: "orders", to: "refunds", goal: "refund-on-cancel", note: "Orders asks Refunds to refund a cancelled order" });
  connectComponents(root, { from: "refunds", to: "payments", via: "ChargeCustomer", note: "Refunds reverses the charge" });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "codemap-changes-"));
  cpSync(fixture, root, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("changes in the map", () => {
  it("loads a change file: title and the design without its heading or generated block", () => {
    design();
    const { map, findings } = load();
    expect(map.changes).toEqual([
      { id: "refunds", title: "Refunds for cancelled orders", notes: [], file: "docs/arch/changes/refunds.md", body: "## Problem\n\nCustomers wait days for refunds.\n\n## Decisions\n\n- Refund through the provider." },
    ]);
    expect(map.components.some((b) => b.id === "changes")).toBe(false);
    expect(findings.filter((f) => f.severity === "error" && f.check === "map")).toEqual([]);
  });

  it("lists a change's goals with what each needs, without ordering them for building", () => {
    design();
    expect(changeGoals(load().map, "refunds").map((s) => [s.ref, s.needs])).toEqual([
      ["refunds", []],
      ["orders#refund-on-cancel", ["refunds"]],
    ]);
  });

  it("reports goals of a missing change, a built component still tagged, and a change with no goals", () => {
    createChange(root, { id: "empty", title: "Nothing yet" });
    createChange(root, { id: "refunds", title: "Refunds" });
    createComponent(root, { id: "refunds", label: "Refunds", status: "planned", change: "refunds" });
    updateComponent(root, "refunds", { status: null });
    rmSync(join(root, "docs/arch/changes/refunds.md"));
    const messages = load().findings.map((f) => `${f.severity}: ${f.message}`);
    expect(messages).toContain("error: refunds is part of change refunds, but there's no changes/refunds.md");
    expect(messages).toContain("error: refunds is built: remove `change: refunds` (a change's new components drop the tag once built)");
    expect(messages).toContain("warning: change empty has no goals left: delete docs/arch/changes/empty.md if it's built (`codemap change done empty`), or add its goals");
  });

  it("validates new changes and reserves the changes folder", () => {
    createChange(root, { id: "refunds", title: "Refunds" });
    expect(() => createChange(root, { id: "refunds", title: "Again" })).toThrow("already exists");
    expect(() => createChange(root, { id: "Bad Id", title: "x" })).toThrow("lowercase words");
    expect(() => createChange(root, { id: "ok", title: " " })).toThrow("needs a title");
    expect(() => editGoal(root, "orders", { add: { text: "x", change: "nope" } })).toThrow("no change nope");
    expect(() => createComponent(root, { id: "x", label: "X", change: "refunds" })).toThrow("only a planned component");
    expect(checkNewComponentId(root, "changes")).toMatch(/reserved/);
    expect(file()).toContain("## Problem\n\n## Decisions\n\n## Out of scope\n\n## Open questions\n");
  });
});

describe("rendering and briefs", () => {
  it("renders the change's diagram and goals into its file", () => {
    design();
    const text = file();
    expect(text).toContain('  refunds["Refunds (planned)"]');
    expect(text).toContain("  orders -.->|Orders asks Refunds to refund a cancelled order| refunds");
    expect(text).toContain("  refunds -.->|ChargeCustomer| payments");
    expect(text).toContain("  orders -->|ChargeCustomer| payments");
    expect(text).toContain("  class orders changed");
    expect(text).toContain("### Goals\n\n| Goal | What | Code goes in | Connections | Needs |");
    expect(text).toContain("| `refunds` | New component **Refunds**: Refund a cancelled order | `src/refunds/**` |");
    expect(text).toContain("| `orders#refund-on-cancel` | Change to **Orders**: Start a refund when an order is cancelled | `src/orders/**` | → Refunds: Orders asks Refunds to refund a cancelled order | `refunds` |");
    expect(text).not.toMatch(/slice/i);
    expect(text).toContain("Customers wait days for refunds.");
  });

  it("briefs a whole change for an agent with no other context", () => {
    design();
    const brief = changeBrief(loadBriefInput(root), "refunds");
    expect(brief).toMatch(/^# Change: Refunds for cancelled orders\n/);
    expect(brief).toContain("## Design\n\n### Problem\n\nCustomers wait days for refunds.");
    expect(brief).toContain("```mermaid\n%% GENERATED");
    expect(brief).toContain("how the work is sliced and in what order is up to your planner");
    expect(brief).toContain("## `refunds` — new component **Refunds**\n\nRefund a cancelled order");
    expect(brief).toContain("- Needed by: `orders#refund-on-cancel`");
    expect(brief).toContain("  - **Payments** `payments` via **ChargeCustomer** (new in this change): Refunds reverses the charge\n    - `charge(");
    expect(brief).toContain("## `orders#refund-on-cancel` — change to **Orders**");
    expect(brief).toContain("- Needs: `refunds`");
    expect(brief).not.toContain("build order");
    expect(brief).toContain("- Code lives in: `src/orders/**` (1 file today)");
    expect(brief).toContain("`codemap change done refunds` removes the change");
    // A goal's checklist covers the connections it makes, not the ones into it.
    const refunds = brief.slice(brief.indexOf("## `refunds`"), brief.indexOf("## `orders#refund-on-cancel`"));
    expect(refunds).toContain("Refunds uses Payments through ChargeCustomer");
    expect(refunds).not.toContain("Orders uses Refunds");
  });

  it("exports the same design as JSON", () => {
    design();
    const x = changeExport(loadBriefInput(root), "refunds");
    expect(x).toMatchObject({ id: "refunds", file: "docs/arch/changes/refunds.md" });
    expect(x.goals.map((s) => [s.ref, s.kind, s.component.planned, s.needs, s.neededBy])).toEqual([
      ["refunds", "component", true, [], ["orders#refund-on-cancel"]],
      ["orders#refund-on-cancel", "goal", false, ["refunds"], []],
    ]);
    expect(x.goals[1].dependsOn.find((l) => l.component === "refunds")).toMatchObject({ planned: true, note: "Orders asks Refunds to refund a cancelled order", covers: ["src/refunds/**"] });
    expect(x.goals[0].dependsOn[0].operations[0]).toMatch(/^charge\(/);
    expect(() => changeExport(loadBriefInput(root), "nope")).toThrow("no change nope. Changes: refunds");
  });

  it("points component briefs and the map at the change", () => {
    design();
    const input = loadBriefInput(root);
    expect(componentBrief(input, "orders")).toContain("(part of change `refunds`)");
    expect(componentBrief(input, "orders", "refund-on-cancel")).toContain("Part of change **Refunds for cancelled orders** `refunds`: `codemap brief --change refunds`");
    expect(systemBrief(input)).toContain("Changes being designed or built (each spans components): `refunds` (Refunds for cancelled orders; 2 goals).");
  });
});

describe("finishing a change", () => {
  it("refuses while goals are left, then deletes the file", () => {
    design();
    expect(() => finishChange(root, "refunds")).toThrow("still has 2 goals to build: refunds, orders#refund-on-cancel");
    editGoal(root, "orders", { remove: "refund-on-cancel" });
    updateComponent(root, "refunds", { status: null, change: null });
    expect(finishChange(root, "refunds")).toEqual(["docs/arch/changes/refunds.md"]);
    expect(existsSync(join(root, "docs/arch/changes/refunds.md"))).toBe(false);
    expect(load().findings.filter((f) => f.check === "map")).toEqual([]);
  });

  it("creates, renames and finishes changes through the CLI", () => {
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args, "--repo", root], { encoding: "utf8" });
    expect(run("change", "new", "refunds", "--title", "Refunds").status).toBe(0);
    writeFileSync(join(root, "body.md"), "## Interview\n\nQ: who? A: support.\n");
    expect(run("change", "new", "audit", "--title", "Audit log", "--body-file", join(root, "body.md")).stdout).toContain("wrote docs/arch/changes/audit.md");
    expect(readFileSync(join(root, "docs/arch/changes/audit.md"), "utf8")).toContain("# Audit log\n\n## Interview\n\nQ: who? A: support.\n");
    expect(run("change", "set", "refunds", "--title", "Refunds v2").status).toBe(0);
    expect(file()).toContain("title: Refunds v2\n---\n\n# Refunds v2");
    expect(JSON.parse(run("change", "list", "--format", "json").stdout)).toEqual([
      { id: "audit", title: "Audit log", file: "docs/arch/changes/audit.md", goals: [] },
      { id: "refunds", title: "Refunds v2", file: "docs/arch/changes/refunds.md", goals: [] },
    ]);
    expect(run("change", "done", "refunds").stdout).toContain("removed docs/arch/changes/refunds.md");
  });
});
