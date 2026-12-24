import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const hook = fileURLToPath(new URL("../scripts/check-hook.mjs", import.meta.url));
const fixture = fileURLToPath(new URL("../../../fixtures/node-sample", import.meta.url));
const cli = fileURLToPath(new URL("../../core/dist/cli.js", import.meta.url));

function runHook(mode: string, input: object, env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [hook, mode], {
    input: JSON.stringify(input),
    encoding: "utf8",
    env: { ...process.env, CODEMAP_BIN: cli, CLAUDE_PROJECT_DIR: fixture, ...env },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

describe("check hook", () => {
  it("reports a boundary crossing in an edited file as context, without blocking", () => {
    const r = runHook("post", { tool_name: "Edit", tool_input: { file_path: `${fixture}/src/orders/checkout.ts` } });
    expect(r.code).toBe(0);
    const context = JSON.parse(r.stdout).hookSpecificOutput;
    expect(context.hookEventName).toBe("PostToolUse");
    expect(context.additionalContext).toContain("no line orders → notifications");
    expect(context.additionalContext).toContain("architecture skill");
    expect(context.additionalContext).toContain("run again before you stop");
  });

  it("passes a clean file, and leaves unmapped files to the PreToolUse hook", () => {
    expect(runHook("post", { tool_input: { file_path: `${fixture}/src/notifications/email.ts` } })).toMatchObject({ code: 0, stdout: "" });
    expect(runHook("post", { tool_input: { file_path: `${fixture}/src/unmapped.ts` } })).toMatchObject({ code: 0, stdout: "" });
  });

  it("ignores files outside the repo and repos without .codemap", () => {
    expect(runHook("post", { tool_input: { file_path: "/tmp/elsewhere.ts" } }).code).toBe(0);
    expect(runHook("post", { tool_input: { file_path: "/tmp/x.ts" } }, { CLAUDE_PROJECT_DIR: "/tmp" })).toMatchObject({ code: 0, stdout: "" });
  });

  it("does not block a stop twice in a row", () => {
    expect(runHook("stop", { stop_hook_active: true })).toMatchObject({ code: 0, stdout: "" });
  });
});

describe("stop hook: verify where changes landed", () => {
  let repo: string;
  const adapter = fileURLToPath(new URL("../../../node_modules/codemap-adapter-node/adapter.mjs", import.meta.url));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
  const stop = () => {
    const r = spawnSync(process.execPath, [hook, "stop"], {
      input: "{}",
      encoding: "utf8",
      env: { ...process.env, CODEMAP_BIN: cli, CLAUDE_PROJECT_DIR: repo },
    });
    return r.stdout ? JSON.parse(r.stdout) : undefined;
  };

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "codemap-stop-"));
    cpSync(fixture, repo, { recursive: true });
    const config = join(repo, ".codemap/config.yaml");
    writeFileSync(config, readFileSync(config, "utf8").replace("node ../../node_modules/codemap-adapter-node/adapter.mjs", `node ${adapter}`));
    git("init", "-q");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base");
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it("lets a stop through when changes stay inside their components", () => {
    appendFileSync(join(repo, "src/notifications/email.ts"), "\nexport const x = 1;\n");
    expect(stop()).toBeUndefined();
  });

  it("hands back new files no component covers, with where each component's code lives", () => {
    mkdirSync(join(repo, "src/reports"));
    writeFileSync(join(repo, "src/reports/weekly.ts"), "export const weekly = 1;\n");
    const out = stop();
    expect(out.decision).toBe("block");
    expect(out.reason).toContain("These files aren't in any component of the architecture map:\n- src/reports/weekly.ts");
    expect(out.reason).toContain("Move each into the component it belongs to");
    expect(out.reason).toContain("- **Orders** `orders`: `src/orders/**`");
    expect(out.reason).not.toContain("checks failed");
  });

  it("reports a crossing between two virtual containers first, then the component detail", () => {
    // Carve Commerce around orders; notifications stays in Ungrouped, and orders already reaches into it.
    const core = fileURLToPath(new URL("../../core/dist/index.js", import.meta.url));
    const carve = `import { createComponent, moveComponent } from ${JSON.stringify(core)};
      createComponent(process.cwd(), { id: "commerce", label: "Commerce", container: true });
      moveComponent(process.cwd(), "orders", "commerce");`;
    execFileSync(process.execPath, ["--input-type=module", "-e", carve], { cwd: repo });
    execFileSync(process.execPath, [cli, "render"], { cwd: repo, stdio: "ignore" });
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "carve");
    appendFileSync(join(repo, "src/orders/checkout.ts"), "\nexport const y = 1;\n");
    const out = stop();
    expect(out?.decision).toBe("block");
    expect(out.reason).toContain("Container boundaries crossed");
    expect(out.reason).toContain("- Commerce reaches into Ungrouped (1 finding)");
    // The detail follows, without the container prefix repeated.
    expect(out.reason).toMatch(/Details:\n- \[boundary\] src\/orders\/checkout\.ts:2 references src\/notifications\/email\.ts/);
    expect(out.reason.indexOf("Container boundaries crossed")).toBeLessThan(out.reason.indexOf("[boundary]"));
  });
});
