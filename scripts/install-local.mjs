#!/usr/bin/env node
// Install a pinned, last-known-good Portolan into ~/.portolan (or $PORTOLAN_HOME):
//   bin/portolan              the CLI the Claude Code hooks run
//   pilots/node@<version>/    the Node pilot, in the global pilot cache (D15)
//   editor-path               where `portolan open` finds the editor checkout
// Hooks run this copy, not the workspace build, so a broken edit to core can't break
// the check that guards it. Re-run after changing core or the pilot.
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const home = process.env.PORTOLAN_HOME ?? join(homedir(), ".portolan");
const run = (cmd, args, cwd = repo) => execFileSync(cmd, args, { cwd, stdio: "inherit" });

run("pnpm", ["--filter", "@portolan/core", "--filter", "@portolan/pilot-node", "run", "bundle"]);

const bin = join(home, "bin");
mkdirSync(bin, { recursive: true });
copyFileSync(join(repo, "packages/core/bundle/portolan.mjs"), join(bin, "portolan.mjs"));
writeFileSync(join(bin, "portolan"), '#!/bin/sh\nexec node "$(dirname "$0")/portolan.mjs" "$@"\n');
chmodSync(join(bin, "portolan"), 0o755);

const pilotVersion = JSON.parse(readFileSync(join(repo, "adapters/node/package.json"), "utf8")).version;
const pilotDir = join(home, "pilots", `node@${pilotVersion}`);
rmSync(pilotDir, { recursive: true, force: true });
mkdirSync(pilotDir, { recursive: true });
copyFileSync(join(repo, "adapters/node/bundle/pilot.mjs"), join(pilotDir, "pilot.mjs"));

writeFileSync(join(home, "editor-path"), join(repo, "apps/editor") + "\n");

console.log(`
Installed into ${home}
  CLI    ${join(bin, "portolan")}
  pilot  ${pilotDir}
  editor ${join(repo, "apps/editor")}

Put the CLI on your PATH (optional; the plugin hooks find it without this):
  export PATH="${bin}:$PATH"
`);
