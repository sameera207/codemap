#!/usr/bin/env node
// Claude Code hook: give Claude the part of the architecture it's about to work on, not all of it.
//   session  SessionStart: a one-line index of the components, and how to load an area
//   prompt   UserPromptSubmit: work out the area from the prompt (component names or IDs, file or folder
//            paths, a change's ID) and add those briefs (`codemap brief <component>`,
//            `codemap brief --change <id>`), each once per session; when the prompt is planning work (an
//            epic, spec, proposal, plan), remind Claude once per session to check its architecture impact
//            (not when the repo has workflow steps: they say where planning happens)
//   pre      PreToolUse: before the first edit in a component this session, deny it once and hand back the
//            component's brief, so Claude reads where the code goes and its rules before writing; before
//            writing a file no component covers, deny it once with where each component's code lives.
//            A Bash `codemap brief <component>` counts as reading that brief.
// Does nothing outside a Codemap repo (no `.codemap/`) or when the CLI isn't installed.
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { findCli, findRoot, codemap, hasWorkflow, readInput } from "./codemap-cli.mjs";

const MAX_PROMPT_CHARS = 16_000;
const MAX_BRIEFS = 3;
const MAX_PATHS = 8;
/** Shorter names match too many ordinary words. */
const MIN_TERM = 4;
const MAX_GOAL_CHARS = 140;
const MAX_GOALS = 8;

function emit(event, context) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: context } }));
}

function clip(text, max, more) {
  return text.length <= max ? text : `${text.slice(0, max)}\n\n… (truncated; ${more})`;
}

function listComponents(cli, root) {
  try {
    return JSON.parse(codemap(cli, root, ["brief", "--list", "--format", "json"]).stdout);
  } catch {
    return undefined;
  }
}

/** Changes being designed or built; none if the CLI predates them. */
function listChanges(cli, root) {
  try {
    const changes = JSON.parse(codemap(cli, root, ["change", "list", "--format", "json"]).stdout);
    return Array.isArray(changes) ? changes : [];
  } catch {
    return [];
  }
}

/** Components whose brief this session already has, so each area loads once. */
function seenPath(sessionId) {
  return sessionId ? join(tmpdir(), `codemap-context-${String(sessionId).replace(/[^\w-]/g, "_")}.json`) : undefined;
}

function readSeen(path) {
  try {
    return new Set(path && existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : []);
  } catch {
    return new Set();
  }
}

function writeSeen(path, seen) {
  if (!path) return;
  try {
    writeFileSync(path, JSON.stringify([...seen]));
  } catch {
    // Without the state file a brief may load twice; never fail the prompt over it.
  }
}

const oneLine = (text, max) => {
  const flat = String(text).replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max - 1) + "…" : flat;
};

