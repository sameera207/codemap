#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { boxBrief, fileBrief, findBox, loadBriefInput, systemBrief } from "./brief.js";
import { loadChart } from "./chart.js";
import { CONFIG_FILE, findRepoRoot, loadConfig, STATE_DIR } from "./config.js";
import { changedFiles, toPosix } from "./files.js";
import { resolvePilot } from "./pilots.js";
import { renderChart, writeRendered } from "./render.js";
import { analyze, whichBox, type Analysis } from "./soundings.js";
import type { Finding } from "./types.js";
import { VERSION } from "./version.js";

const HELP = `portolan ${VERSION} — chart your codebase

Usage: portolan <command> [options]

Commands:
  check              Run soundings (exit 1 on errors)
    --changed          only files changed vs HEAD (plus untracked)
    --files <f...>     only these files
    --strict           warnings fail too (except boxes with dragons)
    --format text|json
  render             Regenerate every Mermaid block
    --check            don't write; exit 1 if anything is out of date
  which <file>       Print the box that owns a file
  chart              Print the full analysis as JSON (chart, ownership, edges, findings)
  brief [box]        Print the chart as markdown for planners and agents: a map of every box,
                     or one box's goal, location, ports, dependencies and rules (ID or label)
    --out <file>       write it to a file instead
    --list             list boxes (id, label, status); with --format json for scripts
    --file <path>      a short card for a file: its box, what it may depend on, who uses it
                       (or, if no box covers it, where each box's code lives); --format json
  pilots             Show configured pilots and where they resolve
  init               Create .portolan/config.yaml and docs/arch/system.md
  open               Launch the editor for this repo

Options:
  --repo <dir>       Repo root (default: nearest directory with .portolan/)
`;

interface Args {
  command?: string;
  positional: string[];
  flags: Map<string, string[]>;
}

const VALUE_FLAGS = new Set(["repo", "format", "out", "file"]);

/** `--name`, `--name value`, `--name=value`; `--files` takes every value up to the next flag. */
function parseArgs(argv: string[]): Args {
  const args: Args = { positional: [], flags: new Map() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      if (!args.command) args.command = a;
      else args.positional.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = a.slice(2, eq < 0 ? undefined : eq);
    const values = eq < 0 ? [] : [a.slice(eq + 1)];
    if (name === "files") while (argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) values.push(argv[++i]);
    else if (VALUE_FLAGS.has(name) && eq < 0 && argv[i + 1] !== undefined) values.push(argv[++i]);
    args.flags.set(name, values);
  }
  return args;
}

function flag(args: Args, name: string): string | undefined {
  return args.flags.get(name)?.[0];
}

function repoRoot(args: Args): string {
  const explicit = flag(args, "repo");
  const root = explicit ? resolve(explicit) : findRepoRoot();
  if (!root || !existsSync(join(root, STATE_DIR))) {
    console.error(`portolan: not a Portolan repo (no ${STATE_DIR}/ here or above). Run \`portolan init\`.`);
    process.exit(2);
  }
  return root;
}

function toRepoPath(root: string, file: string): string | undefined {
  const rel = toPosix(relative(root, isAbsolute(file) ? file : resolve(file)));
  return rel.startsWith("..") ? undefined : rel;
}

const MAX_PER_CHECK = 15;

