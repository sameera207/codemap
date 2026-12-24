import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { changeDoc, loadBriefInput } from "../src/brief.js";
import { markBuilt, NotBuiltError } from "../src/built.js";
import { connectComponents } from "../src/connect.js";
import { createChange, createComponent, editGoal } from "../src/edit.js";
import { loadMap } from "../src/map.js";
import { loadConfig } from "../src/config.js";
import {
  architectureSection,
  checkPlanArchitecture,
  checkTaskComponents,
  parseWorkflow,
  promptEvents,
  runSteps,
  stepMatches,
  workflowHook,
  type WorkflowEvent,
} from "../src/workflow.js";

const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
const adapter = fileURLToPath(new URL("../../../node_modules/codemap-adapter-node/adapter.mjs", import.meta.url));
let root: string;

function design() {
  createChange(root, { id: "refunds", title: "Refunds for cancelled orders" });
  createComponent(root, { id: "refunds", label: "Refunds", status: "planned", change: "refunds", goal: "Refund a cancelled order", covers: ["src/refunds/**"] });
  editGoal(root, "orders", { add: { id: "refund-on-cancel", text: "Start a refund when an order is cancelled", change: "refunds" } });
  connectComponents(root, { from: "orders", to: "refunds", goal: "refund-on-cancel", note: "Orders asks Refunds to refund a cancelled order" });
  connectComponents(root, { from: "refunds", to: "payments", via: "ChargeCustomer", note: "Refunds reverses the charge" });
}

function config(extra: string) {
  appendFileSync(join(root, ".codemap/config.yaml"), extra);
}