/** The index: component IDs and names, and what each planned component is for. Areas load on demand. */
export function sessionIndex(components, changes = []) {
  // Show the label only when it says more than the ID (ignoring case and punctuation).
  const norm = (t) => t.toLowerCase().replace(/[^a-z0-9]/g, "");
  const name = (b) => (norm(b.label) === norm(b.id.split("/").pop()) ? `\`${b.id}\`` : `\`${b.id}\` (${b.label})`);
  const planned = components.filter((b) => b.status === "planned");
  const goal = (b) => (b.goal ? `\`${b.id}\`: ${oneLine(b.goal, MAX_GOAL_CHARS)}` : `\`${b.id}\``);
  const plannedList = planned.slice(0, MAX_GOALS).map(goal).join("; ") + (planned.length > MAX_GOALS ? `; … ${planned.length - MAX_GOALS} more` : "");
  const open = components.flatMap((b) => (b.goals ?? []).map((g) => `\`${b.id}#${g.id}\`: ${oneLine(g.text, MAX_GOAL_CHARS)}`));
  const openList = open.slice(0, MAX_GOALS).join("; ") + (open.length > MAX_GOALS ? `; … ${open.length - MAX_GOALS} more` : "");
  // Once the system is carved into containers (big areas, C4 level 2), components are listed under them.
  const carved = components.some((b) => b.isContainer && b.container === b.id);
  const grouped = () => {
    const groups = new Map();
    for (const b of components) {
      const key = b.container ?? b.id;
      if (b.id === key) continue;
      groups.set(key, [...(groups.get(key) ?? []), b]);
    }
    const label = (key) => components.find((b) => b.container === key)?.containerLabel ?? key;
    const alone = components.filter((b) => (b.container ?? b.id) === b.id && !b.isContainer);
    return (
      `Codemap architecture map: this repo's code is divided into containers (big areas of the system), each holding components: ` +
      [...groups].map(([key, bs]) => `${label(key)} \`${key}\`: ${bs.map(name).join(", ")}`).join("; ") +
      (alone.length ? `; beside them: ${alone.map(name).join(", ")}` : "") +
      ". `codemap brief <container>` gives a container's components and the lines in and out of it."
    );
  };
  return [
    carved ? grouped() : `Codemap architecture map: this repo's code is divided into components: ${components.map(name).join(", ")}.`,
    planned.length
      ? `Planned, not built yet (agreed, no code yet): ${plannedList}. If a request adds what a planned component's goal describes, ` +
        "build it in that component (`/codemap:build <component>`), not somewhere else."
      : "",
    changes.length
      ? `Changes being designed or built, each spanning components: ${changes
          .slice(0, MAX_GOALS)
          .map((c) => `\`${c.id}\` (${oneLine(c.title, 80)})`)
          .join(", ")}${changes.length > MAX_GOALS ? `, … ${changes.length - MAX_GOALS} more` : ""}. ` +
        "`codemap brief --change <id>` gives a change's whole design (its goals and what each needs); how the work is sliced is " +
          "the planner's call, and `/codemap:build <goal> [<goal>…]` builds the goals a slice names."
      : "",
    open.length
      ? `Open goals (agreed changes to existing components, not built yet): ${openList}. If a request is one of these, ` +
        "build it as that goal (`/codemap:build <component>#<goal>`) and remove the goal once built."
      : "",
    "Before working in an area, load just that area: `codemap brief <component>` gives where its code goes, what it may depend on, " +
      "who uses it and the rules (`codemap brief --file <path>` finds the component for a file). Don't load the whole map unless the work spans it.",
  ]
    .filter(Boolean)
    .join(" ");
}

