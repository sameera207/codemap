import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const hook = fileURLToPath(new URL("../scripts/soundings-hook.mjs", import.meta.url));
const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
const cli = fileURLToPath(new URL("../../core/dist/cli.js", import.meta.url));

function runHook(mode: string, input: object, env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [hook, mode], {
    input: JSON.stringify(input),
    encoding: "utf8",
    env: { ...process.env, PORTOLAN_BIN: cli, CLAUDE_PROJECT_DIR: fixture, ...env },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

describe("soundings hook", () => {
  it("blocks with feedback when an edited file crosses a boundary", () => {
    const r = runHook("post", { tool_name: "Edit", tool_input: { file_path: `${fixture}/src/orders/checkout.ts` } });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("no rhumb line orders → notifications");
    expect(r.stderr).toContain("rutter skill");
  });

  it("passes a clean file and surfaces warnings as context", () => {
    expect(runHook("post", { tool_input: { file_path: `${fixture}/src/notifications/email.ts` } })).toMatchObject({ code: 0, stdout: "" });
    const warn = runHook("post", { tool_input: { file_path: `${fixture}/src/uncharted.ts` } });
    expect(warn.code).toBe(0);
    expect(JSON.parse(warn.stdout).hookSpecificOutput.additionalContext).toContain("uncharted");
  });

  it("ignores files outside the repo and repos without .portolan", () => {
    expect(runHook("post", { tool_input: { file_path: "/tmp/elsewhere.ts" } }).code).toBe(0);
    expect(runHook("post", { tool_input: { file_path: "/tmp/x.ts" } }, { CLAUDE_PROJECT_DIR: "/tmp" })).toMatchObject({ code: 0, stdout: "" });
  });

  it("does not block a stop twice in a row", () => {
    expect(runHook("stop", { stop_hook_active: true })).toMatchObject({ code: 0, stdout: "" });
  });
});
