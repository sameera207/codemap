#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { changeBrief, changeExport, componentBrief, fileBrief, findComponent, loadBriefInput, systemBrief } from "./brief.js";
import { changeGoals } from "./change.js";
import { createChange, editNote, finishChange, updateChange, type NoteEdit } from "./edit.js";
import { loadMap } from "./map.js";
import { CONFIG_FILE, EDITOR_FOCUS_FILE, EDITOR_PID_FILE, findRepoRoot, loadConfig, STATE_DIR } from "./config.js";
import { changedFiles, toPosix } from "./files.js";
import { resolveAdapter } from "./adapters.js";
import { renderMap, writeRendered } from "./render.js";
import { LOCAL_FILE, ensureIgnored } from "./codebases.js";
import { analyze, whichComponent, type Analysis } from "./analyze.js";
import type { ChangeNoteKind, Finding } from "./types.js";
import { VERSION } from "./version.js";

const HELP = `codemap ${VERSION} — map your codebase

Usage: codemap <command> [options]

Commands:
  check              Run checks (exit 1 on errors)
    --changed          only files changed vs HEAD (plus untracked)
    --files <f...>     only these files
    --strict           warnings fail too (except components with dragons)
    --format text|json
  render             Regenerate every Mermaid block
    --check            don't write; exit 1 if anything is out of date
  which <file>       Print the component that owns a file
  map                Print the full analysis as JSON (map, ownership, edges, findings)
  brief [component]        Print the map as markdown for planners and agents: a map of every component,
                     or one component's goal, location, ports, dependencies and rules (ID or label);
                     \`<component>#<goal>\` focuses on building that open goal
    --out <file>       write it to a file instead
    --list             list components (id, label, status; goals in JSON); with --format json for scripts
    --file <path>      a short card for a file: its component, what it may depend on, who uses it
                       (or, if no component covers it, where each component's code lives); --format json
    --change <id>      a change's whole design: its diagram and every goal with what it needs,
                       self-contained (for a planner to slice, or an agent with no other context);
                       --format json
  change             Changes: designs spanning components, from design until their last goal is built
    list               list changes (id, title, goals); --format json
    new <id> --title <title> [--body-file <file>] [--source <url or path>]
                       create docs/arch/changes/<id>.md (the body: any markdown, e.g. another workflow's
                       output; the source: the spec, epic or proposal it came from)
    set <id> [--title <title>] [--source <url or path>]
                       rename it, or set where it came from (empty --source removes it)
    note <id> add --kind context|question|review --text <text> [--about <component>[,<component>]]
                       add a note the engineer sees in the editor: a fact or constraint, a question,
                       or a review finding; prints its ID
    note <id> answer <note> --text <text>
                       answer a question (resolves it; empty text reopens it)
    note <id> resolve|reopen|remove <note>
    note <id> clear --kind <kind>
                       remove every note of a kind (e.g. the last review, before reviewing again)
    done <id>          delete a change once no goals are left
  adapters           Show configured adapters and where they resolve
  init               Create .codemap/config.yaml and docs/arch/system.md
  open               Launch the editor for this repo (or bring it forward if it's open)
    --change <id>      open on a change, with its notes and goals
  update             Install the latest Codemap release if it's newer (CLI, editor, plugin)
    --check            only report the installed and latest versions

Options:
  --repo <dir>       Repo root (default: nearest directory with .codemap/)
`;

interface Args {
  command?: string;
  positional: string[];
  flags: Map<string, string[]>;
}

