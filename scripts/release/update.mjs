#!/usr/bin/env node
// Codemap installer and updater. Dependency-free: it ships inside every release package and is
// installed as ~/.codemap/update.mjs, where the plugin hook and the editor run it.
//
//   node update.mjs install <package.tar.gz>   install that package (first install, or a local test)
//   node update.mjs update [--if-due] [--quiet] [--json]
//                                              install the latest release if it's newer
//   node update.mjs check [--json]             print the installed and latest versions
//   node update.mjs status [--json]            print what's installed
//
// Releases come from GitHub, downloaded with curl from the public release assets (latest.json, then
// the package it names), or from a folder of packages when CODEMAP_RELEASE_DIR is set (local testing;
// see docs/guides/releasing.md).
// An install made by `pnpm install:local` (source "local") is never auto-updated.
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, join, resolve } from "node:path";

const REPO = process.env.CODEMAP_REPO ?? "sameera207/codemap";
const HOME = process.env.CODEMAP_HOME ?? join(homedir(), ".codemap");
const PLATFORM = `${process.platform}-${process.arch}`;
const INTERVAL_MS = Number(process.env.CODEMAP_UPDATE_INTERVAL_MINUTES ?? 360) * 60_000;
const LOCK_STALE_MS = 15 * 60_000;
const MARKETPLACE = "codemap";
const PLUGIN = "codemap@codemap";

const paths = {
  install: join(HOME, "install.json"),
  checked: join(HOME, "update-check.json"),
  notice: join(HOME, "update-notice.json"),
  lock: join(HOME, "update.lock"),
  marketplace: join(HOME, "plugin"),
};

const argv = process.argv.slice(2);
const flags = new Set(argv.filter((a) => a.startsWith("--")));
const positional = argv.filter((a) => !a.startsWith("--"));
const json = flags.has("--json");
const quiet = flags.has("--quiet");
const log = (msg) => {
  if (!quiet && !json) console.log(msg);
};

// ---------------------------------------------------------------- small helpers

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