function session(input, root, cli) {
  // A new, cleared or compacted context has lost earlier briefs: let them load again.
  const seen = seenPath(input.session_id);
  if (seen) rmSync(seen, { force: true });
  // Workflow steps tell once per session too (see core's workflow.ts); a fresh context hears them again.
  if (input.session_id) rmSync(join(tmpdir(), `codemap-workflow-${String(input.session_id).replace(/[^\w-]/g, "_")}.json`), { force: true });
  const components = listComponents(cli, root);
  if (components?.length) emit("SessionStart", sessionIndex(components, listChanges(cli, root)));
  return 0;
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const mentions = (prompt, term) => term.length >= MIN_TERM && new RegExp(`(^|[^\\w/-])${escape(term)}($|[^\\w/-])`, "i").test(prompt);
/** One word, like "main" or "renderer": too often an ordinary word to name a nested component alone. */
const oneWord = (term) => !/[\s_-]/.test(term.trim());

/**
 * Components the prompt names (whole words, any case): by full ID or label, or by the last ID segment.
 * A nested component with a one-word name ("main") counts only when its parent is named too, so
 * "switch to main" doesn't pull in `editor/main` but "the editor's main process" does.
 */
export function namedComponents(prompt, components) {
  const byId = new Map(components.map((b) => [b.id, b]));
  // A goal ID (`png-export`) names its component too: a prompt about that goal loads the component's brief.
  const names = (b) => [...new Set([b.id, b.id.split("/").pop(), b.label, ...(b.goals ?? []).map((g) => g.id)])];
  const named = (b) => {
    const parentId = b.id.includes("/") ? b.id.slice(0, b.id.lastIndexOf("/")) : undefined;
    if (mentions(prompt, b.id) && b.id.includes("/")) return true;
    const own = names(b).filter((t) => mentions(prompt, t));
    if (!own.length) return false;
    if (!parentId || own.some((t) => !oneWord(t))) return true;
    const parent = byId.get(parentId);
    return parent ? names(parent).some((t) => mentions(prompt, t)) : false;
  };
  return components.filter(named);
}

/** Changes the prompt names: by ID (whole word, 4+ characters). */
export function namedChanges(prompt, changes) {
  return changes.filter((c) => mentions(prompt, c.id));
}

/** Repo paths in the prompt: anything with a `/` that isn't a URL, e.g. `src/orders/` or `packages/core/src/cli.ts`. */
export function mentionedPaths(prompt) {
  const out = [];
  for (const m of prompt.matchAll(/(?:^|[\s`'"(\[])((?:\.\/)?[\w@.-]+(?:\/[\w@.*-]+)+\/?)/g)) {
    const p = m[1].replace(/^\.\//, "").replace(/[.,;:]+$/, "");
    if (!/:\/\//.test(m[0]) && !out.includes(p)) out.push(p);
  }
  return out.slice(0, MAX_PATHS);
}

/** The component that owns a path; a folder is probed with a file inside it. */
function ownerOf(cli, root, path) {
  const abs = isAbsolute(path) ? path : join(root, path);
  if (relative(root, abs).startsWith("..")) return undefined;
  const isDir = path.endsWith("/") || (existsSync(abs) ? statSync(abs).isDirectory() : !extname(abs));
  const probe = isDir ? join(abs, "__codemap_probe__.ts") : abs;
  try {
    const card = JSON.parse(codemap(cli, root, ["brief", "--file", probe, "--format", "json"]).stdout);
    return card && !card.key.startsWith("overlap:") && card.key !== "unmapped" ? card.key : undefined;
  } catch {
    return undefined;
  }
}

/** Keep the outermost component when a component and one nested in it are both in play: its brief lists the nested ones. */
function outermost(ids) {
  return ids.filter((id) => !ids.some((o) => o !== id && id.startsWith(o + "/")));
}

const PLANNING = /\b(plan|plans|planning|epic|epics|spec|specs|specification|proposal|propose|requirements|roadmap|user stor(y|ies)|tickets?|break (it|this|that)? ?down|slice|slicing|design (a|an|the|this|it|how)|architect)\b/i;

/** Whether a prompt is planning work rather than doing it: an epic, spec, proposal or plan taking shape. */
export function isPlanning(prompt) {
  return PLANNING.test(prompt);
}

/** Not a component ID (those never start with `~`), so it can't pass for one in the seen list. */
const PLANNING_KEY = "~planning";

const PLANNING_NOTE =
  "Codemap: this looks like planning. Before the work is sliced into tasks, check its architecture impact " +
  "(architecture skill, rule 10): sort each component it touches into inside / reshaped / new. If anything is reshaped or new, " +
  "tell the user what you found as facts and questions only (no design of your own), and offer to let them design it in the editor " +
  "(`codemap open --change <id>`), with you reviewing it after. If everything stays inside existing components, say so in a line and carry on.";

function prompt(input, root, cli) {
  const text = input.prompt ?? "";
  if (!text.trim()) return 0;
  const components = listComponents(cli, root);
  if (!components?.length) return 0;

  const named = namedComponents(text, components).map((b) => b.id);
  const fromPaths = mentionedPaths(text)
    .map((p) => ownerOf(cli, root, p))
    .filter(Boolean);
  const area = outermost([...new Set([...named, ...fromPaths])]);
  const statePath = seenPath(input.session_id);
  const seen = readSeen(statePath);
  // Planning reminds once per session; the reminder doesn't count as an area's brief. A repo with workflow steps
  // says where its planning happens (`when: { skill: … }`), so the word-based guess stays out of the way.
  const planning = !hasWorkflow(root) && isPlanning(text) && !seen.has(PLANNING_KEY);
  // A change named in the prompt brings its whole design; each change once per session, like components.
  const changes = namedChanges(text, listChanges(cli, root))
    .map((c) => `change:${c.id}`)
    .filter((key) => !seen.has(key));
  const fresh = [...changes, ...area.filter((id) => !seen.has(id))].slice(0, MAX_BRIEFS);
  if (planning) seen.add(PLANNING_KEY);
  if (!fresh.length) {
    if (!planning) return 0;
    writeSeen(statePath, seen);
    emit("UserPromptSubmit", PLANNING_NOTE);
    return 0;
  }

  const run = (key) => (key.startsWith("change:") ? codemap(cli, root, ["brief", "--change", key.slice(7)]) : codemap(cli, root, ["brief", key]));
  const briefs = fresh.map((id) => ({ id, r: run(id) })).filter(({ r }) => r.code === 0 && r.stdout.trim());
  if (planning) writeSeen(statePath, seen);
  if (!briefs.length) {
    if (planning) emit("UserPromptSubmit", PLANNING_NOTE);
    return 0;
  }
  for (const { id } of briefs) seen.add(id);
  writeSeen(statePath, seen);

  const ids = briefs.map(({ id }) => (id.startsWith("change:") ? `change \`${id.slice(7)}\`` : `\`${id}\``)).join(", ");
  const intro =
    `Codemap: this work touches ${ids}. Here ${briefs.length === 1 ? "is its brief" : "are their briefs"}: where the code goes, ` +
    "what it may depend on, who uses it and the rules. Follow it whichever skill plans or builds the work; load other areas with `codemap brief <component>` if the work spreads.";
  const body = clip(`${intro}\n\n${briefs.map(({ r }) => r.stdout.trim()).join("\n\n---\n\n")}`, MAX_PROMPT_CHARS, "run `codemap brief <component>`");
  emit("UserPromptSubmit", planning ? `${PLANNING_NOTE}\n\n${body}` : body);
  return 0;
}

/** Components a shell command loads with `codemap brief <component>` (by ID; `--file`/`--list` don't count). */
export function briefsInCommand(command) {
  const out = [];
  for (const m of String(command).matchAll(/\bcodemap\s+brief\s+(?:--repo\s+\S+\s+)?["']?([\w@.-]+(?:\/[\w@.-]+)*)/g)) {
    if (!m[1].startsWith("-") && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

/** Already read: this component's brief, or the brief of a component it sits in (which lists it). */
const covered = (seen, id) => [...seen].some((s) => s === id || id.startsWith(s + "/"));

function deny(reason) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }));
}

function pre(input, root, cli) {
  const statePath = seenPath(input.session_id);
  // Without a session there's nowhere to remember what was read, and denying every edit would loop.
  if (!statePath) return 0;
  const seen = readSeen(statePath);

  if (input.tool_name === "Bash") {
    const ids = briefsInCommand(input.tool_input?.command ?? "");
    if (ids.length) {
      for (const id of ids) seen.add(id);
      writeSeen(statePath, seen);
    }
    return 0;
  }

  const file = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  if (!file) return 0;
  const abs = isAbsolute(file) ? file : resolve(input.cwd ?? root, file);
  const rel = relative(root, abs);
  if (rel.startsWith("..") || isAbsolute(rel)) return 0;

  let card;
  try {
    card = JSON.parse(codemap(cli, root, ["brief", "--file", abs, "--format", "json"]).stdout);
  } catch {
    return 0;
  }
  // Files the map doesn't cover by design (docs, config, the map itself) need no brief.
  if (!card?.key) return 0;

  if (card.key === "unmapped" || card.key.startsWith("overlap:")) {
    // Once per file: Claude sees where code belongs; a retry (e.g. the user chose this place) goes through.
    const key = `${card.key.startsWith("overlap:") ? "overlap" : "unmapped"}:${rel}`;
    if (seen.has(key)) return 0;
    seen.add(key);
    writeSeen(statePath, seen);
    deny(
      `${card.text.trim()}\n\nNot written yet. Write it under the covers of the component it belongs to instead, or, if it starts a new area, ` +
        "propose a component or a `covers` change to the user. Retry this path only if the user chose it.",
    );
    return 0;
  }

  const id = card.key;
  if (covered(seen, id)) return 0;
  const r = codemap(cli, root, ["brief", id]);
  seen.add(id);
  writeSeen(statePath, seen);
  if (r.code !== 0 || !r.stdout.trim()) return 0;
  deny(
    clip(
      `Codemap: before the first change in \`${id}\` this session, read its brief: where its code goes, what it may depend on, ` +
        `who uses it and the rules. Nothing was written. Check your change fits the brief, then make it again.\n\n${r.stdout.trim()}`,
      MAX_PROMPT_CHARS,
      `run \`codemap brief ${id}\``,
    ),
  );
  return 0;
}

function main() {
  const mode = process.argv[2];
  const input = readInput();
  const root = findRoot(process.env.CLAUDE_PROJECT_DIR ?? input.cwd ?? process.cwd());
  if (!root) return 0;
  const cli = findCli(root);
  if (!cli) return 0;
  if (mode === "session") return session(input, root, cli);
  if (mode === "prompt") return prompt(input, root, cli);
  if (mode === "pre") return pre(input, root, cli);
  return 0;
}

// Run as a hook; stay importable for tests.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
