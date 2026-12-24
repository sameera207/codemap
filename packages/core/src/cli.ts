#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { containerSkeleton } from "./containers.js";
import { changeBrief, changeDoc, changeExport, componentBrief, containerBrief, fileBrief, findComponent, findContainer, loadBriefInput, systemBrief } from "./brief.js";
import { changeGoals, designSnapshot, designSummary, type DesignSnapshot } from "./change.js";
import { createChange, editNote, finishChange, updateChange, writeGrouping, type NoteEdit } from "./edit.js";
import { loadMap } from "./map.js";
import { CONFIG_FILE, EDITOR_DESCRIBE_FILE, EDITOR_DESCRIBED_FILE, EDITOR_DONE_FILE, EDITOR_FOCUS_FILE, EDITOR_PID_FILE, EDITOR_WAITING_FILE, findRepoRoot, hasStateDir, loadConfig, parseAdapterRef, STATE_DIR } from "./config.js";
import { BaseRefError, changedFiles, toPosix } from "./files.js";
import { markBuilt, NotBuiltError, NotesChoiceError } from "./built.js";
import { CHECKS, checkChanged, checkPlanArchitecture, checkTaskComponents, describeWhen, loadWorkflow, promptEvents, runSteps, workflowHook, type CheckName, type CheckResult, type HookMode, type WorkflowEvent } from "./workflow.js";
import { resolveAdapter } from "./adapters.js";
import { installAdapters } from "./install.js";
import { renderMap, writeRendered } from "./render.js";
import { initMap, remoteTarget } from "./codebases.js";
import { approveUse } from "./crossrepo.js";
import { setChangeRepo } from "./edit.js";
import { guessMine, prStatus } from "./github.js";
import { moveToRepo, planMove } from "./migrate.js";
import { assembleWorkspace, createWorkspace, fetchWorkspace, linkPlannedRepo, listWorkspaces, readWorkspace, removeWorkspaceRepo, saveWorkspaceRepo, workspacesForRepo, WORKSPACE_FILE, type AssembledRepo } from "./workspace.js";
import { analyze, whichComponent, type Analysis } from "./analyze.js";
import { componentStructure, FOLDER_VIEW_OVER, folderView, groupingBrief, groupingClean, structureBrief, tryGrouping, type GroupSpec } from "./structure.js";
import type { ChangeNoteKind, Finding } from "./types.js";
import { VERSION } from "./version.js";

