import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without types
import { briefsInCommand, isPlanning, mentionedPaths, namedChanges, namedComponents, sessionIndex } from "../scripts/context-hook.mjs";

const hook = fileURLToPath(new URL("../scripts/context-hook.mjs", import.meta.url));
const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
const cli = fileURLToPath(new URL("../../core/dist/cli.js", import.meta.url));
let root: string;
// Fresh session IDs each run: the hook keeps per-session state in the temp dir.
const session = (n: string) => `test-${process.pid}-${Date.now()}-${n}`;
const used: string[] = [];

function runHook(mode: string, input: object) {
  const r = spawnSync(process.execPath, [hook, mode], {
    input: JSON.stringify(input),
    encoding: "utf8",
    env: { ...process.env, CODEMAP_BIN: cli, CLAUDE_PROJECT_DIR: root },
  });
  return { code: r.status, stdout: r.stdout, context: r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : undefined };
}

function ask(prompt: string, sessionId: string) {
  used.push(sessionId);
  return runHook("prompt", { session_id: sessionId, prompt });
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "codemap-context-"));
  cpSync(fixture, root, { recursive: true });
  mkdirSync(join(root, "docs/arch/changes"));
  writeFileSync(join(root, "docs/arch/changes/invoicing.md"), "---\ncodemap: 1\nid: invoicing\ntitle: Invoice paid orders\n---\n\n# Invoice paid orders\n\n## Problem\n\nNo invoices.\n");
  mkdirSync(join(root, "docs/arch/billing"));
  writeFileSync(
    join(root, "docs/arch/billing/billing.md"),
    '---\ncodemap: 1\nid: billing\nlabel: Billing\nstatus: planned\ngoal: Invoice paid orders\nchange: invoicing\ncovers: ["src/billing/**"]\n---\n\n# Billing\n',
  );
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  for (const id of used) rmSync(join(tmpdir(), `codemap-context-${id}.json`), { force: true });
});

describe("context hook", () => {
  it("starts a session with just an index of the components, not the whole map", () => {
    const s = session("index");
    used.push(s);
    const r = runHook("session", { session_id: s });
    expect(r.context.hookEventName).toBe("SessionStart");
    const text: string = r.context.additionalContext;
    expect(text).toContain("`orders`, `payments`");
    expect(text).toContain("Planned, not built yet (agreed, no code yet): `billing`: Invoice paid orders.");
    expect(text).toContain("`/codemap:build <component>`");
    expect(text).toContain("`codemap brief <component>`");
    expect(text).not.toContain("src/orders/**");
    expect(text.length).toBeLessThan(1000);
  });

  it("loads the area a prompt names, by component name, for any component", () => {
    const r = ask("fix the orders checkout bug", session("named"));
    expect(r.context.hookEventName).toBe("UserPromptSubmit");
    expect(r.context.additionalContext).toContain("this work touches `orders`");
    expect(r.context.additionalContext).toContain("# Orders\n");
    expect(r.context.additionalContext).toContain("via **ChargeCustomer**");
  });

  it("loads the area a prompt points at by file or folder path", () => {
    expect(ask("look at src/payments/charge.ts please", session("file")).context.additionalContext).toContain("this work touches `payments`");
    expect(ask("tidy up `src/notifications/`", session("dir")).context.additionalContext).toContain("this work touches `notifications`");
    // Planned components work too: their covers say where the code will go.
    expect(ask("start on src/billing", session("planned")).context.additionalContext).toContain("# Billing (planned, not built yet)");
  });

  it("loads each area once per session, again after the session restarts", () => {
    const s = session("once");
    expect(ask("plan the billing epic", s).context.additionalContext).toContain("`billing`");
    expect(ask("more on billing", s)).toMatchObject({ code: 0, stdout: "" });
    expect(ask("billing and orders", s).context.additionalContext).toContain("this work touches `orders`");
    runHook("session", { session_id: s });
    expect(ask("billing again", s).context.additionalContext).toContain("`billing`");
  });

  it("lists changes at session start, and loads a change's whole design when a prompt names it", () => {
    const s = session("change-index");
    used.push(s);
    expect(runHook("session", { session_id: s }).context.additionalContext).toContain(
      "Changes being designed or built, each spanning components: `invoicing` (Invoice paid orders).",
    );
    const r = ask("let's build invoicing", session("change-named"));
    expect(r.context.additionalContext).toContain("this work touches change `invoicing`");
    expect(r.context.additionalContext).toContain("# Change: Invoice paid orders");
    expect(r.context.additionalContext).toContain("## `billing` — new component **Billing**");
    const once = session("change-once");
    expect(ask("the invoicing design", once).context.additionalContext).toContain("# Change: Invoice paid orders");
    expect(ask("more on invoicing", once)).toMatchObject({ code: 0, stdout: "" });
  });

  it("reminds Claude once per session to check the architecture impact when a prompt is planning", () => {
    const s = session("planning");
    const first = ask("let's plan the epic for partial shipments", s).context.additionalContext;
    expect(first).toContain("this looks like planning");
    expect(first).toContain("facts and questions only");
    expect(ask("now write the spec for it", s)).toMatchObject({ code: 0, stdout: "" });
    // With a named area, the reminder comes ahead of its brief.
    const both = ask("plan the orders refund epic", session("planning-area")).context.additionalContext;
    expect(both.indexOf("this looks like planning")).toBeLessThan(both.indexOf("this work touches `orders`"));
  });

  it("tells planning prompts from doing the work", () => {
    for (const p of ["plan the refunds epic", "write a proposal for exports", "help me break this down into tickets", "draft the spec", "let's design how refunds work"]) expect(isPlanning(p), p).toBe(true);
    for (const p of ["fix the failing test", "rename the variable", "the design token for red is wrong", "bump versions"]) expect(isPlanning(p), p).toBe(false);
  });

  it("adds nothing when the prompt names no area", () => {
    expect(ask("update the README and bump versions", session("none"))).toMatchObject({ code: 0, stdout: "" });
    expect(ask("see https://example.com/src/orders/x", session("url"))).toMatchObject({ code: 0, stdout: "" });
  });

  it("does nothing outside a Codemap repo", () => {
    const r = spawnSync(process.execPath, [hook, "session"], { input: "{}", encoding: "utf8", env: { ...process.env, CODEMAP_BIN: cli, CLAUDE_PROJECT_DIR: tmpdir() } });
    expect(r.stdout).toBe("");
  });
});