const VALUE_FLAGS = new Set(["repo", "format", "out", "file", "change", "title", "body-file", "source", "kind", "text", "about"]);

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
    console.error(`codemap: not a Codemap repo (no ${STATE_DIR}/ here or above). Run \`codemap init\`.`);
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
  const scope = a.scope ? `${a.scope.length} changed file(s)` : `${a.map.components.length} components`;
  const verdict = errors.length ? "✖ checks failed" : "✔ checks clear";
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
    else console.log("✔ checks clear: nothing changed");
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
  const { map, findings } = loadMap(root, config.mapRoot);
  for (const f of findings.filter((f) => f.severity === "error")) console.error(`✖ ${f.check}: ${f.file ?? ""} ${f.message}`);
  const rendered = renderMap(root, map);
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
    console.error("usage: codemap which <file>");
    return 2;
  }
  const config = loadConfig(root);
  const { map } = loadMap(root, config.mapRoot);
  const { resolveOwnership } = await import("./ownership.js");
  const { owner } = resolveOwnership(map, [file], config);
  const component = owner.get(file);
  console.log(component ?? "(unmapped)");
  return component ? 0 : 1;
}

async function map(args: Args): Promise<number> {
  const a = await analyze(repoRoot(args));
  console.log(JSON.stringify(a, null, 2));
  return 0;
}

function adapters(args: Args): number {
  const root = repoRoot(args);
  const config = loadConfig(root);
  if (!config.adapters.length) console.log("no adapters configured");
  for (const ref of config.adapters) {
    const r = resolveAdapter(root, ref);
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
    const adapters = existsSync(join(root, "package.json")) ? ["node@^0.1"] : [];
    writeFileSync(
      configPath,
      `codemap: 1\nmap_root: docs/arch\nadapters:\n${adapters.map((p) => `  - ${p}\n`).join("") || "  []\n"}strict: false\n`,
    );
    console.log(`created ${CONFIG_FILE}`);
  }
  // Pending handoffs and per-machine codebase paths stay out of git.
  ensureIgnored(root, `${STATE_DIR}/pending/`);
  ensureIgnored(root, LOCAL_FILE);
  const config = loadConfig(root);
  const changed = writeRendered(root, renderMap(root, loadMap(root, config.mapRoot).map));
  for (const f of changed) console.log(`rendered ${f}`);
  return 0;
}

function codemapHome(): string {
  return process.env.CODEMAP_HOME ?? join(homedir(), ".codemap");
}

/**
 * How to launch the editor: CODEMAP_EDITOR (an app or a checkout), else the checkout
 * `install:local` recorded, else the app a release installed (~/.codemap/editor/Codemap.app).
 */
function editorCommand(root: string): { cmd: string; args: string[] } | undefined {
  const pointer = join(codemapHome(), "editor-path");
  const candidates = [
    process.env.CODEMAP_EDITOR,
    existsSync(pointer) ? readFileSync(pointer, "utf8").trim() : undefined,
    join(codemapHome(), "editor", "Codemap.app"),
  ];
  for (const dir of candidates) {
    if (!dir) continue;
    if (dir.endsWith(".app")) {
      const exe = join(dir, "Contents", "MacOS", "Codemap");
      if (existsSync(exe)) return { cmd: exe, args: ["--repo", root] };
      continue;
    }
    const electron = join(dir, "node_modules", ".bin", "electron");
    if (existsSync(electron)) return { cmd: electron, args: [dir, "--repo", root] };
  }
  return undefined;
}

function open(args: Args): number {
  const root = repoRoot(args);
  const changeId = flag(args, "change");
  if (changeId) {
    const { map } = loadMap(root, loadConfig(root).mapRoot);
    if (!map.changes.some((c) => c.id === changeId)) {
      console.error(`codemap: no change ${changeId}${map.changes.length ? `. Changes: ${map.changes.map((c) => c.id).join(", ")}` : ""}`);
      return 2;
    }
  }
  // An editor already open on this repo picks up a focus request instead of a second window starting.
  if (editorRunning(root)) {
    writePending(root, EDITOR_FOCUS_FILE, { change: changeId ?? null });
    console.log(`brought the editor forward for ${root}${changeId ? ` on change ${changeId}` : ""}`);
    return 0;
  }
  const editor = editorCommand(root);
  if (!editor) {
    console.error(
      "codemap: editor not installed. Install a release (see docs/releasing.md), run `pnpm install:local` in the Codemap checkout, or set CODEMAP_EDITOR.",
    );
    return 2;
  }
  const child = spawn(editor.cmd, [...editor.args, ...(changeId ? ["--change", changeId] : [])], { detached: true, stdio: "ignore" });
  child.unref();
  console.log(`opened editor for ${root}${changeId ? ` on change ${changeId}` : ""}`);
  return 0;
}

