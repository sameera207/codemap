#!/usr/bin/env node
// Claude Code hook: run Codemap checks.
//   post  PostToolUse (Edit/Write): `codemap check --files <edited file>`; errors and warnings go back as
//         context, not a block, so a multi-file change can finish its half-done steps (Stop blocks on what's left).
//         Unmapped files aren't reported here: the PreToolUse context hook already stopped that write once.
//   stop  Stop: `codemap render`, then `codemap check --changed`; hands back errors, and any
//         changed file no component covers, so Claude moves it into the right component before finishing
// Does nothing outside a Codemap repo (no `.codemap/`) or when the CLI isn't installed.
// Dependency-free on purpose: it runs from the plugin cache, with no node_modules.
import { isAbsolute, join, relative, resolve } from "node:path";
import { findCli, findRoot, codemap, readInput } from "./codemap-cli.mjs";

const MAX_LISTED = 10;

// Core prefixes a finding that crosses two virtual containers with "<From> reaches into <To>: ".
const CROSSING = /^(.+?) reaches into (.+?): /;

/**
 * Errors as a list. Crossings between virtual containers come first, one line per container pair (the L2 decision:
 * a line between areas of the system, or code in the wrong area), then each finding's component-level detail.
 */
function report(findings) {
  const errors = findings.filter((f) => f.severity === "error");
  const out = [];
  const pairs = new Map();
  for (const f of errors) {
    const m = f.fromContainer && f.toContainer ? CROSSING.exec(f.message) : null;
    if (!m) continue;
    const key = `${m[1]}\u0000${m[2]}`;
    pairs.set(key, { from: m[1], to: m[2], count: (pairs.get(key)?.count ?? 0) + 1 });
  }
  if (pairs.size) {
    out.push("Container boundaries crossed (areas of the system; a new line between containers is the engineer's call):");
    for (const p of pairs.values()) out.push(`- ${p.from} reaches into ${p.to} (${p.count} finding${p.count === 1 ? "" : "s"})`);
    out.push("", "Details:");
  }
  const ordered = [...errors.filter((f) => f.fromContainer && f.toContainer), ...errors.filter((f) => !(f.fromContainer && f.toContainer))];
  out.push(...ordered.slice(0, MAX_LISTED).map((f) => `- [${f.check}] ${pairs.size ? f.message.replace(CROSSING, "") : f.message}`));
  if (errors.length > MAX_LISTED) out.push(`- … and ${errors.length - MAX_LISTED} more (run \`codemap check\`)`);
  return out.join("\n");
}

const GUIDANCE =
  "Follow the architecture skill: refactor so the code stays inside the map's boundaries, or propose the map change " +
  "(line, port, covers) to the user. Never add a line or edit a port just to make checks pass.";

function checkJson(cli, root, args) {
  const r = codemap(cli, root, ["check", "--format", "json", ...args]);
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
    process.stderr.write(`Codemap checks could not run:\n${result.crashed}\n`);
    return 0;
  }
  const findings = result.findings ?? [];
  const parts = [];
  if (!result.ok) {
    parts.push(
      `Codemap checks failed after editing ${relative(root, abs)}:\n${report(findings)}\n\n${GUIDANCE} ` +
        "If this is a half-done step of a larger change, finish the change; the checks run again before you stop.",
    );
  }
  const warnings = findings.filter((f) => f.severity === "warning" && !["skipped", "adapter", "unmapped"].includes(f.check));
  if (warnings.length) parts.push(`Codemap checks warnings:\n${warnings.slice(0, MAX_LISTED).map((f) => `- [${f.check}] ${f.message}`).join("\n")}`);
  if (parts.length) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: parts.join("\n\n") } }));
  }
  return 0;
}

const PLACEMENT =
  "Move each into the component it belongs to (under that component's covers) and fix the imports, or, if it starts a genuinely " +
  "new area, propose a component or a `covers` change to the user. Don't widen another component's covers just to absorb it.";

/** Where each component's code lives, from the card `codemap brief --file` gives for an unmapped path. */
function componentLocations(cli, root, file) {
  const r = codemap(cli, root, ["brief", "--file", join(root, file)]);
  const lines = r.stdout.split("\n").filter((l) => l.startsWith("- "));
  return lines.length ? `Where each component's code lives:\n${lines.join("\n")}` : "Run `codemap brief` to see where each component's code lives.";
}

function stop(input, root, cli) {
  // Claude is already continuing because of this hook; don't block it twice in a row.
  if (input.stop_hook_active) return 0;
  codemap(cli, root, ["render"]);
  const result = checkJson(cli, root, ["--changed"]);
  if (result.crashed) return 0;
  const findings = result.findings ?? [];
  const unmapped = findings.filter((f) => f.check === "unmapped" && f.file).map((f) => f.file);
  if (result.ok && !unmapped.length) return 0;

  const parts = [];
  if (!result.ok) parts.push(`Codemap checks failed on this session's changes:\n${report(findings)}\n\n${GUIDANCE}`);
  if (unmapped.length) {
    const listed = unmapped.slice(0, MAX_LISTED).map((f) => `- ${f}`);
    if (unmapped.length > MAX_LISTED) listed.push(`- … and ${unmapped.length - MAX_LISTED} more`);
    parts.push(
      `Before finishing, check where your changes landed. These files aren't in any component of the architecture map:\n${listed.join("\n")}\n\n${PLACEMENT}\n\n${componentLocations(cli, root, unmapped[0])}`,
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
