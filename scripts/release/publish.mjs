#!/usr/bin/env node
// Publish an already tagged release from this machine: `pnpm release:publish [--dry-run] [--yes]`.
// The fallback for when GitHub can't run release.yml (no macOS runner free, say). `pnpm release` has already
// bumped, tagged and pushed; this does what the workflow does, for the version checked out here:
//   1. checks the tag is this commit, is on GitHub and isn't released yet, and that no run is building it
//   2. builds, runs the tests and `codemap check`, packages, and installs the package into a temp folder
//   3. asks, cancels a run still waiting for a runner, publishes the GitHub release and reads it back
// --dry-run does 1 and 2 only, and reports what would stop a publish instead of stopping.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../..");
const out = join(repo, "out/release");
const argv = process.argv.slice(2);
const dryRun = argv.includes("--dry-run");
const yes = argv.includes("--yes") || argv.includes("-y");
const unknown = argv.find((a) => !["--dry-run", "--yes", "-y"].includes(a));

const sh = (cmd, args) => execFileSync(cmd, args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const run = (cmd, args, env = {}) => execFileSync(cmd, args, { cwd: repo, stdio: "inherit", env: { ...process.env, ...env } });
const step = (msg) => console.log(`\n▸ ${msg}`);
const fail = (msg) => {
  console.error(`release:publish: ${msg}`);
  process.exit(1);
};
/** Something that stops a publish; a dry run only mentions it. */
const problem = (msg) => (dryRun ? console.log(`  ! would stop here: ${msg}`) : fail(msg));

const version = JSON.parse(readFileSync(join(repo, "packages/core/package.json"), "utf8")).version;
const tag = `v${version}`;

/** Runs of the release workflow for this tag that haven't finished (a run started by hand may be for it). */
function activeRuns() {
  const list = JSON.parse(sh("gh", ["run", "list", "--workflow", "release.yml", "--limit", "20", "--json", "databaseId,status,event,headBranch"]));
  return list.filter((r) => r.status !== "completed" && (r.headBranch === tag || r.event === "workflow_dispatch"));
}

/** The release for this tag, if there is one; any other failure to look is an error, not "no". */
function released() {
  const r = spawnSync("gh", ["release", "view", tag, "--json", "url", "--jq", ".url"], { cwd: repo, encoding: "utf8" });
  if (r.status === 0) return r.stdout.trim();
  if (/release not found/i.test(r.stderr)) return undefined;
  return fail(`couldn't check GitHub for ${tag}: ${(r.stderr || r.error?.message || "").trim()}`);
}

function checkGitHub() {
  const url = released();
  if (url) problem(`${tag} is already published: ${url}`);
  const active = activeRuns();
  const building = active.find((r) => r.status === "in_progress");
  if (building) problem(`GitHub is building a release now (run ${building.databaseId}); let it finish, or cancel it with \`gh run cancel ${building.databaseId}\``);
  return active;
}

if (unknown) fail(`unknown argument ${unknown} (use --dry-run, --yes)`);

step(`Checking ${tag} can be published from here`);
if (`${process.platform}-${process.arch}` !== "darwin-arm64") fail("releases are built on macOS on Apple Silicon");
if (sh("git", ["status", "--porcelain"])) problem("working tree has uncommitted changes; the package must be exactly what's tagged");
const remote = sh("git", ["ls-remote", "origin", `refs/tags/${tag}`, `refs/tags/${tag}^{}`]).split("\n").filter(Boolean);
// The peeled line (`^{}`) is the commit an annotated tag points at.
const tagged = (remote.find((l) => l.endsWith("^{}")) ?? remote[0])?.split(/\s+/)[0];
if (!tagged) problem(`${tag} isn't tagged on GitHub; run \`pnpm release\` first`);
else if (tagged !== sh("git", ["rev-parse", "HEAD"])) problem(`${tag} is ${tagged.slice(0, 7)}, not the commit checked out here; \`git switch --detach ${tag}\` first`);
checkGitHub();

step("Building and testing");
run("pnpm", ["build"]);
run("pnpm", ["test"]);
run("node", ["packages/core/dist/cli.js", "check"]);

step("Packaging");
run("node", ["scripts/release/package.mjs"]);
const latest = JSON.parse(readFileSync(join(out, "latest.json"), "utf8"));
const tarball = join(out, latest.assets["darwin-arm64"]);

step("Installing the package into a temp folder");
const home = mkdtempSync(join(tmpdir(), "codemap-publish-"));
try {
  const env = { CODEMAP_HOME: home, CODEMAP_SKIP_CLAUDE: "1" };
  run("node", ["scripts/release/update.mjs", "install", tarball], env);
  const cli = join(home, "bin/codemap");
  const reported = execFileSync(cli, ["--version"], { cwd: repo, encoding: "utf8", env: { ...process.env, ...env } }).trim();
  if (reported !== version) throw new Error(`the installed CLI says ${reported}, not ${version}`);
  run(cli, ["check"], env);
  accessSync(join(home, "editor/Codemap.app/Contents/MacOS/Codemap"), constants.X_OK);
  if (!existsSync(join(home, "plugin/codemap/.claude-plugin/plugin.json"))) throw new Error("the plugin is missing");
} catch (e) {
  fail(`the package doesn't install: ${e.message}`);
} finally {
  rmSync(home, { recursive: true, force: true });
}

if (dryRun) {
  console.log(`\nDry run: ${tag} builds, passes and installs. Nothing was published.`);
  process.exit(0);
}

if (!yes) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`\nPublish ${tag} from this machine? Every installed client gets it. [y/N] `);
  rl.close();
  if (!/^y(es)?$/i.test(answer.trim())) fail("cancelled");
}

step(`Publishing ${tag}`);
// GitHub may have found a runner while this was building: look again, and take a waiting run out of the way, since
// it would replace these files with its own later.
for (const r of checkGitHub()) {
  run("gh", ["run", "cancel", String(r.databaseId)]);
}
run("gh", ["release", "create", tag, tarball, join(out, `codemap-contract-${version}.tgz`), join(out, "install.sh"), join(out, "latest.json"), "--title", `Codemap ${version}`, "--generate-notes", "--verify-tag"]);

step("Reading it back");
const dl = mkdtempSync(join(tmpdir(), "codemap-publish-"));
try {
  run("gh", ["release", "download", tag, "--dir", dl, "--pattern", "*.tar.gz"]);
  const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
  if (sha(join(dl, latest.assets["darwin-arm64"])) !== sha(tarball)) fail(`the published package differs from ${tarball}: check the release on GitHub`);
} finally {
  rmSync(dl, { recursive: true, force: true });
}
console.log(`\nPublished ${released()}\nInstalled clients pick it up within 6 hours, or now with \`codemap update\`.`);