function writeJson(path, value) {
  mkdirSync(HOME, { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** "v1.2.3" or "1.2.3" → [1, 2, 3]; anything after the core (pre-release) sorts lower. */
function parse(version) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(-.*)?$/.exec(String(version ?? "").trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? 0 : 1] : undefined;
}

export function newer(a, b) {
  const x = parse(a);
  const y = parse(b);
  if (!x) return false;
  if (!y) return true;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** GUI apps (the editor launched from Finder) don't get the shell's PATH; look where tools usually are. */
function which(name) {
  const dirs = [
    ...(process.env.PATH ?? "").split(delimiter),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    join(homedir(), ".local", "bin"),
    join(homedir(), ".claude", "local"),
    join(homedir(), ".npm-global", "bin"),
  ].filter(Boolean);
  for (const d of dirs) {
    const p = join(d, name);
    if (existsSync(p)) return p;
  }
  return undefined;
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    throw new Error(`${basename(cmd)} ${args.join(" ")} failed (${r.status}): ${(r.stderr || r.stdout || "").trim()}`);
  }
  return r.stdout;
}

function curl() {
  const bin = which("curl") ?? "/usr/bin/curl";
  if (!existsSync(bin)) throw new Error("curl not found");
  return bin;
}

// ---------------------------------------------------------------- where releases come from

/** The latest release: `{ version, fetch(dir) → path of the downloaded package }`. */
function latestRelease() {
  const dir = process.env.CODEMAP_RELEASE_DIR;
  if (dir) {
    const latest = readJson(join(dir, "latest.json"));
    if (!latest?.version) throw new Error(`no latest.json in ${dir}`);
    const asset = latest.assets?.[PLATFORM];
    if (!asset) throw new Error(`release ${latest.version} has no package for ${PLATFORM}`);
    return { version: latest.version, fetch: () => resolve(dir, asset) };
  }
  const base = `https://github.com/${REPO}/releases`;
  let latest;
  try {
    latest = JSON.parse(run(curl(), ["-fsSL", `${base}/latest/download/latest.json`]));
  } catch (e) {
    throw new Error(`could not read the latest release from ${base}: ${e.message}`);
  }
  if (!latest?.version) throw new Error(`the latest release's latest.json has no version`);
  const asset = latest.assets?.[PLATFORM];
  if (!asset) throw new Error(`release ${latest.version} has no package for ${PLATFORM}`);
  return {
    version: latest.version,
    fetch(into) {
      const file = join(into, basename(asset));
      run(curl(), ["-fsSL", `${base}/download/v${latest.version}/${asset}`, "-o", file]);
      return file;
    },
  };
}

// ---------------------------------------------------------------- installing a package

function withLock(fn) {
  mkdirSync(HOME, { recursive: true });
  if (existsSync(paths.lock) && Date.now() - statSync(paths.lock).mtimeMs < LOCK_STALE_MS) {
    throw Object.assign(new Error("another update is running"), { busy: true });
  }
  writeFileSync(paths.lock, String(process.pid));
  try {
    return fn();
  } finally {
    rmSync(paths.lock, { force: true });
  }
}

/** Replace `dest` with `src` so a running copy (the editor) keeps working until it restarts. */
function swap(src, dest) {
  const old = `${dest}.old-${Date.now()}`;
  if (existsSync(dest)) renameSync(dest, old);
  renameSync(src, dest);
  rmSync(old, { recursive: true, force: true });
}

function installPackage(tarball) {
  const stage = mkdtempSync(join(HOME, ".stage-"));
  try {
    run("tar", ["-xzf", tarball, "-C", stage]);
    const [top] = readdirSync(stage);
    const pkg = join(stage, top);
    const manifest = readJson(join(pkg, "manifest.json"));
    if (!manifest?.version) throw new Error(`${tarball} is not a Codemap package (no manifest.json)`);
    if (manifest.platform !== PLATFORM) throw new Error(`package is for ${manifest.platform}, this machine is ${PLATFORM}`);

    // CLI
    mkdirSync(join(HOME, "bin"), { recursive: true });
    swap(join(pkg, "bin", "codemap.mjs"), join(HOME, "bin", "codemap.mjs"));
    writeFileSync(join(HOME, "bin", "codemap"), '#!/bin/sh\nexec node "$(dirname "$0")/codemap.mjs" "$@"\n', { mode: 0o755 });
    // Adapters: versioned folders, so older ones that a repo pins keep working.
    for (const a of readdirSync(join(pkg, "adapters"))) {
      mkdirSync(join(HOME, "adapters"), { recursive: true });
      swap(join(pkg, "adapters", a), join(HOME, "adapters", a));
    }
    // Editor
    mkdirSync(join(HOME, "editor"), { recursive: true });
    swap(join(pkg, "editor", "Codemap.app"), join(HOME, "editor", "Codemap.app"));
    rmSync(join(HOME, "editor-path"), { force: true }); // a checkout pointer from install:local
    // Plugin, as a local marketplace Claude Code installs from
    swap(join(pkg, "plugin"), paths.marketplace);
    // This script itself, for the next update
    swap(join(pkg, "update.mjs"), join(HOME, "update.mjs"));

    const record = { source: "release", version: manifest.version, platform: PLATFORM, installedAt: new Date().toISOString() };
    writeJson(paths.install, record);
    return { ...record, plugin: registerPlugin() };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

/** Point Claude Code at ~/.codemap/plugin and install or refresh the plugin. Takes effect next session. */
function registerPlugin() {
  if (process.env.CODEMAP_SKIP_CLAUDE) return "skipped (CODEMAP_SKIP_CLAUDE)";
  const claude = which("claude");
  if (!claude) return "skipped: `claude` not found; run `claude plugin marketplace add ~/.codemap/plugin` and `claude plugin install codemap@codemap`";
  let markets = [];
  try {
    markets = JSON.parse(run(claude, ["plugin", "marketplace", "list", "--json"]));
  } catch {
    // older CLI: fall through and try to add
  }
  const list = Array.isArray(markets) ? markets : (markets.marketplaces ?? []);
  const existing = list.find((m) => m.name === MARKETPLACE);
  const sourcePath = existing && (existing.path ?? existing.source?.path ?? existing.installLocation);
  if (existing && sourcePath && resolve(sourcePath) !== resolve(paths.marketplace)) {
    return `skipped: the "${MARKETPLACE}" marketplace points at ${sourcePath} (a dev checkout?), not ${paths.marketplace}`;
  }
  try {
    if (existing) run(claude, ["plugin", "marketplace", "update", MARKETPLACE]);
    else run(claude, ["plugin", "marketplace", "add", paths.marketplace]);
    const installed = spawnSync(claude, ["plugin", "update", PLUGIN], { encoding: "utf8" });
    if (installed.status !== 0) run(claude, ["plugin", "install", PLUGIN]);
    return "updated (restart Claude Code sessions to use it)";
  } catch (e) {
    return `failed: ${e.message}`;
  }
}

// ---------------------------------------------------------------- commands

function status() {
  return readJson(paths.install) ?? { source: "none" };
}

function due() {
  const last = readJson(paths.checked)?.at ?? 0;
  return Date.now() - last >= INTERVAL_MS;
}

function update() {
  const current = status();
  if (current.source === "local") return { action: "skipped", reason: "local dev install (pnpm install:local)", current: current.version };
  if (flags.has("--if-due") && !due()) return { action: "skipped", reason: "checked recently", current: current.version };
  return withLock(() => {
    const latest = latestRelease();
    writeJson(paths.checked, { at: Date.now(), latest: latest.version });
    if (!newer(latest.version, current.version)) return { action: "none", current: current.version, latest: latest.version };
    const dl = mkdtempSync(join(tmpdir(), "codemap-dl-"));
    try {
      const result = installPackage(latest.fetch(dl));
      writeJson(paths.notice, { from: current.version ?? null, to: result.version, at: new Date().toISOString(), shown: [] });
      return { action: "updated", from: current.version ?? null, to: result.version, plugin: result.plugin };
    } finally {
      rmSync(dl, { recursive: true, force: true });
    }
  });
}

function main() {
  const [cmd = "status", arg] = positional;
  switch (cmd) {
    case "install": {
      if (!arg) throw new Error("usage: update.mjs install <package.tar.gz>");
      const r = withLock(() => installPackage(resolve(arg)));
      writeJson(paths.checked, { at: Date.now(), latest: r.version });
      if (json) console.log(JSON.stringify({ action: "installed", ...r }));
      else {
        console.log(`Installed Codemap ${r.version} into ${HOME}`);
        console.log(`  CLI     ${join(HOME, "bin", "codemap")}`);
        console.log(`  editor  ${join(HOME, "editor", "Codemap.app")}`);
        console.log(`  plugin  ${r.plugin}`);
      }
      return 0;
    }
    case "update": {
      const r = update();
      if (json) console.log(JSON.stringify(r));
      else if (r.action === "updated") log(`Updated Codemap ${r.from ?? "(none)"} → ${r.to}. Plugin: ${r.plugin}`);
      else if (r.action === "none") log(`Codemap ${r.current} is up to date.`);
      else log(`Update skipped: ${r.reason}.`);
      return 0;
    }
    case "check": {
      const current = status();
      const latest = latestRelease().version;
      writeJson(paths.checked, { at: Date.now(), latest });
      const r = { current: current.version ?? null, source: current.source, latest, available: newer(latest, current.version) };
      if (json) console.log(JSON.stringify(r));
      else console.log(`installed ${r.current ?? "none"} (${r.source}), latest ${latest}${r.available ? " — run `codemap update`" : ""}`);
      return 0;
    }
    case "status": {
      const s = status();
      console.log(json ? JSON.stringify(s) : `${s.source === "none" ? "not installed" : `${s.version} (${s.source})`} in ${HOME}`);
      return 0;
    }
    default:
      console.error(`unknown command ${cmd}`);
      return 2;
  }
}

try {
  process.exitCode = main();
} catch (e) {
  if (json) console.log(JSON.stringify({ action: "error", error: e.message, busy: Boolean(e.busy) }));
  else if (!quiet) console.error(`codemap update: ${e.message}`);
  process.exitCode = e.busy ? 0 : 1;
}
