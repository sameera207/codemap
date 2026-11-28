#!/usr/bin/env node
// Claude Code hook: run Portolan soundings.
//   post  PostToolUse (Edit/Write): `portolan check --files <edited file>`
//   stop  Stop: `portolan render`, then `portolan check --changed`; hands back errors, and any
//         changed file no box covers, so Claude moves it into the right box before finishing
// Does nothing outside a Portolan repo (no `.portolan/`) or when the CLI isn't installed.
// Dependency-free on purpose: it runs from the plugin cache, with no node_modules.
import { isAbsolute, join, relative, resolve } from "node:path";
import { findCli, findRoot, portolan, readInput } from "./portolan-cli.mjs";

const MAX_LISTED = 10;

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

const PLACEMENT =
  "Move each into the box it belongs to (under that box's covers) and fix the imports, or, if it starts a genuinely " +
  "new area, propose a box or a `covers` change to the user. Don't widen another box's covers just to absorb it.";

/** Where each box's code lives, from the card `portolan brief --file` gives for an uncharted path. */
function boxLocations(cli, root, file) {
  const r = portolan(cli, root, ["brief", "--file", join(root, file)]);
  const lines = r.stdout.split("\n").filter((l) => l.startsWith("- "));
  return lines.length ? `Where each box's code lives:\n${lines.join("\n")}` : "Run `portolan brief` to see where each box's code lives.";
}

function stop(input, root, cli) {
  // Claude is already continuing because of this hook; don't block it twice in a row.
  if (input.stop_hook_active) return 0;
  portolan(cli, root, ["render"]);
  const result = checkJson(cli, root, ["--changed"]);
  if (result.crashed) return 0;
  const findings = result.findings ?? [];
  const uncharted = findings.filter((f) => f.check === "uncharted" && f.file).map((f) => f.file);
  if (result.ok && !uncharted.length) return 0;

  const parts = [];
  if (!result.ok) parts.push(`Portolan soundings failed on this session's changes:\n${report(findings)}\n\n${GUIDANCE}`);
  if (uncharted.length) {
    const listed = uncharted.slice(0, MAX_LISTED).map((f) => `- ${f}`);
    if (uncharted.length > MAX_LISTED) listed.push(`- … and ${uncharted.length - MAX_LISTED} more`);
    parts.push(
      `Before finishing, check where your changes landed. These files aren't in any box of the architecture chart:\n${listed.join("\n")}\n\n${PLACEMENT}\n\n${boxLocations(cli, root, uncharted[0])}`,
    );
  }
  process.stdout.write(JSON.stringify({ decision: "block", reason: parts.join("\n\n---\n\n") }));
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
