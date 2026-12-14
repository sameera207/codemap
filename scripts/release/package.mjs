#!/usr/bin/env node
// Build the release package for this machine: `node scripts/release/package.mjs` (after `pnpm build`).
// Writes to out/release/:
//   codemap-<version>-<platform>.tar.gz   CLI, Node and Ruby adapters, Codemap.app, plugin and updater
//   install.sh                            first-time installer (downloads the latest package with curl)
//   latest.json                           { version, assets } so the folder works as CODEMAP_RELEASE_DIR
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../..");
const out = join(repo, "out/release");
const platform = `${process.platform}-${process.arch}`;
const read = (p) => JSON.parse(readFileSync(join(repo, p), "utf8"));
const run = (cmd, args, cwd = repo) => execFileSync(cmd, args, { cwd, stdio: "inherit" });

const version = read("packages/core/package.json").version;
const adapterVersion = read("adapters/node/package.json").version;
// The gem's version.rb is the Ruby adapter's source of truth.
const rubyVersion = readFileSync(join(repo, "adapters/ruby/lib/codemap/adapter/ruby/version.rb"), "utf8").match(/VERSION = "([^"]+)"/)[1];
const pluginVersion = read("packages/plugin/.claude-plugin/plugin.json").version;
if (pluginVersion !== version) throw new Error(`plugin.json is ${pluginVersion}, core is ${version}: run the release script to bump both`);

run("pnpm", ["--filter", "@codemap/core", "--filter", "@codemap/adapter-node", "run", "bundle"]);
run("pnpm", ["--filter", "@codemap/editor", "run", "package:app"]);

const name = `codemap-${version}-${platform}`;
const pkg = join(out, "stage", name);
rmSync(out, { recursive: true, force: true });
mkdirSync(pkg, { recursive: true });

mkdirSync(join(pkg, "bin"));
copyFileSync(join(repo, "packages/core/bundle/codemap.mjs"), join(pkg, "bin/codemap.mjs"));

const adapter = join(pkg, "adapters", `node@${adapterVersion}`);
mkdirSync(adapter, { recursive: true });
copyFileSync(join(repo, "adapters/node/bundle/adapter.mjs"), join(adapter, "adapter.mjs"));

// The Ruby adapter runs on the machine's Ruby (with prism 1.0+): its executable in bin/, next to lib/.
const rubyAdapter = join(pkg, "adapters", `ruby@${rubyVersion}`);
mkdirSync(join(rubyAdapter, "bin"), { recursive: true });
cpSync(join(repo, "adapters/ruby/lib"), join(rubyAdapter, "lib"), { recursive: true });
copyFileSync(join(repo, "adapters/ruby/exe/codemap-adapter-ruby"), join(rubyAdapter, "bin/codemap-adapter-ruby"));
chmodSync(join(rubyAdapter, "bin/codemap-adapter-ruby"), 0o755);

mkdirSync(join(pkg, "editor"));
// cp -R keeps the framework symlinks inside the .app (cpSync would follow some of them).
run("cp", ["-R", join(repo, `apps/editor/out/Codemap-${platform}/Codemap.app`), join(pkg, "editor/")]);

// The plugin, wrapped in a one-plugin marketplace that Claude Code adds from ~/.codemap/plugin.
const plugin = join(pkg, "plugin");
mkdirSync(join(plugin, ".claude-plugin"), { recursive: true });
for (const f of read("packages/plugin/package.json").files) {
  cpSync(join(repo, "packages/plugin", f), join(plugin, "codemap", f), { recursive: true });
}
const market = read(".claude-plugin/marketplace.json");
market.plugins = market.plugins.map((p) => ({ ...p, source: "./codemap", version }));
writeFileSync(join(plugin, ".claude-plugin/marketplace.json"), `${JSON.stringify(market, null, 2)}\n`);

copyFileSync(join(repo, "scripts/release/update.mjs"), join(pkg, "update.mjs"));
writeFileSync(
  join(pkg, "manifest.json"),
  `${JSON.stringify({ version, platform, adapters: { node: adapterVersion, ruby: rubyVersion }, commit: gitSha(), builtAt: new Date().toISOString() }, null, 2)}\n`,
);

const tarball = `${name}.tar.gz`;
run("tar", ["-czf", join(out, tarball), "-C", join(out, "stage"), name]);
rmSync(join(out, "stage"), { recursive: true, force: true });

copyFileSync(join(repo, "scripts/release/install.sh"), join(out, "install.sh"));
chmodSync(join(out, "install.sh"), 0o755);
writeFileSync(join(out, "latest.json"), `${JSON.stringify({ version, assets: { [platform]: tarball } }, null, 2)}\n`);

console.log(`\npackaged ${join(out, tarball)}`);

function gitSha() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
  } catch {
    return undefined;
  }
}
