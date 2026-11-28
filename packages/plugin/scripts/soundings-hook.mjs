#!/usr/bin/env node
// Claude Code hook: run Portolan soundings.
//   post  PostToolUse (Edit/Write): `portolan check --files <edited file>`
//   stop  Stop: `portolan render`, then `portolan check --changed`
// Does nothing outside a Portolan repo (no `.portolan/`) or when the CLI isn't installed.
// Dependency-free on purpose: it runs from the plugin cache, with no node_modules.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";

const MAX_LISTED = 10;

function readInput() {
  try {
    return JSON.parse(readFileSync(0, "utf8") || "{}");
  } catch {
    return {};
  }
}

function findRoot(start) {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, ".portolan"))) return dir;
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

/** The pinned CLI first (see `pnpm install:local`), so a broken workspace build can't break the hook. */
function findCli(root) {
  const candidates = [
    process.env.PORTOLAN_BIN,
    join(process.env.PORTOLAN_HOME ?? join(homedir(), ".portolan"), "bin", "portolan"),
    join(root, "node_modules", ".bin", "portolan"),
    ...(process.env.PATH ?? "").split(delimiter).filter(Boolean).map((d) => join(d, "portolan")),
  ];
  return candidates.find((c) => c && existsSync(c));
}

function portolan(cli, root, args) {
  const r = spawnSync(cli, [...args, "--repo", root], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status ?? 2, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function report(findings) {
  const errors = findings.filter((f) => f.severity === "error");
  const lines = errors.slice(0, MAX_LISTED).map((f) => `- [${f.check}] ${f.message}`);
  if (errors.length > MAX_LISTED) lines.push(`- … and ${errors.length - MAX_LISTED} more (run \`portolan check\`)`);
  return lines.join("\n");
}

const GUIDANCE =
  "Follow the rutter skill: refactor so the code stays inside the chart's boundaries, or propose the chart change " +
  "(rhumb line, port, covers) to the user. Never add a rhumb line or edit a port just to make soundings pass.";

function checkJson(cli, root, args) {
  const r = portolan(cli, root, ["check", "--format", "json", ...args]);
  try {
    return JSON.parse(r.stdout);
  } catch {
    return { ok: false, crashed: (r.stderr || r.stdout).trim().split("\n").slice(-5).join("\n") };
  }
}

function post(input, root, cli) {
  const file = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  if (!file) return 0;
  const abs = isAbsolute(file) ? file : resolve(input.cwd ?? root, file);
  if (relative(root, abs).startsWith("..")) return 0;

  const result = checkJson(cli, root, ["--files", abs]);
  if (result.crashed) {
    process.stderr.write(`Portolan soundings could not run:\n${result.crashed}\n`);
    return 0;
  }
  if (!result.ok) {
    process.stderr.write(`Portolan soundings failed after editing ${relative(root, abs)}:\n${report(result.findings)}\n\n${GUIDANCE}\n`);
    return 2;
  }
  const warnings = (result.findings ?? []).filter((f) => f.severity === "warning" && f.check !== "skipped" && f.check !== "pilot");
  if (warnings.length) {
    const context = `Portolan soundings warnings:\n${warnings.slice(0, MAX_LISTED).map((f) => `- [${f.check}] ${f.message}`).join("\n")}`;
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: context } }));
  }
  return 0;
}

function stop(input, root, cli) {
  // Claude is already continuing because of this hook; don't block it twice in a row.
  if (input.stop_hook_active) return 0;
  portolan(cli, root, ["render"]);
  const result = checkJson(cli, root, ["--changed"]);
  if (result.crashed || result.ok) return 0;
  const reason = `Portolan soundings failed on this session's changes:\n${report(result.findings)}\n\n${GUIDANCE}`;
  process.stdout.write(JSON.stringify({ decision: "block", reason }));
  return 0;
}

function main() {
  const mode = process.argv[2];
  const input = readInput();
  const root = findRoot(process.env.CLAUDE_PROJECT_DIR ?? input.cwd ?? process.cwd());
  if (!root) return 0;
  const cli = findCli(root);
  if (!cli) return 0;
  if (mode === "post") return post(input, root, cli);
  if (mode === "stop") return stop(input, root, cli);
  return 0;
}

process.exitCode = main();
