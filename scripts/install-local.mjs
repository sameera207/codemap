#!/usr/bin/env node
// Install a pinned, last-known-good Codemap into ~/.codemap (or $CODEMAP_HOME):
//   bin/codemap              the CLI the Claude Code hooks run
//   adapters/node@<version>/    the Node adapter, in the global adapter cache (D15)
//   adapters/ruby@<version>/    the Ruby adapter (runs on the machine's Ruby, with prism 1.0+)
//   editor-path               where `codemap open` finds the editor checkout
// It's a dev install (install.json source "local"): auto-update skips it.
// Hooks run this copy, not the workspace build, so a broken edit to core can't break
// the check that guards it. Re-run after changing core or the adapter.
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const home = process.env.CODEMAP_HOME ?? join(homedir(), ".codemap");
const run = (cmd, args, cwd = repo) => execFileSync(cmd, args, { cwd, stdio: "inherit" });

run("pnpm", ["--filter", "@codemap/core", "--filter", "@codemap/adapter-node", "run", "bundle"]);

const bin = join(home, "bin");
mkdirSync(bin, { recursive: true });
copyFileSync(join(repo, "packages/core/bundle/codemap.mjs"), join(bin, "codemap.mjs"));
writeFileSync(join(bin, "codemap"), '#!/bin/sh\nexec node "$(dirname "$0")/codemap.mjs" "$@"\n');
chmodSync(join(bin, "codemap"), 0o755);

const adapterVersion = JSON.parse(readFileSync(join(repo, "adapters/node/package.json"), "utf8")).version;
const adapterDir = join(home, "adapters", `node@${adapterVersion}`);
rmSync(adapterDir, { recursive: true, force: true });
mkdirSync(adapterDir, { recursive: true });
copyFileSync(join(repo, "adapters/node/bundle/adapter.mjs"), join(adapterDir, "adapter.mjs"));

const rubyVersion = readFileSync(join(repo, "adapters/ruby/lib/codemap/adapter/ruby/version.rb"), "utf8").match(/VERSION = "([^"]+)"/)[1];
const rubyDir = join(home, "adapters", `ruby@${rubyVersion}`);
rmSync(rubyDir, { recursive: true, force: true });
mkdirSync(join(rubyDir, "bin"), { recursive: true });
cpSync(join(repo, "adapters/ruby/lib"), join(rubyDir, "lib"), { recursive: true });
copyFileSync(join(repo, "adapters/ruby/exe/codemap-adapter-ruby"), join(rubyDir, "bin/codemap-adapter-ruby"));
chmodSync(join(rubyDir, "bin/codemap-adapter-ruby"), 0o755);

writeFileSync(join(home, "editor-path"), join(repo, "apps/editor") + "\n");
// Marks this as a dev install: the auto-updater (plugin hook, editor) leaves it alone.
const version = JSON.parse(readFileSync(join(repo, "packages/core/package.json"), "utf8")).version;
writeFileSync(
  join(home, "install.json"),
  JSON.stringify({ source: "local", version, checkout: repo, installedAt: new Date().toISOString() }, null, 2) + "\n",
);

console.log(`
Installed into ${home}
  CLI    ${join(bin, "codemap")}
  adapter  ${adapterDir}
  adapter  ${rubyDir}
  editor ${join(repo, "apps/editor")}

Put the CLI on your PATH (optional; the plugin hooks find it without this):
  export PATH="${bin}:$PATH"
`);
