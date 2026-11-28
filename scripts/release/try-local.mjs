#!/usr/bin/env node
// Try a release on this machine before publishing it: `pnpm release:try [--skip-build]`.
// Builds the package exactly as CI does, installs it into a sandbox (out/try/home, not ~/.codemap,
// and without touching Claude Code's plugin config), checks it works, then publishes a fake newer
// version to a local feed and runs the auto-updater against it, the way an installed client would.
// At the end it prints how to open the sandboxed editor and test its restart prompt.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../..");
const release = join(repo, "out/release");
const tryDir = join(repo, "out/try");
const home = join(tryDir, "home");
const feed = join(tryDir, "feed");
const env = { ...process.env, CODEMAP_HOME: home, CODEMAP_SKIP_CLAUDE: "1" };
const run = (cmd, args, extra = {}) => execFileSync(cmd, args, { cwd: repo, stdio: "inherit", env: { ...env, ...extra } });
const capture = (cmd, args, extra = {}) => execFileSync(cmd, args, { cwd: repo, encoding: "utf8", env: { ...env, ...extra } }).trim();
const step = (msg) => console.log(`\n▸ ${msg}`);
const assert = (ok, msg) => {
  if (!ok) {
    console.error(`✘ ${msg}`);
    process.exit(1);
  }
  console.log(`✔ ${msg}`);
};

if (!process.argv.includes("--skip-build")) {
  step("Building the package (as CI does)");
  run("pnpm", ["build"]);
  run("node", ["scripts/release/package.mjs"]);
}

const latest = JSON.parse(readFileSync(join(release, "latest.json"), "utf8"));
const [platform, tarball] = Object.entries(latest.assets)[0];

step(`Installing ${latest.version} into ${home}`);
rmSync(tryDir, { recursive: true, force: true });
mkdirSync(home, { recursive: true });
run("node", [join(repo, "scripts/release/update.mjs"), "install", join(release, tarball)]);

const cli = join(home, "bin/codemap");
assert(capture(cli, ["--version"]) === latest.version, `CLI reports ${latest.version}`);
run(cli, ["check"]);
assert(true, "codemap check passes with the installed CLI and adapter");

step("Publishing a fake newer version to a local feed");
// The next patch version, so the editor (still the current version inside) sees an update to offer.
const fake = latest.version.replace(/(\d+)$/, (n) => String(Number(n) + 1));
const unpacked = join(tryDir, "repack");
mkdirSync(unpacked, { recursive: true });
run("tar", ["-xzf", join(release, tarball), "-C", unpacked]);
const [top] = readdirSync(unpacked);
const fakeName = `codemap-${fake}-${platform}`;
cpSync(join(unpacked, top), join(unpacked, fakeName), { recursive: true, verbatimSymlinks: true });
rmSync(join(unpacked, top), { recursive: true, force: true });
const manifestPath = join(unpacked, fakeName, "manifest.json");
writeFileSync(manifestPath, JSON.stringify({ ...JSON.parse(readFileSync(manifestPath, "utf8")), version: fake }, null, 2));
mkdirSync(feed, { recursive: true });
run("tar", ["-czf", join(feed, `${fakeName}.tar.gz`), "-C", unpacked, fakeName]);
rmSync(unpacked, { recursive: true, force: true });
writeFileSync(join(feed, "latest.json"), JSON.stringify({ version: fake, assets: { [platform]: `${fakeName}.tar.gz` } }, null, 2));

step("Running the auto-updater the way the plugin hook does");
const skipped = JSON.parse(capture("node", [join(home, "update.mjs"), "update", "--if-due", "--json"], { CODEMAP_RELEASE_DIR: feed }));
assert(skipped.action === "skipped", "a check right after install is throttled (--if-due)");
const updated = JSON.parse(capture("node", [join(home, "update.mjs"), "update", "--json"], { CODEMAP_RELEASE_DIR: feed }));
assert(updated.action === "updated" && updated.to === fake, `updated ${updated.from} → ${updated.to}`);
const again = JSON.parse(capture("node", [join(home, "update.mjs"), "update", "--json"], { CODEMAP_RELEASE_DIR: feed }));
assert(again.action === "none", "a second run finds nothing newer");
const hookOut = capture("node", [join(repo, "packages/plugin/scripts/update-hook.mjs")], { CODEMAP_NO_AUTO_UPDATE: "1" });
assert(hookOut.includes(fake), "the plugin hook tells the next session about the update, once");
assert(capture("node", [join(repo, "packages/plugin/scripts/update-hook.mjs")], { CODEMAP_NO_AUTO_UPDATE: "1" }) === "", "and stays quiet after that");

console.log(`
All good. The sandbox now records ${fake} as installed (a repack of ${latest.version}).

Open the sandboxed editor; it runs the updater on launch and, since the app inside is still
${latest.version}, offers "Restart now" for ${fake} (restarting shows the prompt again, as expected here):
  CODEMAP_HOME=${home} ${cli} open

Nothing outside out/try was changed. Remove it with: rm -rf out/try`);