describe("brief before the first edit", () => {
  const pre = (sessionId: string, input: object) => {
    used.push(sessionId);
    return runHook("pre", { session_id: sessionId, ...input });
  };
  const edit = (s: string, file: string) => pre(s, { tool_name: "Edit", tool_input: { file_path: join(root, file) } });
  const decision = (r: { stdout: string }) => (r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : undefined);

  it("denies the first edit in a component once, with its brief, then lets edits through", () => {
    const s = session("pre-once");
    const first = decision(edit(s, "src/orders/checkout.ts"));
    expect(first.hookEventName).toBe("PreToolUse");
    expect(first.permissionDecision).toBe("deny");
    expect(first.permissionDecisionReason).toContain("before the first change in `orders`");
    expect(first.permissionDecisionReason).toContain("# Orders\n");
    expect(edit(s, "src/orders/checkout.ts")).toMatchObject({ code: 0, stdout: "" });
    expect(edit(s, "src/orders/other.ts")).toMatchObject({ code: 0, stdout: "" });
    expect(decision(edit(s, "src/payments/charge.ts")).permissionDecisionReason).toContain("`payments`");
  });

  it("hands over a planned component's brief before its first file is written", () => {
    const s = session("pre-planned");
    const r = decision(pre(s, { tool_name: "Write", tool_input: { file_path: join(root, "src/billing/invoice.ts") } }));
    expect(r.permissionDecision).toBe("deny");
    expect(r.permissionDecisionReason).toContain("# Billing (planned, not built yet)");
    expect(r.permissionDecisionReason).toContain("Invoice paid orders");
  });

  it("skips the brief already loaded by the prompt hook or a `codemap brief` command", () => {
    const s = session("pre-seen");
    ask("fix the orders checkout bug", s);
    expect(edit(s, "src/orders/checkout.ts")).toMatchObject({ code: 0, stdout: "" });
    pre(s, { tool_name: "Bash", tool_input: { command: "~/.codemap/bin/codemap brief payments | head" } });
    expect(edit(s, "src/payments/charge.ts")).toMatchObject({ code: 0, stdout: "" });
  });

  it("denies a write no component covers once, with where code belongs", () => {
    const s = session("pre-unmapped");
    const r = decision(pre(s, { tool_name: "Write", tool_input: { file_path: join(root, "src/reports/weekly.ts") } }));
    expect(r.permissionDecision).toBe("deny");
    expect(r.permissionDecisionReason).toContain("isn't in any component");
    expect(r.permissionDecisionReason).toContain("`billing` (planned)");
    expect(pre(s, { tool_name: "Write", tool_input: { file_path: join(root, "src/reports/weekly.ts") } })).toMatchObject({ code: 0, stdout: "" });
  });

  it("leaves files outside the map, other tools and sessionless calls alone", () => {
    const s = session("pre-other");
    expect(edit(s, "README.md")).toMatchObject({ code: 0, stdout: "" });
    expect(pre(s, { tool_name: "Edit", tool_input: { file_path: "/tmp/elsewhere.ts" } })).toMatchObject({ code: 0, stdout: "" });
    expect(runHook("pre", { tool_name: "Edit", tool_input: { file_path: join(root, "src/orders/checkout.ts") } })).toMatchObject({ code: 0, stdout: "" });
  });
});