function printText(a: Analysis): void {
  const errors = a.findings.filter((f) => f.severity === "error");
  const warnings = a.findings.filter((f) => f.severity === "warning");
  const groups = new Map<string, Finding[]>();
  for (const f of [...errors, ...warnings]) {
    const key = `${f.severity} ${f.check}`;
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  for (const [key, fs] of groups) {
    const [severity, check] = key.split(" ");
    console.log(`${severity === "error" ? "✖" : "⚠"} ${check} (${fs.length})`);
    for (const f of fs.slice(0, MAX_PER_CHECK)) console.log(`  ${f.message}`);
    if (fs.length > MAX_PER_CHECK) console.log(`  … and ${fs.length - MAX_PER_CHECK} more`);
  }
  const scope = a.scope ? `${a.scope.length} changed file(s)` : `${a.chart.boxes.length} boxes`;
  const verdict = errors.length ? "✖ soundings failed" : "✔ soundings clear";
  console.log(`${verdict}: ${errors.length} error(s), ${warnings.length} warning(s) · ${scope} · ${a.edges.length} references · ${a.durationMs}ms`);
}

async function check(args: Args): Promise<number> {
  const root = repoRoot(args);
  let files: string[] | undefined;
  if (args.flags.has("changed")) files = changedFiles(root);
  if (args.flags.has("files")) {
    files = [...(files ?? []), ...args.flags.get("files")!.map((f) => toRepoPath(root, f)).filter((f): f is string => !!f)];
  }
  if (files && files.length === 0) {
    if (flag(args, "format") === "json") console.log(JSON.stringify({ ok: true, findings: [], scope: [] }));
    else console.log("✔ soundings clear: nothing changed");
    return 0;
  }
  const a = await analyze(root, { files, strict: args.flags.has("strict") || undefined });
  const ok = !a.findings.some((f) => f.severity === "error");
  if (flag(args, "format") === "json") {
    console.log(JSON.stringify({ ok, findings: a.findings, scope: a.scope, observed: a.observed, durationMs: a.durationMs }, null, 2));
  } else printText(a);
  return ok ? 0 : 1;
}

function render(args: Args): number {
  const root = repoRoot(args);
  const config = loadConfig(root);
  const { chart, findings } = loadChart(root, config.chartRoot);
  for (const f of findings.filter((f) => f.severity === "error")) console.error(`✖ ${f.check}: ${f.file ?? ""} ${f.message}`);
  const rendered = renderChart(root, chart);
  if (args.flags.has("check")) {
    const stale = rendered.filter((r) => r.before !== r.after);
    for (const r of stale) console.log(`out of date: ${r.file}`);
    if (!stale.length) console.log("✔ Mermaid up to date");
    return stale.length ? 1 : 0;
  }
  const changed = writeRendered(root, rendered);
  for (const f of changed) console.log(`rendered ${f}`);
  if (!changed.length) console.log("✔ Mermaid up to date");
  return 0;
}

async function which(args: Args): Promise<number> {
  const root = repoRoot(args);
  const file = args.positional[0] ? toRepoPath(root, args.positional[0]) : undefined;
  if (!file) {
    console.error("usage: portolan which <file>");
    return 2;
  }
  const config = loadConfig(root);
  const { chart } = loadChart(root, config.chartRoot);
  const { resolveOwnership } = await import("./ownership.js");
  const { owner } = resolveOwnership(chart, [file], config);
  const box = owner.get(file);
  console.log(box ?? "(uncharted)");
  return box ? 0 : 1;
}

async function chart(args: Args): Promise<number> {
  const a = await analyze(repoRoot(args));
  console.log(JSON.stringify(a, null, 2));
  return 0;
}

function pilots(args: Args): number {
  const root = repoRoot(args);
  const config = loadConfig(root);
  if (!config.pilots.length) console.log("no pilots configured");
  for (const ref of config.pilots) {
    const r = resolvePilot(root, ref);
    const name = `${ref.name}${ref.range ? `@${ref.range}` : ""}`;
    console.log(r ? `${name} → ${r.command.join(" ")} (${r.source})` : `${name} → not installed`);
  }
  return 0;
}

function init(args: Args): number {
  const root = resolve(flag(args, "repo") ?? ".");
  const configPath = join(root, CONFIG_FILE);
  if (!existsSync(configPath)) {
    mkdirSync(join(root, STATE_DIR), { recursive: true });
    const pilots = existsSync(join(root, "package.json")) ? ["node@^0.1"] : [];
    writeFileSync(
      configPath,
      `portolan: 1\nchart_root: docs/arch\npilots:\n${pilots.map((p) => `  - ${p}\n`).join("") || "  []\n"}strict: false\n`,
    );
    console.log(`created ${CONFIG_FILE}`);
  }
  const gitignore = join(root, ".gitignore");
  const ignoreLine = `${STATE_DIR}/pending/`;
  const current = existsSync(gitignore) ? readFileSync(gitignore, "utf8") : "";
  if (!current.split("\n").includes(ignoreLine)) {
    writeFileSync(gitignore, `${current}${current && !current.endsWith("\n") ? "\n" : ""}${ignoreLine}\n`);
  }
  const config = loadConfig(root);
  const changed = writeRendered(root, renderChart(root, loadChart(root, config.chartRoot).chart));
  for (const f of changed) console.log(`rendered ${f}`);
  return 0;
}

/** Where `install:local` recorded the editor checkout. */
function editorDir(): string | undefined {
  if (process.env.PORTOLAN_EDITOR) return process.env.PORTOLAN_EDITOR;
  const home = process.env.PORTOLAN_HOME ?? join(homedir(), ".portolan");
  const pointer = join(home, "editor-path");
  return existsSync(pointer) ? readFileSync(pointer, "utf8").trim() : undefined;
}

function open(args: Args): number {
  const root = repoRoot(args);
  const dir = editorDir();
  const electron = dir && join(dir, "node_modules", ".bin", "electron");
  if (!dir || !electron || !existsSync(electron)) {
    console.error("portolan: editor not installed. Run `pnpm install:local` in the Portolan checkout, or set PORTOLAN_EDITOR.");
    return 2;
  }
  const child = spawn(electron, [dir, "--repo", root], { detached: true, stdio: "ignore" });
  child.unref();
  console.log(`opened editor for ${root}`);
  return 0;
}

async function brief(args: Args): Promise<number> {
  const root = repoRoot(args);
  const input = loadBriefInput(root);
  const file = flag(args, "file");
  if (file) {
    const rel = toPosix(relative(root, isAbsolute(file) ? file : resolve(process.cwd(), file)));
    const card = rel.startsWith("..") ? undefined : fileBrief(input, loadConfig(root), rel);
    if (flag(args, "format") === "json") console.log(JSON.stringify(card ?? null));
    else if (card) process.stdout.write(card.text);
    return 0;
  }
  if (args.flags.has("list")) {
    const boxes = input.chart.boxes.map((b) => ({ id: b.id, label: b.label, ...(b.status ? { status: b.status } : {}) }));
    if (flag(args, "format") === "json") console.log(JSON.stringify(boxes));
    else for (const b of boxes) console.log(`${b.id}\t${b.label}${b.status ? `\t${b.status}` : ""}`);
    return 0;
  }
  const ref = args.positional[0];
  let text: string;
  if (ref) {
    const box = findBox(input.chart, ref);
    if (!box) {
      console.error(`portolan: no box ${ref}. Boxes: ${input.chart.boxes.map((b) => b.id).join(", ")}`);
      return 2;
    }
    text = boxBrief(input, box.id);
  } else text = systemBrief(input);
  const out = flag(args, "out");
  if (out) {
    const path = isAbsolute(out) ? out : resolve(process.cwd(), out);
    writeFileSync(path, text);
    console.log(`wrote ${path}`);
  } else process.stdout.write(text);
  return 0;
}

async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  if (args.flags.has("version")) {
    console.log(VERSION);
    return 0;
  }
  switch (args.command) {
    case "check":
      return check(args);
    case "render":
      return render(args);
    case "which":
      return which(args);
    case "chart":
      return chart(args);
    case "brief":
      return brief(args);
    case "pilots":
      return pilots(args);
    case "init":
      return init(args);
    case "open":
      return open(args);
    case undefined:
    case "help":
      console.log(HELP);
      return 0;
    default:
      console.error(`portolan: unknown command ${args.command}\n\n${HELP}`);
      return 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: Error) => {
    console.error(`portolan: ${e.message}`);
    process.exit(2);
  },
);
