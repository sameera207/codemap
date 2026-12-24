import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const hook = fileURLToPath(new URL("../scripts/workflow-hook.mjs", import.meta.url));
const context = fileURLToPath(new URL("../scripts/context-hook.mjs", import.meta.url));
const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
const cli = fileURLToPath(new URL("../../core/dist/cli.js", import.meta.url));
const adapter = fileURLToPath(new URL("../../../node_modules/codemap-adapter-node/adapter.mjs", import.meta.url));
let root: string;
const session = (n: string) => `wf-${process.pid}-${Date.now()}-${n}`;

function run(script: string, mode: string, input: object, env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [script, mode], {
    input: JSON.stringify(input),
    encoding: "utf8",
    env: { ...process.env, CODEMAP_BIN: cli, CLAUDE_PROJECT_DIR: root, ...env },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, json: r.stdout ? JSON.parse(r.stdout) : undefined };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "codemap-wf-hook-"));
  cpSync(fixture, root, { recursive: true });
  const cfg = join(root, ".codemap/config.yaml");
  writeFileSync(cfg, readFileSync(cfg, "utf8").replace("node ../../node_modules/codemap-adapter-node/adapter.mjs", `node ${adapter}`));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const steps = () =>
  appendFileSync(join(root, ".codemap/config.yaml"), "workflow:\n  planning:\n    when: { skill: core:epic-planner }\n    tell: { brief: named, text: Draw new components first. }\n");

describe("workflow hook", () => {
  it("stays quiet in a repo without workflow steps", () => {
    expect(run(hook, "prompt", { prompt: "/core:epic-planner orders" })).toMatchObject({ code: 0, stdout: "" });
  });

  it("passes the CLI's output through: a skill started from the prompt, or by Claude", () => {
    steps();
    const fromPrompt = run(hook, "prompt", { session_id: session("p"), prompt: "/core:epic-planner refunds for orders" }).json.hookSpecificOutput;
    expect(fromPrompt.hookEventName).toBe("UserPromptSubmit");
    expect(fromPrompt.additionalContext).toContain("Codemap, workflow step `planning`: Draw new components first.");
    expect(fromPrompt.additionalContext).toContain("# Orders");
    const byClaude = run(hook, "post", { session_id: session("s"), tool_name: "Skill", tool_input: { skill: "core:epic-planner", args: "payments" } }).json;
    expect(byClaude.hookSpecificOutput.additionalContext).toContain("# Payments");
  });

  it("never breaks the session when the CLI can't run the workflow", () => {
    steps();
    const r = run(hook, "prompt", { prompt: "/core:epic-planner" }, { CODEMAP_BIN: "/usr/bin/false" });
    expect(r).toMatchObject({ code: 0, stdout: "" });
    expect(r.stderr).toContain("Codemap workflow steps could not run");
  });

  it("leaves planning to the workflow: no keyword reminder in a repo with steps", () => {
    const before = run(context, "prompt", { session_id: session("k1"), prompt: "let's plan the epic for partial shipments" });
    expect(before.json.hookSpecificOutput.additionalContext).toContain("this looks like planning");
    steps();
    expect(run(context, "prompt", { session_id: session("k2"), prompt: "let's plan the epic for partial shipments" })).toMatchObject({ code: 0, stdout: "" });
  });
});