describe("matching", () => {
  const components = [
    { id: "billing", label: "Billing", status: "planned" },
    { id: "billing/xero-adaptor", label: "Xero Adaptor", status: "planned" },
    { id: "orders", label: "Orders" },
    { id: "ui", label: "UI" },
  ];
  const ids = (p: string) => namedComponents(p, components).map((b: { id: string }) => b.id);
  it("matches IDs, last segments and labels as whole words", () => {
    expect(ids("build the Xero Adaptor")).toEqual(["billing/xero-adaptor"]);
    expect(ids("work on xero-adaptor and orders")).toEqual(["billing/xero-adaptor", "orders"]);
    expect(ids("rebilling is unrelated")).toEqual([]);
    expect(ids("update the ui")).toEqual([]);
  });
  it("needs the parent too for a nested component with a one-word name", () => {
    const nested = [
      { id: "editor", label: "Editor" },
      { id: "editor/main", label: "main" },
      { id: "billing", label: "Billing" },
      { id: "billing/billing-core", label: "Billing Core" },
    ];
    const hit = (p: string) => namedComponents(p, nested).map((b: { id: string }) => b.id);
    expect(hit("switch to main and pull")).toEqual([]);
    expect(hit("the editor's main process")).toEqual(["editor", "editor/main"]);
    expect(hit("look at editor/main")).toEqual(["editor/main"]);
    expect(hit("the billing core logic")).toEqual(["billing", "billing/billing-core"]);
  });
  it("finds repo paths but not URLs", () => {
    expect(mentionedPaths("see src/orders/checkout.ts, and ./apps/editor/ too")).toEqual(["src/orders/checkout.ts", "apps/editor/"]);
    expect(mentionedPaths("https://github.com/a/b and plain words")).toEqual([]);
  });
  it("matches changes by ID", () => {
    const changes = [{ id: "refunds", title: "R" }, { id: "audit-log", title: "A" }, { id: "other", title: "O" }];
    expect(namedChanges("look at audit-log and refunds", changes).map((c: { id: string }) => c.id)).toEqual(["refunds", "audit-log"]);
    expect(sessionIndex([{ id: "ui", label: "UI" }], changes)).toContain("`audit-log` (A)");
  });
  it("finds the briefs a shell command loads", () => {
    expect(briefsInCommand("codemap brief orders && ~/.codemap/bin/codemap brief billing/xero-adaptor")).toEqual(["orders", "billing/xero-adaptor"]);
    expect(briefsInCommand("codemap brief --file src/x.ts; codemap brief --list")).toEqual([]);
  });
  it("lists components under their containers once the system is carved", () => {
    const text = sessionIndex([
      { id: "commerce", label: "Commerce", container: "commerce", containerLabel: "Commerce", isContainer: true },
      { id: "commerce/orders", label: "Orders", container: "commerce", containerLabel: "Commerce" },
      { id: "legacy", label: "Legacy", container: "ungrouped:.", containerLabel: "Ungrouped" },
      { id: "stripe", label: "Stripe", container: "stripe", containerLabel: "Stripe" },
    ]);
    expect(text).toContain("divided into containers (big areas of the system), each holding components: Commerce `commerce`: `commerce/orders`; Ungrouped `ungrouped:.`: `legacy`; beside them: `stripe`.");
    expect(text).toContain("`codemap brief <container>`");
    // Not carved: the flat list, as before.
    expect(sessionIndex([{ id: "orders", label: "Orders", container: "codebase:.", containerLabel: "Shop" }])).toContain("divided into components: `orders`.");
  });
  it("indexes planned components with their goals", () => {
    const text = sessionIndex([{ id: "billing", label: "Billing", status: "planned", goal: "Invoice\npaid orders" }, { id: "orders", label: "Orders" }]);
    expect(text).toContain("`billing`: Invoice paid orders.");
    expect(sessionIndex([{ id: "a", label: "A", status: "planned", goal: "x".repeat(500) }]).length).toBeLessThan(800);
  });
  it("indexes open goals and matches a prompt naming one to its component", () => {
    const withGoals = [
      { id: "orders", label: "Orders", goals: [{ id: "refund-flow", text: "Refund cancelled orders\nthrough Payments" }] },
      { id: "ui", label: "UI" },
    ];
    const text = sessionIndex(withGoals);
    expect(text).toContain("Open goals (agreed changes to existing components, not built yet): `orders#refund-flow`: Refund cancelled orders through Payments.");
    expect(text).toContain("`/codemap:build <component>#<goal>`");
    expect(sessionIndex([{ id: "ui", label: "UI" }])).not.toContain("Open goals");
    expect(namedComponents("let's do the refund-flow next", withGoals).map((b: { id: string }) => b.id)).toEqual(["orders"]);
  });
  it("indexes components compactly", () => {
    expect(sessionIndex(components)).toContain("`billing`, `billing/xero-adaptor`, `orders`, `ui`");
    expect(sessionIndex([{ id: "core", label: "Core - Cli" }])).toContain("`core` (Core - Cli)");
  });
});