/** Whether an editor process for this repo is alive (from the pid file it writes). */
function editorRunning(root: string): boolean {
  try {
    const { pid } = JSON.parse(readFileSync(join(root, EDITOR_PID_FILE), "utf8")) as { pid?: number };
    if (typeof pid !== "number") return false;
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function writePending(root: string, file: string, data: unknown): void {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), JSON.stringify(data));
}

/** Hand off to the updater a release installed (~/.codemap/update.mjs). */
function update(args: Args): number {
  const updater = join(codemapHome(), "update.mjs");
  if (!existsSync(updater)) {
    console.error("codemap: no release install to update (this CLI came from `pnpm install:local` or a checkout).");
    return 2;
  }
  const r = spawnSync(process.execPath, [updater, args.flags.has("check") ? "check" : "update"], { stdio: "inherit" });
  return r.status ?? 1;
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
  const changeId = flag(args, "change");
  if (changeId !== undefined) {
    try {
      const text = flag(args, "format") === "json" ? JSON.stringify(changeExport(input, changeId), null, 2) + "\n" : changeBrief(input, changeId);
      const out = flag(args, "out");
      if (out) {
        const path = isAbsolute(out) ? out : resolve(process.cwd(), out);
        writeFileSync(path, text);
        console.log(`wrote ${path}`);
      } else process.stdout.write(text);
      return 0;
    } catch (e) {
      console.error(`codemap: ${(e as Error).message}`);
      return 2;
    }
  }
  if (args.flags.has("list")) {
    // A planned component's goal says what work it's for, so a request can be matched to it before any code exists.
    const components = input.map.components.map((b) => ({
      id: b.id,
      label: b.label,
      ...(b.status ? { status: b.status } : {}),
      ...(b.status === "planned" && b.goal ? { goal: b.goal } : {}),
      ...(b.goals?.length ? { goals: b.goals } : {}),
      ...(b.change ? { change: b.change } : {}),
    }));
    if (flag(args, "format") === "json") console.log(JSON.stringify(components));
    else for (const b of components) console.log(`${b.id}\t${b.label}${b.status ? `\t${b.status}` : ""}`);
    return 0;
  }
  const ref = args.positional[0];
  let text: string;
  if (ref) {
    // `<component>#<goal>`: the brief for building that open goal.
    const hash = ref.lastIndexOf("#");
    const name = hash < 0 ? ref : ref.slice(0, hash);
    const goal = hash < 0 ? undefined : ref.slice(hash + 1);
    const component = findComponent(input.map, name);
    if (!component) {
      console.error(`codemap: no component ${name}. Components: ${input.map.components.map((b) => b.id).join(", ")}`);
      return 2;
    }
    try {
      text = componentBrief(input, component.id, goal);
    } catch (e) {
      console.error(`codemap: ${(e as Error).message}`);
      return 2;
    }
  } else text = systemBrief(input);
  const out = flag(args, "out");
  if (out) {
    const path = isAbsolute(out) ? out : resolve(process.cwd(), out);
    writeFileSync(path, text);
    console.log(`wrote ${path}`);
  } else process.stdout.write(text);
  return 0;
}

