import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without types
import { mentionedPaths, namedComponents, sessionIndex } from "../scripts/context-hook.mjs";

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
  mkdirSync(join(root, "docs/arch/billing"));
  writeFileSync(
    join(root, "docs/arch/billing/billing.md"),
    '---\ncodemap: 1\nid: billing\nlabel: Billing\nstatus: planned\ngoal: Invoice paid orders\ncovers: ["src/billing/**"]\n---\n\n# Billing\n',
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
    expect(text).toContain("Planned, not built yet: `billing`.");
    expect(text).toContain("`codemap brief <component>`");
    expect(text).not.toContain("src/orders/**");
    expect(text.length).toBeLessThan(800);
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

  it("adds nothing when the prompt names no area", () => {
    expect(ask("update the README and bump versions", session("none"))).toMatchObject({ code: 0, stdout: "" });
    expect(ask("see https://example.com/src/orders/x", session("url"))).toMatchObject({ code: 0, stdout: "" });
  });

  it("does nothing outside a Codemap repo", () => {
    const r = spawnSync(process.execPath, [hook, "session"], { input: "{}", encoding: "utf8", env: { ...process.env, CODEMAP_BIN: cli, CLAUDE_PROJECT_DIR: tmpdir() } });
    expect(r.stdout).toBe("");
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
  it("indexes components compactly", () => {
    expect(sessionIndex(components)).toContain("`billing`, `billing/xero-adaptor`, `orders`, `ui`");
    expect(sessionIndex([{ id: "core", label: "Core - Cli" }])).toContain("`core` (Core - Cli)");
  });
});
