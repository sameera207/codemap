#!/usr/bin/env node
// Cut a release: `pnpm release [patch|minor|major|<x.y.z>] [--dry-run] [--yes]` (default: patch).
//   1. checks you're on a clean main that's up to date with origin
//   2. builds, runs the tests and `codemap check`
//   3. bumps the version everywhere it's written (core, contract, editor, plugin, plugin.json, version.ts)
//   4. commits "Release vX.Y.Z", tags vX.Y.Z and pushes both
// The tag push starts .github/workflows/release.yml, which builds the package and publishes the
// GitHub release that installed clients update from. Each adapter keeps its own version:
// bump adapters/node/package.json (and adapters/ruby/lib/codemap/adapter/ruby/version.rb for the Ruby
// adapter) by hand when its output changes.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../..");
const argv = process.argv.slice(2);
const dryRun = argv.includes("--dry-run");
const yes = argv.includes("--yes") || argv.includes("-y");
const bump = argv.find((a) => !a.startsWith("-")) ?? "patch";

const VERSIONED = ["packages/core/package.json", "packages/contract/package.json", "packages/plugin/package.json", "apps/editor/package.json"];
const PLUGIN_MANIFEST = "packages/plugin/.claude-plugin/plugin.json";
const VERSION_TS = "packages/core/src/version.ts";

const sh = (cmd, args) => execFileSync(cmd, args, { cwd: repo, encoding: "utf8" }).trim();
const run = (cmd, args) => execFileSync(cmd, args, { cwd: repo, stdio: "inherit" });
const fail = (msg) => {
  console.error(`release: ${msg}`);
  process.exit(1);
};
const step = (msg) => console.log(`\n▸ ${msg}`);

function next(current) {
  if (/^\d+\.\d+\.\d+$/.test(bump)) return bump;
  const [ma, mi, pa] = current.split(".").map(Number);
  if (bump === "major") return `${ma + 1}.0.0`;
  if (bump === "minor") return `${ma}.${mi + 1}.0`;
  if (bump === "patch") return `${ma}.${mi}.${pa + 1}`;
  fail(`unknown bump "${bump}" (use patch, minor, major or x.y.z)`);
}

const readJson = (p) => JSON.parse(readFileSync(join(repo, p), "utf8"));
const current = readJson("packages/core/package.json").version;
const version = next(current);
const tag = `v${version}`;

step("Checking the working tree");
const branch = sh("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
if (branch !== "main" && !dryRun) fail(`on ${branch}; releases are cut from main`);
if (sh("git", ["status", "--porcelain"])) fail("working tree has uncommitted changes; commit or stash them first");
run("git", ["fetch", "--quiet", "origin", "main", "--tags"]);
const [behind] = sh("git", ["rev-list", "--left-right", "--count", "origin/main...HEAD"]).split(/\s+/).map(Number);
if (behind > 0) fail(`main is ${behind} commit(s) behind origin/main; pull first`);
if (sh("git", ["tag", "--list", tag])) fail(`tag ${tag} already exists`);
console.log(`  ${current} → ${version} (${tag})`);

step("Building and testing");
run("pnpm", ["build"]);
run("pnpm", ["test"]);
run("node", ["packages/core/dist/cli.js", "check"]);

if (dryRun) {
  console.log(`\nDry run: everything passes. \`pnpm release ${bump}\` would tag and push ${tag}.`);
  process.exit(0);
}

if (!yes) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`\nCommit, tag and push ${tag}? This publishes it to every installed client. [y/N] `);
  rl.close();
  if (!/^y(es)?$/i.test(answer.trim())) fail("cancelled");
}

step(`Bumping to ${version}`);
for (const p of [...VERSIONED, PLUGIN_MANIFEST]) {
  const text = readFileSync(join(repo, p), "utf8");
  // Replace just the version field, so each file keeps its own formatting.
  const updated = text.replace(/("version"\s*:\s*")[^"]+(")/, `$1${version}$2`);
  if (updated === text) fail(`no version field in ${p}`);
  writeFileSync(join(repo, p), updated);
}
writeFileSync(join(repo, VERSION_TS), `export const VERSION = "${version}";\n`);

step("Committing, tagging and pushing");
run("git", ["add", ...VERSIONED, PLUGIN_MANIFEST, VERSION_TS]);
run("git", ["commit", "--quiet", "-m", `Release ${tag}`]);
run("git", ["tag", "-a", tag, "-m", `Codemap ${version}`]);
run("git", ["push", "--quiet", "origin", "main", tag]);

let actions = "";
try {
  actions = `${sh("gh", ["repo", "view", "--json", "url", "--jq", ".url"])}/actions`;
} catch {
  // gh missing or signed out: the push still worked
}
console.log(`
Pushed ${tag}. The Release workflow is building it now${actions ? `: ${actions}` : ""}.
Watch it with: gh run watch $(gh run list --workflow release.yml --limit 1 --json databaseId --jq '.[0].databaseId')
Installed clients pick it up within 6 hours (plugin session start or editor launch), or now with \`codemap update\`.`);