const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "codemap-workflow-"));
  cpSync(fixture, root, { recursive: true });
  // The copy lives elsewhere: point the adapter at the workspace build.
  const cfg = join(root, ".codemap/config.yaml");
  writeFileSync(cfg, readFileSync(cfg, "utf8").replace("node ../../node_modules/codemap-adapter-node/adapter.mjs", `node ${adapter}`));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("workflow config", () => {
  it("parses named steps, with presets first and your own steps replacing or dropping theirs", () => {
    const wf = parseWorkflow({
      presets: ["speckit"],
      workflow: {
        "epic-planning": { when: { skill: "core:epic-planner" }, tell: { brief: "system", text: "Add an Architecture section." } },
        "open-pr": { when: { command: "gh pr create" }, check: ["changed"], on_fail: "block" },
        tasks: "off",
        implement: { when: { skill: "speckit.implement" }, tell: "Mine." },
      },
    });
    expect(wf.problems).toEqual([]);
    expect(wf.steps.map((s) => [s.name, s.preset ?? "-"])).toEqual([
      ["plan", "speckit"],
      ["plan-written", "speckit"],
      ["tasks-written", "speckit"],
      ["implement", "-"],
      ["epic-planning", "-"],
      ["open-pr", "-"],
    ]);
    expect(wf.steps.find((s) => s.name === "open-pr")).toMatchObject({ when: { kind: "command", patterns: ["gh pr create"] }, check: ["changed"], onFail: "block" });
    expect(wf.steps.find((s) => s.name === "implement")?.tell).toEqual({ text: "Mine.", brief: [] });
  });

  it("reports mistakes and skips steps that can't run", () => {
    const wf = parseWorkflow({
      presets: ["nope"],
      workflow: {
        a: { when: { skill: "x", file: "y" }, tell: "t" },
        b: { when: { skill: "x" }, check: ["changed"] },
        c: { when: { command: "make" }, check: ["plan-architecture"] },
        d: { when: { prompt: "(" }, tell: "t" },
        e: { when: { file: "plans/**" }, tell: { brief: "everything" }, on_fail: "explode", extra: 1 },
      },
    });
    expect(wf.steps).toEqual([]);
    expect(wf.problems.join("\n")).toMatch(/unknown preset nope/);
    expect(wf.problems.join("\n")).toMatch(/step a: `when` needs exactly one of/);
    expect(wf.problems.join("\n")).toMatch(/step b: checks run at file, command or stop steps/);
    expect(wf.problems.join("\n")).toMatch(/step c: check plan-architecture reads the file the step wrote/);
    expect(wf.problems.join("\n")).toMatch(/step d: .* isn't a valid regex/);
    expect(wf.problems.join("\n")).toMatch(/step e: unknown key `extra`/);
    expect(wf.problems.join("\n")).toMatch(/step e: `tell.brief` is system, named, change/);
    expect(wf.problems.join("\n")).toMatch(/step e: `on_fail` is block or warn/);
  });
});

describe("matching events", () => {
  const step = (when: unknown) => parseWorkflow({ workflow: { s: { when, tell: "t" } } }).steps[0];
  const matches = (when: unknown, event: WorkflowEvent) => stepMatches(root, step(when), event);

  it("matches skills with or without the plugin prefix, and globs", () => {
    expect(matches({ skill: "core:epic-planner" }, { kind: "skill", name: "core:epic-planner" })).toBe(true);
    expect(matches({ skill: "core:epic-planner" }, { kind: "skill", name: "epic-planner" })).toBe(true);
    expect(matches({ skill: "epic-planner" }, { kind: "skill", name: "core:epic-planner" })).toBe(true);
    expect(matches({ skill: "core:epic-planner" }, { kind: "skill", name: "other:epic-planner" })).toBe(false);
    expect(matches({ skill: ["speckit.plan", "speckit-plan"] }, { kind: "skill", name: "/speckit-plan" })).toBe(true);
    expect(matches({ skill: "speckit.*" }, { kind: "skill", name: "speckit.tasks" })).toBe(true);
  });

  it("matches commands as whole words wherever a command starts", () => {
    expect(matches({ command: "gh pr create" }, { kind: "command", command: "cd app && gh pr create --fill" })).toBe(true);
    expect(matches({ command: "gh pr create" }, { kind: "command", command: "GH_TOKEN=x gh  pr create" })).toBe(true);
    expect(matches({ command: "gh pr create" }, { kind: "command", command: "gh pr list" })).toBe(false);
    expect(matches({ command: "gh pr create" }, { kind: "command", command: "echo 'gh pr created'" })).toBe(false);
  });

  it("matches files by repo path, or by absolute path for plans kept outside the repo", () => {
    expect(matches({ file: "specs/*/plan.md" }, { kind: "file", path: join(root, "specs/refunds/plan.md") })).toBe(true);
    expect(matches({ file: "specs/*/plan.md" }, { kind: "file", path: join(root, "specs/refunds/spec.md") })).toBe(false);
    expect(matches({ file: `${root}/../plans/*.md` }, { kind: "file", path: join(root, "../plans/a.md") })).toBe(false);
    expect(matches({ file: "/tmp/plans/*.md" }, { kind: "file", path: "/tmp/plans/a.md" })).toBe(true);
  });

  it("reads a prompt starting with /<skill> as that skill too", () => {
    expect(promptEvents("/core:story-implementer ES-12")).toEqual([
      { kind: "skill", name: "core:story-implementer", text: "ES-12" },
      { kind: "prompt", text: "/core:story-implementer ES-12" },
    ]);
    expect(promptEvents("fix the bug")).toEqual([{ kind: "prompt", text: "fix the bug" }]);
  });
});

describe("telling", () => {
  it("tells a step's text with the briefs it asks for: the system, or the components named", async () => {
    const wf = parseWorkflow({
      workflow: {
        plan: { when: { skill: "planner" }, tell: { brief: "system", text: "Sort each component." } },
        build: { when: { skill: "implementer" }, tell: { brief: "named" } },
      },
    });
    const [plan] = await runSteps(root, wf, [{ kind: "skill", name: "planner" }]);
    expect(plan.tell).toMatch(/^Codemap, workflow step `plan`: Sort each component\./);
    expect(plan.tell).toContain("# Architecture map");
    const [build] = await runSteps(root, wf, [{ kind: "skill", name: "implementer", text: "make Payments retry" }]);
    expect(build.tell).toContain("# Payments");
    const [none] = await runSteps(root, wf, [{ kind: "skill", name: "implementer", text: "ES-12" }]);
    expect(none.tell).toContain("No component is named yet");
  });

  it("tells once per step and subject when given a memory", async () => {
    const wf = parseWorkflow({ workflow: { plan: { when: { skill: "planner" }, tell: "Hi." } } });
    const told = new Set<string>();
    expect((await runSteps(root, wf, [{ kind: "skill", name: "planner" }], { told }))[0].tell).toBeDefined();
    expect((await runSteps(root, wf, [{ kind: "skill", name: "planner" }], { told }))[0].tell).toBeUndefined();
  });
});

describe("the plan's Architecture section", () => {
  it("exports a change as a section with a pointer, a diagram and an impact table", () => {
    design();
    const doc = changeDoc(loadBriefInput(root), "refunds", { commit: "abc1234", link: "https://example.test/refunds.md" });
    expect(doc).toMatch(/^## Architecture\n\n<!-- codemap:architecture change=refunds digest=[0-9a-f]{12} commit=abc1234 -->/);
    expect(doc).toContain("Live design: [docs/arch/changes/refunds.md](https://example.test/refunds.md)");
    expect(doc).toContain("```mermaid\nflowchart");
    expect(doc).not.toContain("GENERATED");
    expect(doc).toContain("| **Refunds** `refunds` | New | Refund a cancelled order | `src/refunds/**` |");
    expect(doc).toContain("| **Orders** `orders` | Reshaped | Start a refund when an order is cancelled (`orders#refund-on-cancel`) |");
    expect(doc).toContain("| **Payments** `payments` | Used, unchanged | through ChargeCustomer: Refunds reverses the charge |");
  });

  it("finds the section at any heading level, outside code blocks", () => {
    const text = "# Plan\n\n```\n## Architecture\n```\n\n### Architecture\n\nOrders.\n\n#### Detail\n\n### Delivery\n";
    expect(architectureSection(text)).toBe("### Architecture\n\nOrders.\n\n#### Detail\n");
  });

  it("passes a fresh export, fails once the change moves on, and accepts a closed change as a record", () => {
    design();
    mkdirSync(join(root, "plans"));
    const plan = join(root, "plans/es-1.md");
    writeFileSync(plan, `# ES-1\n\n${changeDoc(loadBriefInput(root), "refunds")}\n## Delivery\n`);
    expect(checkPlanArchitecture(root, plan)).toEqual({ check: "plan-architecture", ok: true, problems: [] });
    editGoal(root, "orders", { update: { id: "refund-on-cancel", text: "Start a refund when an order is cancelled or returned" } });
    const stale = checkPlanArchitecture(root, plan);
    expect(stale.ok).toBe(false);
    expect(stale.problems[0]).toContain("out of date");
    rmSync(join(root, "docs/arch/changes/refunds.md"));
    expect(checkPlanArchitecture(root, plan)).toMatchObject({ ok: true, problems: [expect.stringContaining("no longer in the map")] });
  });

  it("asks a hand-written section to name a real component, and a plan to have one", () => {
    mkdirSync(join(root, "plans"));
    writeFileSync(join(root, "plans/a.md"), "# A\n\n## Architecture\n\nStays inside Orders.\n");
    writeFileSync(join(root, "plans/b.md"), "# B\n\n## Architecture\n\nNothing much.\n");
    writeFileSync(join(root, "plans/c.md"), "# C\n\nNo section.\n");
    expect(checkPlanArchitecture(root, "plans/a.md").ok).toBe(true);
    expect(checkPlanArchitecture(root, "plans/b.md").problems[0]).toContain("names no component");
    expect(checkPlanArchitecture(root, "plans/c.md").problems[0]).toContain("has no Architecture section");
  });
});

describe("task components", () => {
  it("wants each task to name its component (tag, name or path) and Components: lines to be real", () => {
    design();
    writeFileSync(
      join(root, "tasks.md"),
      [
        "Components: orders, `refunds`, billing",
        "- [ ] T001 [none] Set up the project",
        "- [ ] T002 [P] [refunds] Add the refund service",
        "- [x] T003 Wire cancel in src/orders/checkout.ts",
        "- [ ] T004 Make Payments retry",
        "- [ ] T005 [orders#refund-on-cancel] Call refunds",
        "- [ ] T006 [orders#nope] Something",
        "- [ ] T007 [P] Update docs",
      ].join("\n"),
    );
    const r = checkTaskComponents(root, "tasks.md");
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual([
      expect.stringContaining("Components: billing isn't a component"),
      expect.stringContaining('task "T006 [orders#nope] Something" names [orders#nope]'),
      expect.stringContaining('task names no component: "T007 [P] Update docs"'),
    ]);
  });

  it("fails a file that names no component at all", () => {
    writeFileSync(join(root, "story.md"), "# Story\n\nDo things.\n");
    expect(checkTaskComponents(root, "story.md").problems[0]).toContain("names no component");
  });
});

describe("mark built", () => {
  beforeEach(() => {
    design();
    git("init", "-q");
    git("add", "-A");
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");
  });

  it("refuses a planned component with no files, or with check errors in the work's files", async () => {
    await expect(markBuilt(root, "refunds")).rejects.toThrow(/owns no files yet/);
    mkdirSync(join(root, "src/refunds"));
    writeFileSync(join(root, "src/refunds/refund.ts"), 'import { send } from "../notifications/email";\nexport const refund = () => send;\n');
    const err = await markBuilt(root, "refunds").catch((e: NotBuiltError) => e);
    expect(err).toBeInstanceOf(NotBuiltError);
    expect((err as NotBuiltError).findings[0].message).toContain("no line refunds → notifications");
  });

  it("marks a component built, then its goal, and closes the change after the last one", async () => {
    mkdirSync(join(root, "src/refunds"));
    writeFileSync(join(root, "src/refunds/refund.ts"), "export const refund = (id: string) => id;\n");
    const one = await markBuilt(root, "refunds");
    expect(one).toMatchObject({ ref: "refunds", kind: "component", change: "refunds", changeDone: false });
    const refunds = loadMap(root, loadConfig(root).mapRoot).map.components.find((b) => b.id === "refunds")!;
    expect(refunds.status).toBeUndefined();
    expect(refunds.change).toBeUndefined();
    expect(refunds.goal).toBe("Refund a cancelled order");
    await expect(markBuilt(root, "refunds")).rejects.toThrow(/already built/);
    await expect(markBuilt(root, "orders#nope")).rejects.toThrow(/no goal nope. Open goals: refund-on-cancel/);
    // The fixture's orders code already crosses boundaries: those errors were there before this work.
    await expect(markBuilt(root, "orders#refund-on-cancel")).rejects.toThrow(/pass --force/);
    const two = await markBuilt(root, "orders#refund-on-cancel", { force: true });
    expect(two).toMatchObject({ kind: "goal", changeDone: true, removed: ["docs/arch/changes/refunds.md"] });
    const { map } = loadMap(root, loadConfig(root).mapRoot);
    expect(map.changes).toEqual([]);
    expect(map.lines.find((l) => l.from === "orders" && l.to === "refunds")?.goal).toBeUndefined();
  });
});

describe("hook output", () => {
  beforeEach(() => {
    git("init", "-q");
    git("add", "-A");
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");
    config(
      [
        "workflow:",
        "  planning:",
        "    when: { skill: core:epic-planner }",
        "    tell: Draw it first.",
        "  open-pr:",
        "    when: { command: gh pr create }",
        "    check: [changed]",
        "    on_fail: block",
        "  plan-saved:",
        "    when: { file: 'plans/**' }",
        "    check: [plan-architecture]",
        "  wrap-up:",
        "    when: stop",
        "    tell: Say which components changed.",
        "",
      ].join("\n"),
    );
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qam", "workflow");
  });

  it("tells at a slash command, once per session", async () => {
    const input = { session_id: `t-${Date.now()}`, prompt: "/core:epic-planner ES-1" };
    expect(await workflowHook(root, "prompt", input)).toEqual({
      hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "Codemap, workflow step `planning`: Draw it first." },
    });
    expect(await workflowHook(root, "prompt", input)).toBeUndefined();
  });

  it("denies a gated command while the changes fail checks, and lets it through once they pass", async () => {
    const pr = { tool_name: "Bash", tool_input: { command: "gh pr create --fill" } };
    expect(await workflowHook(root, "pre", pr)).toBeUndefined();
    appendFileSync(join(root, "src/notifications/email.ts"), '\nimport { checkout } from "../orders/checkout";\n');
    const denied = (await workflowHook(root, "pre", pr)) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
    expect(denied.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(denied.hookSpecificOutput.permissionDecisionReason).toContain("no line notifications → orders");
    expect(await workflowHook(root, "pre", { tool_name: "Bash", tool_input: { command: "gh pr list" } })).toBeUndefined();
  });

  it("warns about a written plan as context, and holds a stop once to tell", async () => {
    mkdirSync(join(root, "plans"));
    writeFileSync(join(root, "plans/x.md"), "# X\n");
    const post = (await workflowHook(root, "post", { tool_name: "Write", tool_input: { file_path: join(root, "plans/x.md") } })) as {
      decision?: string;
      hookSpecificOutput: { additionalContext: string };
    };
    expect(post.decision).toBeUndefined();
    expect(post.hookSpecificOutput.additionalContext).toContain("check plan-architecture failed");
    const session = { session_id: `s-${Date.now()}` };
    expect(await workflowHook(root, "stop", session)).toEqual({ decision: "block", reason: "Codemap, workflow step `wrap-up`: Say which components changed." });
    expect(await workflowHook(root, "stop", session)).toBeUndefined();
    expect(await workflowHook(root, "stop", { ...session, stop_hook_active: true })).toBeUndefined();
  });
});