const HELP = `codemap ${VERSION} — map your codebase

Usage: codemap <command> [options]

Commands:
  check              Run checks (exit 1 on errors)
    --changed          only files changed vs HEAD (plus untracked)
    --base <ref>       with --changed: also every file changed since the branch left <ref> (for CI,
                       e.g. --base origin/main)
    --files <f...>     only these files
    --strict           warnings fail too (except components with dragons); for lines to another repo,
                       a breaking change or a removed port fails, an unreadable map stays a warning
    --fetch            fetch the maps of other repos this one links to first (their default branch)
    --format text|json
  approve <codebase>:<Port>
                     Record another repo's port as it is now, for the lines to it: after it changed (once
                     this repo is adapted), when a planned link's port is built, or to follow it if it moved
    --fetch            fetch that repo's map first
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
                       --format json, or --format doc: the Architecture section for a plan (a link
                       to the live design, its diagram and an impact table, stamped with the commit)
    --internal         inside one component: how its files reference each other today, hubs, loops,
                       entry points and tests (runs the adapters); --format json
    --depth <n|files>  with --internal: roll files up into the folders n levels below the folder they
                       share (by default past 60 code files, at 1), or list every file
    --grouping <file>  with --internal: try nested components from a JSON file
                       ([{ id, label, description?, covers }]): the files each takes, what stays,
                       overlaps, and the lines the code needs; exit 1 unless it writes cleanly
    --write            with --grouping: write the nested components and their lines if it's clean
                       (--description <text> fills in the component's own description)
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
    summary <id>       what changed in its design since Claude started waiting on it (after a wait that
                       was stopped, e.g. timed out); clears the wait
    link <id> <codebase> [--pr <url>] [--first]
                       record another repo the change spans (each has its own change file and goals),
                       its PR, and --first when that repo's part goes first (it provides what this uses)
    unlink <id> <codebase>
    repos <id>         the other repos it spans, with each PR's state (GitHub, via gh); --format json
    done <id>          delete a change once no goals are left
  mark-built <ref>   Mark a planned component (<component>) or an open goal (<component>#<goal>) built,
                     once its files pass checks; closes its change if that was the last goal
    --force            even if its files have check errors, or the code still uses a line the goal removes
    --keep-change      keep the change file when its last goal is built
    --fold-notes       a goal line that merges into a line that already works adds its note to that line's
    --keep-notes       ... or leaves that line's note as it is (one is required when such a line has a note)
  workflow           Workflow steps (\`workflow:\` and \`presets:\` in .codemap/config.yaml): when Codemap
                     tells Claude what, and what it checks
    list               each step: when it runs, what Claude is told, what's checked; --format json
    try                what Claude would receive at a step, and the checks' results now:
                       --skill <name> [--args <text>] | --file <path> | --command <cmd> |
                       --prompt <text> | --stop
    check <check>      run one check: changed [--base <ref>], plan-architecture --file <plan>,
                       task-components --file <tasks>; exit 1 if it fails; --format json
    hook <mode>        for the Claude Code plugin: read hook input on stdin, print the hook's output
                       (prompt, pre, post, stop)
  adapters           Show configured adapters and where they resolve
    install [<name>[@<range>]...]
                       download the adapters in .codemap/config.yaml, or the ones named, into
                       ~/.codemap/adapters (the newest version allowed; run it again to upgrade)
  init               Create .codemap/config.yaml and docs/arch/system.md
  open [id]          Launch the editor for this repo (or bring it forward if it's open), on a container or component
    --level 2          open on the containers view
    --change <id>      open on a change, with its notes and goals
    --describe <component>
                       open the Describe dialog for a component: group its files into nested
                       components, with the lines the code needs; --grouping <file> loads a proposal
                       (as for brief --internal), --description <text> a description for the component
    --wait             with --change: keep running until the engineer clicks Done or closes the
                       editor, then print what changed in the design (for Claude to review);
                       with --describe: until the grouping is written or dismissed, then print what was written
  workspace          Workspaces: several repos shown together, each with its own map (a folder outside
                     any repo, listing them; --workspace <dir>, else the one this repo is in)
    list               workspaces on this machine (* = this repo is in it)
    status             its repos: checked out, fetched, planned…, the version shown, whose; --format json
    create <dir> [--name <name>]
                       make one (this repo goes in it, as yours)
    add <id> [--name <n>] [--url <git url>] [--path <checkout>] [--not-yet] [--mine yes|no]
                       add or update a repo: a URL (any git host), a checkout, both, or one to come
    remove <id>        take a repo out (its own map is untouched)
    fetch [id...]      fetch the map files of repos that aren't checked out (their default branch)
    mine <id> yes|no|unset
                       whether it's your repo (for another team's, work is handed over as a goal)
    owners <id>        suggest whose it is from its CODEOWNERS (and gh, to know who you are)
    link <id> --path <dir> [--url <git url>]
                       link a planned repo: its planned components move into that repo's map
  move-to-repo <codebase>
                     Move the components this map keeps for another codebase into its own map, checked
                     out here; lines are re-pointed both ways (--dry-run: just say what would happen)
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

const VALUE_FLAGS = new Set(["select", "repo", "format", "out", "file", "change", "title", "body-file", "source", "kind", "text", "about", "grouping", "describe", "description", "depth", "base", "skill", "args", "command", "prompt", "level", "link", "workspace", "name", "url", "path", "pr", "mine"]);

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
  if (!root || !hasStateDir(root)) {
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
  if (args.flags.has("changed")) files = changedFiles(root, flag(args, "base"));
  if (args.flags.has("files")) {
    files = [...(files ?? []), ...args.flags.get("files")!.map((f) => toRepoPath(root, f)).filter((f): f is string => !!f)];
  }
  if (files && files.length === 0) {
    if (flag(args, "format") === "json") console.log(JSON.stringify({ ok: true, findings: [], scope: [] }));
    else console.log("✔ checks clear: nothing changed");
    return 0;
  }
  // With --base (CI), the code is taken as built; without it, these are edits in progress.
  const unbuilt = files !== undefined && !flag(args, "base");
  const a = await analyze(root, { files, strict: args.flags.has("strict") || undefined, fetch: args.flags.has("fetch"), unbuilt });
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

async function installCommand(args: Args, names: string[]): Promise<number> {
  const root = flag(args, "repo") ? repoRoot(args) : findRepoRoot();
  const configured = root ? loadConfig(root).adapters : [];
  if (!names.length && !root) {
    console.error("codemap: not in a Codemap repo; name the adapters to install, like `codemap adapters install node`");
    return 2;
  }
  // One named without a range follows the repo's.
  const refs = names.length
    ? names.map((n) => configured.find((c) => c.name === n && !c.command) ?? parseAdapterRef(n))
    : configured.filter((c) => !c.command);
  if (!refs.length) {
    console.log("nothing to install: no adapters in .codemap/config.yaml, or only ones with their own command");
    return 0;
  }
  try {
    const results = await installAdapters(refs);
    for (const r of results) {
      if (r.status === "failed") console.error(`✖ ${r.name}: ${r.detail}`);
      else console.log(`✔ ${r.name}@${r.version} ${r.status === "present" ? "is already installed" : `installed in ${r.detail}`}`);
    }
    const unlisted = root ? results.filter((r) => r.status !== "failed" && !configured.some((c) => c.name === r.name)) : [];
    for (const r of unlisted) console.log(`  to use it here, add \`- ${r.name}@^${r.version}\` under adapters: in ${CONFIG_FILE}`);
    return results.some((r) => r.status === "failed") ? 1 : 0;
  } catch (e) {
    console.error(`codemap: ${(e as Error).message}`);
    return 1;
  }
}