/** `codemap change note <id> add|answer|resolve|reopen|remove|clear …` */
function changeNote(root: string, id: string, args: Args): number {
  const [, , action, note] = args.positional;
  const text = flag(args, "text");
  const kind = flag(args, "kind") as ChangeNoteKind | undefined;
  let edit: NoteEdit;
  if (action === "add") {
    if (!kind || text === undefined) {
      console.error("codemap: usage: codemap change note <id> add --kind context|question|review --text <text> [--about <component>[,…]]");
      return 2;
    }
    const about = flag(args, "about")?.split(",").map((a) => a.trim()).filter(Boolean);
    edit = { add: { kind, text, ...(about?.length ? { about } : {}) } };
  } else if (action === "clear") {
    if (!kind) {
      console.error("codemap: usage: codemap change note <id> clear --kind <kind>");
      return 2;
    }
    edit = { clear: kind };
  } else if (action && ["answer", "resolve", "reopen", "remove"].includes(action)) {
    if (!note || (action === "answer" && text === undefined)) {
      console.error(`codemap: usage: codemap change note <id> ${action} <note>${action === "answer" ? " --text <text>" : ""}`);
      return 2;
    }
    edit = action === "answer" ? { answer: note, text: text! } : action === "remove" ? { remove: note } : { resolve: note, resolved: action === "resolve" };
  } else {
    console.error("codemap: usage: codemap change note <id> add|answer|resolve|reopen|remove|clear …");
    return 2;
  }
  const r = editNote(root, id, edit);
  if (action === "add" && r.id) console.log(r.id);
  else for (const f of r.files) console.log(`wrote ${f}`);
  return 0;
}

function change(args: Args): number {
  const root = repoRoot(args);
  const [sub, id] = args.positional;
  try {
    if (sub === "list" || sub === undefined) {
      const { map } = loadMap(root, loadConfig(root).mapRoot);
      const rows = map.changes.map((c) => ({ id: c.id, title: c.title, file: c.file, goals: changeGoals(map, c.id).map((s) => s.ref) }));
      if (flag(args, "format") === "json") console.log(JSON.stringify(rows));
      else if (!rows.length) console.log("no changes");
      else for (const r of rows) console.log(`${r.id}\t${r.title}\t${r.goals.length} goal${r.goals.length === 1 ? "" : "s"}`);
      return 0;
    }
    if (!id) {
      console.error(`codemap: usage: codemap change ${sub} <id>`);
      return 2;
    }
    let files: string[];
    if (sub === "new") {
      const title = flag(args, "title");
      if (!title) {
        console.error("codemap: --title is required");
        return 2;
      }
      const bodyFile = flag(args, "body-file");
      const source = flag(args, "source");
      files = createChange(root, { id, title, ...(bodyFile ? { body: readFileSync(resolve(process.cwd(), bodyFile), "utf8") } : {}), ...(source ? { source } : {}) });
    } else if (sub === "set") {
      const title = flag(args, "title");
      const source = flag(args, "source");
      if (title === undefined && source === undefined) {
        console.error("codemap: give --title and/or --source");
        return 2;
      }
      files = updateChange(root, id, { ...(title !== undefined ? { title } : {}), ...(source !== undefined ? { source } : {}) });
    } else if (sub === "note") {
      return changeNote(root, id, args);
    } else if (sub === "done") {
      files = finishChange(root, id);
    } else {
      console.error(`codemap: unknown change command ${sub}; use list, new, set, note or done`);
      return 2;
    }
    for (const f of files) console.log(`${sub === "done" ? "removed" : "wrote"} ${f}`);
    return 0;
  } catch (e) {
    console.error(`codemap: ${(e as Error).message}`);
    return 2;
  }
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
    case "map":
      return map(args);
    case "change":
      return change(args);
    case "brief":
      return brief(args);
    case "adapters":
      return adapters(args);
    case "init":
      return init(args);
    case "open":
      return open(args);
    case "update":
      return update(args);
    case undefined:
    case "help":
      console.log(HELP);
      return 0;
    default:
      console.error(`codemap: unknown command ${args.command}\n\n${HELP}`);
      return 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: Error) => {
    console.error(`codemap: ${e.message}`);
    process.exit(2);
  },
);
