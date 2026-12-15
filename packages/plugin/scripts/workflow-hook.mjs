#!/usr/bin/env node
// Claude Code hook: run the repo's workflow steps (`workflow:` and `presets:` in .codemap/config.yaml).
// Each step names an event (a skill starting, a file written, a command about to run, a prompt, Claude stopping),
// what Claude is told then and what Codemap checks then. The CLI does the work (`codemap workflow hook <mode>`);
// this passes the hook input through and its output back.
//   prompt  UserPromptSubmit: `when: prompt`, and `when: skill` for a prompt starting with `/<skill>`
//   pre     PreToolUse on Bash: `when: command`; a blocking check denies the command
//   post    PostToolUse on Skill and file writes: `when: skill`, `when: file`
//   stop    Stop: `when: stop`
// Does nothing outside a Codemap repo, when the CLI isn't installed, or when the config has no workflow steps.
// Dependency-free on purpose: it runs from the plugin cache, with no node_modules.
import { readFileSync } from "node:fs";
import { codemap, findCli, findRoot, hasWorkflow } from "./codemap-cli.mjs";

function main() {
  const mode = process.argv[2];
  if (!["prompt", "pre", "post", "stop"].includes(mode)) return 0;
  let raw;
  try {
    raw = readFileSync(0, "utf8") || "{}";
  } catch {
    raw = "{}";
  }
  let input = {};
  try {
    input = JSON.parse(raw);
  } catch {
    return 0;
  }
  const root = findRoot(process.env.CLAUDE_PROJECT_DIR ?? input.cwd ?? process.cwd());
  if (!root || !hasWorkflow(root)) return 0;
  const cli = findCli(root);
  if (!cli) return 0;
  const r = codemap(cli, root, ["workflow", "hook", mode], raw);
  // An older CLI without `workflow`, or a crash: say so on stderr, never break the session.
  if (r.code !== 0) {
    process.stderr.write(`Codemap workflow steps could not run: ${(r.stderr || r.stdout).trim().split("\n").slice(-3).join(" ")}\n`);
    return 0;
  }
  if (r.stdout.trim()) process.stdout.write(r.stdout);
  return 0;
}

process.exitCode = main();