async function adapters(args: Args): Promise<number> {
  if (args.positional[0] === "install") return installCommand(args, args.positional.slice(1));
  if (args.positional.length) {
    console.error("usage: codemap adapters [install [<name>[@<range>]...]]");
    return 2;
  }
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
  for (const f of initMap(root)) console.log(f === CONFIG_FILE ? `created ${f}` : `rendered ${f}`);
  const missing = loadConfig(root).adapters.filter((ref) => !resolveAdapter(root, ref));
  if (missing.length) console.log(`next: \`codemap adapters install\` (${missing.map((m) => m.name).join(", ")}), so checks can read your code`);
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

async function open(args: Args): Promise<number> {
  const root = repoRoot(args);
  const changeId = flag(args, "change");
  const wait = args.flags.has("wait");
  if (args.flags.has("describe")) {
    if (changeId) {
      console.error("codemap: --describe and --change can't be used together");
      return 2;
    }
    return openDescribe(args, root, wait);
  }
  // `codemap open <id>`: a container opens at L2 with it selected, a component at L3 inside its container; a
  // change ID works like --change.
  let select: string | undefined = args.positional[0];
  let target = changeId;
  if (select) {
    const { map } = loadMap(root, loadConfig(root).mapRoot);
    if (!target && map.changes.some((c) => c.id === select)) {
      target = select;
      select = undefined;
    } else if (!map.components.some((c) => c.id === select)) {
      console.error(`codemap: no component or change ${select}. Components: ${map.components.map((c) => c.id).join(", ")}`);
      return 2;
    }
  }
  // `--level 2`: the containers view.
  const level = flag(args, "level");
  if (level !== undefined && level !== "2") {
    console.error("codemap: --level takes 2 (the containers view); open a component's view with `codemap open <id>`");
    return 2;
  }
  const system = level === "2" && !select && !target;
  // Run from Claude Code with no target: the editor opens on the component that changed last.
  const fromClaude = !select && !target && !system && !!process.env.CLAUDECODE;
  if (wait && !changeId) {
    console.error("codemap: --wait needs --change <id> or --describe <component>");
    return 2;
  }
  if (changeId) {
    const { map } = loadMap(root, loadConfig(root).mapRoot);
    if (!map.changes.some((c) => c.id === changeId)) {
      console.error(`codemap: no change ${changeId}${map.changes.length ? `. Changes: ${map.changes.map((c) => c.id).join(", ")}` : ""}`);
      return 2;
    }
  }
  const before = wait ? designSnapshot(loadMap(root, loadConfig(root).mapRoot).map, changeId!) : undefined;
  if (wait) {
    rmSync(join(root, EDITOR_DONE_FILE), { force: true });
    // The starting snapshot is kept with it, so `codemap change summary` can still report the round if
    // this process is stopped (Claude Code can time out a long wait).
    writePending(root, EDITOR_WAITING_FILE, { change: changeId, pid: process.pid, startedAt: Date.now(), before });
  }
  // An editor already open on this repo picks up a focus request instead of a second window starting.
  if (editorRunning(root)) {
    writePending(root, EDITOR_FOCUS_FILE, { change: target ?? null, ...(select ? { select } : {}), ...(system ? { level: 2 } : {}), ...(fromClaude ? { fromClaude } : {}) });
    if (!wait) {
      console.log(`brought the editor forward for ${root}${target ? ` on change ${target}` : select ? ` on ${select}` : ""}`);
      return 0;
    }
    return waitForDesign(root, changeId!, before!);
  }
  const editor = editorCommand(root);
  if (!editor) {
    console.error(
      "codemap: editor not installed. Install a release (see docs/releasing.md), run `pnpm install:local` in the Codemap checkout, or set CODEMAP_EDITOR.",
    );
    return 2;
  }
  const child = spawn(editor.cmd, [...editor.args, ...(target ? ["--change", target] : []), ...(select ? ["--select", select] : []), ...(system ? ["--level", "2"] : []), ...(fromClaude ? ["--from-claude"] : [])], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
  if (!wait) {
    console.log(`opened editor for ${root}${target ? ` on change ${target}` : select ? ` on ${select}` : ""}`);
    return 0;
  }
  return waitForDesign(root, changeId!, before!);
}

/** Start the editor on this repo, or say it isn't installed. */
function launchEditor(root: string, extra: string[] = []): boolean {
  const editor = editorCommand(root);
  if (!editor) {
    console.error(
      "codemap: editor not installed. Install a release (see docs/releasing.md), run `pnpm install:local` in the Codemap checkout, or set CODEMAP_EDITOR.",
    );
    return false;
  }
  spawn(editor.cmd, [...editor.args, ...extra], { detached: true, stdio: "ignore" }).unref();
  return true;
}

/** A grouping file: `[{ id, label, description?, covers }]`, or `{ groups, description? }`. */
function readGroupingFile(path: string): { groups: GroupSpec[]; description?: string } {
  const parsed = JSON.parse(readFileSync(isAbsolute(path) ? path : resolve(process.cwd(), path), "utf8"));
  const groups = Array.isArray(parsed) ? parsed : parsed?.groups;
  if (!Array.isArray(groups)) throw new Error("expected a list of { id, label, description?, covers }");
  return { groups, ...(typeof parsed?.description === "string" ? { description: parsed.description } : {}) };
}

/**
 * `codemap open --describe <component> [--grouping <file>] [--description <text>] [--wait]`: hand a proposal of
 * nested components to the editor (D18's file bridge). The engineer adjusts it there and writes or dismisses it.
 */
async function openDescribe(args: Args, root: string, wait: boolean): Promise<number> {
  const ref = flag(args, "describe");
  const { map } = loadMap(root, loadConfig(root).mapRoot);
  const component = ref ? findComponent(map, ref) : undefined;
  if (!component) {
    console.error(`codemap: --describe needs a component${ref ? `; no component ${ref}` : ""}. Components: ${map.components.map((b) => b.id).join(", ")}`);
    return 2;
  }
  let proposal: { groups: GroupSpec[]; description?: string } | undefined;
  const grouping = flag(args, "grouping");
  if (grouping) {
    try {
      proposal = readGroupingFile(grouping);
    } catch (e) {
      console.error(`codemap: can't read ${grouping}: ${(e as Error).message}`);
      return 2;
    }
  }
  const description = flag(args, "description") ?? proposal?.description;
  rmSync(join(root, EDITOR_DESCRIBED_FILE), { force: true });
  writePending(root, EDITOR_DESCRIBE_FILE, {
    component: component.id,
    ...(proposal ? { groups: proposal.groups } : {}),
    ...(description ? { description } : {}),
    ...(wait ? { pid: process.pid } : {}),
    at: Date.now(),
  });
  // An editor already open on this repo picks the describe file up itself.
  const running = editorRunning(root);
  if (!running && !launchEditor(root)) {
    rmSync(join(root, EDITOR_DESCRIBE_FILE), { force: true });
    return 2;
  }
  const what = proposal ? `a proposal of ${proposal.groups.length} nested component${proposal.groups.length === 1 ? "" : "s"}` : "the Describe dialog";
  if (!wait) {
    console.log(`${running ? "sent" : "opened the editor with"} ${what} for ${component.id}`);
    return 0;
  }
  return waitForDescribe(root, component.id);
}

interface Described {
  component: string;
  outcome: "written" | "dismissed";
  groups?: { id: string; label: string; description?: string; covers: string[] }[];
  lines?: { from: string; to: string; count?: number }[];
  description?: string;
}

/** What the engineer did with a describe proposal, for Claude to report. */
function describedSummary(d: Described): string {
  if (d.outcome === "dismissed") return `The engineer dismissed the grouping for ${d.component}: nothing was written.\n`;
  const out = [`The engineer wrote ${d.groups?.length ?? 0} nested component${d.groups?.length === 1 ? "" : "s"} in ${d.component}:`, ""];
  for (const g of d.groups ?? []) {
    out.push(`- **${g.label}** \`${g.id}\`${g.description ? ` — ${g.description}` : ""}`, `  covers: ${g.covers.map((c) => `\`${c}\``).join(", ")}`);
  }
  out.push("", "Lines (from the code):");
  if (!d.lines?.length) out.push("- none");
  for (const l of d.lines ?? []) out.push(`- ${l.from} → ${l.to}${l.count ? ` (${l.count} reference${l.count === 1 ? "" : "s"})` : ""}`);
  if (d.description) out.push("", `Description of ${d.component}: ${d.description}`);
  out.push("", "Run `codemap check` to confirm it's clean.");
  return out.join("\n") + "\n";
}

/** Wait until the engineer writes or dismisses the grouping (the editor writes the described file) or closes the editor. */
async function waitForDescribe(root: string, component: string): Promise<number> {
  // Stopped from outside (e.g. a timeout): keep the proposal. The editor sees this process is gone and tells the
  // engineer to type "continue" in Claude Code once they've written or dismissed it.
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(sig, () => process.exit(130));
  console.log(
    `waiting on the grouping for ${component}: write or dismiss it in the editor, or close it.\n` +
      `If this wait stops first, finish in the editor and type "continue" in Claude Code; then run \`codemap brief ${component}\` to see what was written.`,
  );
  let seen = false;
  const started = Date.now();
  for (;;) {
    await sleep(500);
    const path = join(root, EDITOR_DESCRIBED_FILE);
    if (existsSync(path)) {
      let d: Described;
      try {
        d = JSON.parse(readFileSync(path, "utf8")) as Described;
      } catch {
        continue; // half-written: read it next time
      }
      if (d.component !== component) continue;
      rmSync(path, { force: true });
      process.stdout.write(describedSummary(d));
      return 0;
    }
    if (editorRunning(root)) seen = true;
    else if (seen || Date.now() - started > EDITOR_START_MS) {
      rmSync(join(root, EDITOR_DESCRIBE_FILE), { force: true });
      console.log(seen ? `The editor was closed without writing the grouping for ${component}. Nothing was written; continue in chat.` : "codemap: the editor didn't start; continue in chat");
      return seen ? 0 : 2;
    }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** How long a newly started editor has to show up (write its pid file) before the wait gives up. */
const EDITOR_START_MS = 60_000;

/**
 * Wait until the engineer clicks Done on this change (the editor writes the done file) or the editor
 * closes, then print what changed in the design. The waiting file tells the editor to show Done.
 */
async function waitForDesign(root: string, changeId: string, before: DesignSnapshot): Promise<number> {
  const cleanup = () => rmSync(join(root, EDITOR_WAITING_FILE), { force: true });
  // Stopped from outside (e.g. a timeout): keep the waiting file. The editor sees this process is gone
  // and tells the engineer to click Done and type "continue"; `codemap change summary` picks it up from there.
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(sig, () => process.exit(130));
  console.log(
    `waiting for the design of change ${changeId}: click Done in the editor, or close it.\n` +
      `If this wait stops first (long waits can time out), finish the design, click Done, and type "continue" in Claude Code;\n` +
      `then run \`codemap change summary ${changeId}\` for what changed.`,
  );
  let ended: "done" | "closed" | undefined;
  let seen = false;
  const started = Date.now();
  while (!ended) {
    await sleep(500);
    const done = join(root, EDITOR_DONE_FILE);
    if (existsSync(done)) {
      let change: unknown;
      try {
        change = (JSON.parse(readFileSync(done, "utf8")) as { change?: unknown }).change;
      } catch {
        // half-written: read it next time
        continue;
      }
      rmSync(done, { force: true });
      if (change === changeId) ended = "done";
      continue;
    }
    if (editorRunning(root)) seen = true;
    else if (seen) ended = "closed";
    else if (Date.now() - started > EDITOR_START_MS) {
      cleanup();
      console.error("codemap: the editor didn't start; design in chat instead");
      return 2;
    }
  }
  cleanup();
  const after = designSnapshot(loadMap(root, loadConfig(root).mapRoot).map, changeId);
  console.log(designSummary(changeId, before, after, ended));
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
      const format = flag(args, "format");
      const text =
        format === "json"
          ? JSON.stringify(changeExport(input, changeId), null, 2) + "\n"
          : format === "doc"
            ? changeDoc(input, changeId, { commit: gitOut(root, ["rev-parse", "--short", "HEAD"]), link: flag(args, "link") ?? liveLink(root, changeId, input), level: Number(flag(args, "level") ?? 2) })
            : changeBrief(input, changeId);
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
    // Each component's container (C4 level 2), so an index can list components under their containers.
    const sk = containerSkeleton(input.map);
    const containerLabel = (id: string) => sk.containers.find((c) => c.id === id)?.label ?? input.map.components.find((b) => b.id === id)?.label ?? id;
    const components = input.map.components.map((b) => ({
      id: b.id,
      label: b.label,
      ...(sk.containerOf[b.id] ? { container: sk.containerOf[b.id], containerLabel: containerLabel(sk.containerOf[b.id]) } : {}),
      ...(sk.containers.some((c) => c.id === b.id) ? { isContainer: true } : {}),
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
  if (args.flags.has("internal")) return internalBrief(args, root, ref);
  let text: string;
  if (ref) {
    // `<component>#<goal>`: the brief for building that open goal.
    const hash = ref.lastIndexOf("#");
    const name = hash < 0 ? ref : ref.slice(0, hash);
    const goal = hash < 0 ? undefined : ref.slice(hash + 1);
    // A container (a virtual container's ID, `codebase:<id>`, `ungrouped:<codebase>` or its name) gets the container
    // brief; `<container>#<goal>` is still a goal on that component.
    const remote = remoteTarget(name);
    if (remote && !findComponent(input.map, name)) {
      // A component in another repo's own map: its brief comes from that repo; a planned repo has none yet.
      const planned = plannedRepoOf(root, remote.codebase);
      console.error(
        planned
          ? `codemap: ${planned.name} has no repo yet, so ${remote.id} can't be built: link its repo first (Settings → Repos in the editor, or \`codemap workspace link ${planned.id} --path <checkout>\`), then build it there`
          : `codemap: ${name} is in ${remote.codebase}'s own map: run \`codemap brief ${remote.id}\` in that repo`,
      );
      return 2;
    }
    const container = goal === undefined ? findContainer(input.map, name) : undefined;
    const component = findComponent(input.map, name);
    if (container && (container.virtual || !component)) {
      text = containerBrief(input, container.id);
    } else if (!component) {
      console.error(`codemap: no component ${name}. Components: ${input.map.components.map((b) => b.id).join(", ")}`);
      return 2;
    }
    else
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

/** `codemap brief <component> --internal [--grouping <file>]`: structure inside one component, from the code. */
async function internalBrief(args: Args, root: string, ref: string | undefined): Promise<number> {
  if (!ref) {
    console.error("codemap: --internal needs a component: codemap brief <component> --internal");
    return 2;
  }
  const analysis = await analyze(root);
  const component = findComponent(analysis.map, ref);
  if (!component) {
    console.error(`codemap: no component ${ref}. Components: ${analysis.map.components.map((b) => b.id).join(", ")}`);
    return 2;
  }
  if (!analysis.adapters.some((a) => a.describe?.commands.includes("edges"))) {
    console.error("codemap: no adapter could report references, so there's nothing to describe. Run `codemap check` for details.");
    return 2;
  }
  const json = flag(args, "format") === "json";
  const grouping = flag(args, "grouping");
  if (grouping) {
    let proposal: { groups: GroupSpec[]; description?: string };
    try {
      proposal = readGroupingFile(grouping);
    } catch (e) {
      console.error(`codemap: can't read ${grouping}: ${(e as Error).message}`);
      return 2;
    }
    const result = tryGrouping(analysis, component.id, proposal.groups);
    const clean = groupingClean(result);
    if (args.flags.has("write")) {
      if (!clean) {
        process.stdout.write(groupingBrief(result));
        console.error("codemap: not written: the grouping isn't clean (see above)");
        return 1;
      }
      const written = writeGrouping(root, result, { description: flag(args, "description") ?? proposal.description });
      // A proposal waiting in the editor for this component is settled now.
      try {
        if ((JSON.parse(readFileSync(join(root, EDITOR_DESCRIBE_FILE), "utf8")) as { component?: string }).component === component.id) {
          rmSync(join(root, EDITOR_DESCRIBE_FILE), { force: true });
        }
      } catch {
        // no proposal waiting
      }
      for (const f of written) console.log(`wrote ${f}`);
      return 0;
    }
    process.stdout.write(json ? JSON.stringify(result, null, 2) + "\n" : groupingBrief(result));
    return clean ? 0 : 1;
  }
  const depthFlag = flag(args, "depth");
  let depth: number | "files" | undefined;
  if (depthFlag !== undefined) {
    depth = depthFlag === "files" ? "files" : Number(depthFlag);
    if (depth !== "files" && !(Number.isInteger(depth) && depth >= 1)) {
      console.error("codemap: --depth is a whole number of folder levels (1 or more), or `files`");
      return 2;
    }
  }
  const structure = componentStructure(analysis, component.id);
  if (json) {
    const view = depth === undefined ? (structure.files.length > FOLDER_VIEW_OVER ? 1 : undefined) : depth === "files" ? undefined : depth;
    process.stdout.write(JSON.stringify(view ? { ...structure, folderView: folderView(structure, view) } : structure, null, 2) + "\n");
  } else process.stdout.write(structureBrief(structure, { depth }));
  return 0;
}

/**
 * `codemap change summary <id>`: what changed in the design since the wait for it started, for when that
 * wait was stopped before the engineer finished. Clears the handshake files for the change.
 */
function changeSummary(root: string, id: string): number {
  const { map } = loadMap(root, loadConfig(root).mapRoot);
  if (!map.changes.some((c) => c.id === id)) {
    console.error(`codemap: no change ${id}`);
    return 2;
  }
  const read = (file: string) => {
    try {
      return JSON.parse(readFileSync(join(root, file), "utf8")) as { change?: string; before?: DesignSnapshot };
    } catch {
      return undefined;
    }
  };
  const waiting = read(EDITOR_WAITING_FILE);
  const done = read(EDITOR_DONE_FILE);
  const after = designSnapshot(map, id);
  if (waiting?.change !== id || !waiting.before) {
    console.log(`No wait for change ${id} on record, so there's nothing to compare with. Review the design as it is: codemap brief --change ${id}`);
    return 0;
  }
  const ended = done?.change === id ? "done" : "continued";
  rmSync(join(root, EDITOR_WAITING_FILE), { force: true });
  if (done?.change === id) rmSync(join(root, EDITOR_DONE_FILE), { force: true });
  console.log(designSummary(id, waiting.before, after, ended));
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
    } else if (sub === "summary") {
      return changeSummary(root, id);
    } else if (sub === "done") {
      files = finishChange(root, id);
    } else if (sub === "link" || sub === "unlink") {
      const codebase = args.positional[2];
      if (!codebase) {
        console.error(`codemap: usage: codemap change ${sub} <id> <codebase>${sub === "link" ? " [--pr <url>] [--first]" : ""}`);
        return 2;
      }
      files = setChangeRepo(root, id, sub === "unlink" ? { codebase, remove: true } : { codebase, ...(flag(args, "pr") !== undefined ? { pr: flag(args, "pr")! } : {}), ...(args.flags.has("first") ? { first: true } : {}) });
    } else if (sub === "repos") {
      const c = loadMap(root, loadConfig(root).mapRoot).map.changes.find((x) => x.id === id);
      if (!c) throw new Error(`no change ${id}`);
      const rows = (c.repos ?? []).map((r) => ({ ...r, ...(r.pr ? { status: prStatus(r.pr)?.state } : {}) }));
      if (flag(args, "format") === "json") console.log(JSON.stringify(rows));
      else if (!rows.length) console.log("this change is in this repo only");
      else for (const r of rows) console.log(`${r.codebase}${r.first ? "\tfirst" : ""}${r.pr ? `\t${r.pr}${r.status ? ` (${r.status})` : ""}` : "\tno PR yet"}`);
      return 0;
    } else {
      console.error(`codemap: unknown change command ${sub}; use list, new, set, note, summary, link, unlink, repos or done`);
      return 2;
    }
    for (const f of files) console.log(`${sub === "done" ? "removed" : "wrote"} ${f}`);
    return 0;
  } catch (e) {
    console.error(`codemap: ${(e as Error).message}`);
    return 2;
  }
}

function gitOut(root: string, gitArgs: string[]): string | undefined {
  const r = spawnSync("git", gitArgs, { cwd: root, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() || undefined : undefined;
}

/** A GitHub link to the change file on the default branch, when the repo's origin is on GitHub. */
function liveLink(root: string, changeId: string, input: ReturnType<typeof loadBriefInput>): string | undefined {
  const file = input.map.changes.find((c) => c.id === changeId)?.file;
  const origin = gitOut(root, ["remote", "get-url", "origin"]);
  const m = origin && /github\.com[:/]([^/]+)\/(.+?)(?:\.git)?$/.exec(origin);
  if (!file || !m) return undefined;
  const top = gitOut(root, ["rev-parse", "--show-toplevel"]);
  const path = top ? toPosix(relative(top, join(root, file))) : file;
  return `https://github.com/${m[1]}/${m[2]}/blob/HEAD/${path}`;
}

/** `codemap mark-built <component|component#goal> [--force] [--keep-change] [--fold-notes|--keep-notes]` */
async function markBuiltCommand(args: Args): Promise<number> {
  const root = repoRoot(args);
  const ref = args.positional[0];
  if (!ref) {
    console.error("usage: codemap mark-built <component> | <component>#<goal> [--force] [--keep-change] [--fold-notes|--keep-notes]");
    return 2;
  }
  if (args.flags.has("fold-notes") && args.flags.has("keep-notes")) {
    console.error("codemap: pass --fold-notes or --keep-notes, not both");
    return 2;
  }
  const notes = args.flags.has("fold-notes") ? "fold" : args.flags.has("keep-notes") ? "keep" : undefined;
  try {
    const r = await markBuilt(root, ref, { force: args.flags.has("force"), keepChange: args.flags.has("keep-change"), ...(notes ? { notes } : {}) });
    if (flag(args, "format") === "json") console.log(JSON.stringify(r));
    else {
      console.log(`✔ ${r.ref} marked built${r.kind === "goal" ? " (goal removed; its planned lines stay as ordinary lines)" : ""}`);
      for (const l of r.removedLines) console.log(`  ${r.ref.split("#")[0]} → ${l.to}${l.via ? ` via ${l.via}` : ""} removed: the code no longer uses it`);
      for (const m of r.merged) console.log(`  ${r.ref.split("#")[0]} → ${m.to}${m.via ? ` via ${m.via}` : ""} already worked: merged into it${m.note ? (m.folded ? ", note folded in" : ", its note unchanged") : ""}`);
      if (r.changeDone) console.log(`✔ change ${r.change} had no goals left: removed`);
      else if (r.change) console.log(`  change ${r.change} still has goals to build`);
      for (const f of r.files) console.log(`wrote ${f}`);
      for (const f of r.removed) console.log(`removed ${f}`);
    }
    return 0;
  } catch (e) {
    if (e instanceof NotesChoiceError) {
      console.error(`codemap: ${e.message}`);
      return 1;
    }
    if (!(e instanceof NotBuiltError)) throw e;
    console.error(`codemap: ${e.message}`);
    for (const f of e.findings.slice(0, MAX_PER_CHECK)) console.error(`  [${f.check}] ${f.message}`);
    return 1;
  }
}

function printCheckResult(r: CheckResult): void {
  console.log(`${r.ok ? "✔" : "✖"} ${r.check}${r.ok ? "" : " failed"}`);
  for (const p of r.problems) console.log(`  ${p}`);
}

/** `codemap workflow [list|try|check|hook]` */
async function workflow(args: Args): Promise<number> {
  const root = repoRoot(args);
  const sub = args.positional[0] ?? "list";
  const json = flag(args, "format") === "json";

  if (sub === "hook") {
    const mode = args.positional[1] as HookMode;
    if (!["prompt", "pre", "post", "stop"].includes(mode)) {
      console.error("usage: codemap workflow hook prompt|pre|post|stop  (hook input on stdin)");
      return 2;
    }
    let input = {};
    try {
      input = JSON.parse(readFileSync(0, "utf8") || "{}");
    } catch {
      // no input: nothing to match
    }
    const out = await workflowHook(root, mode, input);
    if (out) process.stdout.write(JSON.stringify(out));
    return 0;
  }

  if (sub === "check") {
    const name = args.positional[1] as CheckName;
    if (!(CHECKS as readonly string[]).includes(name)) {
      console.error(`usage: codemap workflow check ${CHECKS.join("|")} [--file <path>] [--base <ref>]`);
      return 2;
    }
    const file = flag(args, "file");
    if (name !== "changed" && !file) {
      console.error(`codemap: ${name} checks a file: --file <path>`);
      return 2;
    }
    let r: CheckResult;
    try {
      r =
        name === "changed"
          ? await checkChanged(root, flag(args, "base"))
          : name === "plan-architecture"
            ? checkPlanArchitecture(root, resolve(file!))
            : checkTaskComponents(root, resolve(file!));
    } catch (e) {
      if (!(e instanceof BaseRefError)) throw e;
      console.error(`codemap: ${e.message}`);
      return 2;
    }
    if (json) console.log(JSON.stringify(r, null, 2));
    else printCheckResult(r);
    return r.ok ? 0 : 1;
  }

  const wf = loadWorkflow(root);
  if (sub === "list") {
    if (json) {
      console.log(JSON.stringify(wf, null, 2));
      return wf.problems.length ? 1 : 0;
    }
    if (!wf.steps.length && !wf.problems.length) {
      console.log(`No workflow steps. Add \`workflow:\` (and \`presets:\`) to ${CONFIG_FILE}; see docs/guides/workflows.md.`);
      return 0;
    }
    if (wf.presets.length) console.log(`Presets: ${wf.presets.join(", ")}\n`);
    for (const s of wf.steps) {
      console.log(`${s.name}${s.preset ? ` (from ${s.preset})` : ""}`);
      console.log(`  when   ${describeWhen(s.when)}`);
      if (s.tell) {
        const text = s.tell.text ? JSON.stringify(s.tell.text.length > 100 ? s.tell.text.slice(0, 99) + "…" : s.tell.text) : undefined;
        const briefs = s.tell.brief.length ? `brief: ${s.tell.brief.join(", ")}` : undefined;
        console.log(`  tell   ${[text, briefs].filter(Boolean).join(" + ")}`);
      }
      if (s.check.length) console.log(`  check  ${s.check.join(", ")} (on fail: ${s.onFail})`);
      console.log("");
    }
    for (const p of wf.problems) console.log(`⚠ ${p}`);
    return wf.problems.length ? 1 : 0;
  }

  if (sub === "try") {
    let events: WorkflowEvent[];
    const skill = flag(args, "skill");
    const file = flag(args, "file");
    const command = flag(args, "command");
    const promptText = flag(args, "prompt");
    if (skill) events = [{ kind: "skill", name: skill, text: flag(args, "args") ?? "" }];
    else if (file) events = [{ kind: "file", path: resolve(file) }];
    else if (command) events = [{ kind: "command", command }];
    else if (promptText !== undefined) events = promptEvents(promptText);
    else if (args.flags.has("stop")) events = [{ kind: "stop" }];
    else {
      console.error("usage: codemap workflow try --skill <name> [--args <text>] | --file <path> | --command <cmd> | --prompt <text> | --stop");
      return 2;
    }
    for (const p of wf.problems) console.error(`⚠ ${p}`);
    const outcomes = await runSteps(root, wf, events);
    if (json) {
      console.log(JSON.stringify(outcomes.map((o) => ({ step: o.step.name, tell: o.tell, checks: o.checks, onFail: o.step.onFail })), null, 2));
      return 0;
    }
    if (!outcomes.length) {
      console.log("No step runs here.");
      return 0;
    }
    for (const o of outcomes) {
      console.log(`━━ step ${o.step.name}: ${describeWhen(o.step.when)}`);
      console.log(o.tell ? `\nClaude is told:\n\n${o.tell}\n` : "\n(nothing to tell)\n");
      for (const c of o.checks) {
        printCheckResult(c);
        if (!c.ok) console.log(`  → ${o.step.onFail === "block" ? "blocks" : "warns"}`);
      }
      if (o.checks.length) console.log("");
    }
    return 0;
  }

  console.error("codemap: unknown workflow command; use list, try, check or hook");
  return 2;
}

// ---------------------------------------------------------------- workspaces (docs/specs/multi-repo.md)

/** The workspace to act on: `--workspace`, else the one this repo is in (asks to pick when it's in several). */
function workspaceDir(args: Args): string {
  const explicit = flag(args, "workspace");
  if (explicit) return resolve(explicit);
  const here = findRepoRoot();
  const found = here ? workspacesForRepo(here) : [];
  if (found.length === 1) return found[0].path;
  if (found.length > 1) throw new Error(`this repo is in ${found.length} workspaces (${found.map((w) => `${w.name}: ${w.path}`).join("; ")}); pick one with --workspace <dir>`);
  throw new Error(here ? "this repo isn't in a workspace on this machine; give --workspace <dir>, or create one with `codemap workspace create <dir>`" : "give --workspace <dir>");
}

/** The workspace repo behind codebase `codebase` of this repo's map, when it's a planned one. */
function plannedRepoOf(root: string, codebase: string): { id: string; name: string } | undefined {
  for (const reg of workspacesForRepo(root)) {
    const ws = readWorkspace(reg.path);
    const r = ws.repos.find((x) => x.id === codebase && x.planned);
    if (r) return { id: r.id, name: r.name };
  }
  return undefined;
}

const STATUS_TEXT: Record<AssembledRepo["status"], string> = {
  "checked-out": "checked out",
  "no-map": "checked out, no map yet",
  "not-found": "path not found",
  fetched: "fetched only",
  "remote-only": "not fetched",
  planned: "planned: no repo yet",
};

function yesNo(v: string | undefined): boolean | undefined {
  if (v === undefined || v === "unset" || v === "ask") return undefined;
  if (/^(yes|y|true|mine)$/i.test(v)) return true;
  if (/^(no|n|false|theirs|other)$/i.test(v)) return false;
  throw new Error(`--mine takes yes, no or unset, not ${v}`);
}

async function workspace(args: Args): Promise<number> {
  const [sub = "status", id, extra] = args.positional;
  const json = flag(args, "format") === "json";
  try {
    if (sub === "list") {
      const here = findRepoRoot();
      const mine = new Set(here ? workspacesForRepo(here).map((w) => w.path) : []);
      const rows = listWorkspaces().map((w) => ({ ...w, exists: existsSync(join(w.path, WORKSPACE_FILE)), hasThisRepo: mine.has(w.path) }));
      if (json) console.log(JSON.stringify(rows));
      else if (!rows.length) console.log("no workspaces on this machine; create one with `codemap workspace create <dir>`");
      else for (const r of rows) console.log(`${r.hasThisRepo ? "*" : " "} ${r.name}\t${r.path}${r.exists ? "" : "\t(gone)"}`);
      return 0;
    }
    if (sub === "create") {
      if (!id) throw new Error("usage: codemap workspace create <dir> [--name <name>]");
      const dir = resolve(id);
      const ws = createWorkspace(dir, flag(args, "name") ?? basename(dir));
      const here = findRepoRoot();
      if (here) {
        const url = gitOut(here, ["remote", "get-url", "origin"]);
        saveWorkspaceRepo(ws.dir, { id: basename(here).toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+/, "") || "repo", name: loadMap(here, loadConfig(here).mapRoot).map.systemLabel || basename(here), path: here, ...(url ? { repo: url } : {}), mine: true });
      }
      console.log(`created workspace ${ws.name} in ${ws.dir}${here ? `, with ${here} in it` : ""}`);
      return 0;
    }
    const dir = workspaceDir(args);
    if (sub === "status") {
      const a = assembleWorkspace(dir);
      const rows = a.repos.map((r) => ({ id: r.id, name: r.name, ...(r.repo ? { repo: r.repo } : {}), ...(r.root ? { root: r.root } : {}), status: r.status, ...(r.version ? { version: r.version.label } : {}), ...(r.mine !== undefined ? { mine: r.mine } : {}) }));
      if (json) console.log(JSON.stringify({ dir: a.workspace.dir, name: a.workspace.name, repos: rows, problems: a.findings.map((f) => f.message) }, null, 2));
      else {
        console.log(`Workspace ${a.workspace.name} (${a.workspace.dir})`);
        for (const r of rows) console.log(`  ${r.id}\t${r.name}\t${STATUS_TEXT[r.status]}${r.version && r.status !== "planned" ? ` · ${r.version}` : ""}\t${r.mine === true ? "mine" : r.mine === false ? "another team's" : "whose: not asked"}`);
        for (const f of a.findings) console.log(`  ⚠ ${f.message}`);
      }
      return 0;
    }
    if (sub === "add") {
      if (!id) throw new Error("usage: codemap workspace add <id> [--name <name>] [--url <git url>] [--path <checkout>] [--not-yet] [--mine yes|no]");
      const path = flag(args, "path");
      const before = readWorkspace(dir).repos.find((r) => r.id === id);
      saveWorkspaceRepo(dir, {
        id,
        name: flag(args, "name") ?? before?.name ?? id,
        ...(args.flags.has("not-yet") ? { repo: "not-yet" } : { repo: flag(args, "url") ?? before?.repo ?? "", path: path ? resolve(path) : (before?.path ?? "") }),
        ...(args.flags.has("mine") ? { mine: yesNo(flag(args, "mine")) ?? null } : {}),
      });
      console.log(`${before ? "updated" : "added"} ${id}`);
      return 0;
    }
    if (sub === "remove") {
      if (!id) throw new Error("usage: codemap workspace remove <id>");
      removeWorkspaceRepo(dir, id);
      console.log(`removed ${id} from the workspace (its own map is untouched)`);
      return 0;
    }
    if (sub === "fetch") {
      const ids = args.positional.slice(1);
      const r = fetchWorkspace(dir, ids.length ? ids : undefined);
      for (const f of r.fetched) console.log(`fetched ${f}`);
      for (const [f, why] of Object.entries(r.failed)) console.error(`✖ ${f}: ${why}`);
      if (!r.fetched.length && !Object.keys(r.failed).length) console.log("nothing to fetch: every repo is checked out here or planned");
      return Object.keys(r.failed).length ? 1 : 0;
    }
    if (sub === "mine") {
      if (!id || !extra) throw new Error("usage: codemap workspace mine <id> yes|no|unset");
      const r = readWorkspace(dir).repos.find((x) => x.id === id);
      if (!r) throw new Error(`no repo ${id} in the workspace`);
      const mine = yesNo(extra);
      saveWorkspaceRepo(dir, { id, name: r.name, repo: r.planned ? "not-yet" : (r.repo ?? ""), path: r.path ?? "", mine: mine ?? null });
      console.log(`${id}: ${mine === true ? "mine" : mine === false ? "another team's" : "ask when it matters"}`);
      return 0;
    }
    if (sub === "owners") {
      if (!id) throw new Error("usage: codemap workspace owners <id>");
      const r = assembleWorkspace(dir).repos.find((x) => x.id === id);
      if (!r) throw new Error(`no repo ${id} in the workspace`);
      if (!r.root || r.status === "planned") throw new Error(`${id} isn't checked out or fetched here`);
      const g = guessMine(r.root);
      if (json) console.log(JSON.stringify(g));
      else console.log(`${g.mine === true ? "looks like yours" : g.mine === false ? "looks like another team's" : "can't tell"}: ${g.reason}`);
      return 0;
    }
    if (sub === "link") {
      const path = flag(args, "path");
      if (!id || !path) throw new Error("usage: codemap workspace link <id> --path <checkout or new folder> [--url <git url>]");
      const r = linkPlannedRepo(dir, id, { path: resolve(path), ...(flag(args, "url") ? { repo: flag(args, "url")! } : {}) });
      console.log(`linked ${id} to ${r.root}: moved ${r.moved.join(", ") || "nothing"} into its map${r.branch ? `, ${r.createdBranch ? "on a new branch" : "on"} ${r.branch}` : ""}. Commit it when you're ready.`);
      return 0;
    }
    console.error(`codemap: unknown workspace command ${sub}; use list, status, create, add, remove, fetch, mine, owners or link`);
    return 2;
  } catch (e) {
    console.error(`codemap: ${(e as Error).message}`);
    return 2;
  }
}

/** `codemap approve <codebase>:<Port>`: record another repo's port as it is now (spec §4.1). */
function approve(args: Args): number {
  const root = repoRoot(args);
  const key = args.positional[0];
  if (!key) {
    console.error("codemap: usage: codemap approve <codebase>:<Port> [--fetch]");
    return 2;
  }
  try {
    for (const f of approveUse(root, key, { fetch: args.flags.has("fetch") })) console.log(`wrote ${f}`);
    return 0;
  } catch (e) {
    console.error(`codemap: ${(e as Error).message}`);
    return 2;
  }
}

/** `codemap move-to-repo <codebase>`: move this map's label components for a codebase into its own map (spec §11). */
function moveCommand(args: Args): number {
  const root = repoRoot(args);
  const codebase = args.positional[0];
  if (!codebase) {
    console.error("codemap: usage: codemap move-to-repo <codebase> [--dry-run]");
    return 2;
  }
  try {
    const plan = planMove(root, codebase);
    console.log(`${plan.components.join(", ")} → ${plan.target}: ${plan.linesHere} line(s) here re-pointed to ${codebase}:…, ${plan.linesBack} line(s) back to this repo re-pointed there`);
    for (const d of plan.dropped) console.log(`  dropped (another codebase's label): ${d}`);
    if (args.flags.has("dry-run")) return 0;
    const r = moveToRepo(root, codebase);
    console.log(`moved${r.branch ? `; in ${codebase} ${r.createdBranch ? "on a new branch" : "on"} ${r.branch}` : ""}. Commit both repos when you're ready.`);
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
    case "mark-built":
      return markBuiltCommand(args);
    case "workflow":
      return workflow(args);
    case "init":
      return init(args);
    case "workspace":
      return workspace(args);
    case "approve":
      return approve(args);
    case "move-to-repo":
      return moveCommand(args);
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
