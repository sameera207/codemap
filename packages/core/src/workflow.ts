// Workflow steps: how any workflow (an epic planner, Spec Kit, your own skills) gets the architecture at the right
// moment, without knowing Codemap. Each step in `.codemap/config.yaml` names an event Codemap can see in a Claude
// Code session (`when`), what Claude is told then (`tell`) and what Codemap verifies then (`check`). Step names
// are the workflow's own; the vocabulary inside a step is fixed, and that vocabulary is the contract.
//
//   workflow:
//     epic-planning:
//       when: { skill: core:epic-planner }
//       tell: { brief: system, text: "Add an Architecture section to the plan." }
//     open-pr:
//       when: { command: "gh pr create" }
//       check: [changed]
//       on_fail: block
//
// Steps run independently: every step an event matches runs, in the order written. Presets (`presets: [speckit]`)
// are pre-written steps; a step of your own with the same name replaces the preset's, and `name: off` drops it.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { analyze } from "./analyze.js";
import { ARCH_MARKER, changeBrief, componentBrief, loadBriefInput, systemBrief, type BriefInput } from "./brief.js";
import { changeDigest } from "./change.js";
import { CONFIG_FILE, loadConfig } from "./config.js";
import { changedFiles, toPosix } from "./files.js";
import { matcher, resolveOwnership } from "./ownership.js";
import type { Component } from "./types.js";

export const WHEN_KINDS = ["skill", "file", "command", "prompt", "stop"] as const;
export type WhenKind = (typeof WHEN_KINDS)[number];
export const BRIEF_KINDS = ["system", "named", "change"] as const;
export type BriefKind = (typeof BRIEF_KINDS)[number];
export const CHECKS = ["changed", "plan-architecture", "task-components"] as const;
export type CheckName = (typeof CHECKS)[number];
/** Checks that read the file the step's event wrote, so they need `when: { file }`. */
const FILE_CHECKS: readonly CheckName[] = ["plan-architecture", "task-components"];

export interface When {
  kind: WhenKind;
  /** Skill names, globs, command prefixes or prompt regexes; empty for `stop`. */
  patterns: string[];
}

export interface WorkflowStep {
  name: string;
  when: When;
  tell?: { text?: string; brief: BriefKind[] };
  check: CheckName[];
  onFail: "block" | "warn";
  /** The preset it came from, if any. */
  preset?: string;
}

export interface Workflow {
  steps: WorkflowStep[];
  presets: string[];
  /** Mistakes in the config: the step is skipped, and `codemap workflow` shows why. */
  problems: string[];
}

const SPECKIT_PLAN =
  "Spec Kit with Codemap: plan.md needs an `## Architecture` section. Sort each component this feature touches into inside " +
  "(stays within an existing component), reshaped (an existing component changes: a new port, connection or goal) or new. " +
  "If anything is reshaped or new, create a Codemap change named after the feature (`codemap change new <feature> --title <title> " +
  "--source specs/<feature>/spec.md`), let the user draw it in the editor (`codemap open --change <feature>`), and paste the output of " +
  "`codemap brief --change <feature> --format doc` as the section. If everything stays inside existing components, list them there instead.";

/** Pre-written steps. Spec Kit's commands are `/speckit.plan` in some versions and `/speckit-plan` in others. */
export const PRESETS: Record<string, Record<string, unknown>> = {
  speckit: {
    plan: { when: { skill: ["speckit.plan", "speckit-plan"] }, tell: { brief: "system", text: SPECKIT_PLAN } },
    "plan-written": { when: { file: "specs/*/plan.md" }, check: ["plan-architecture"], on_fail: "warn" },
    tasks: {
      when: { skill: ["speckit.tasks", "speckit-tasks"] },
      tell: {
        text:
          "Name the Codemap component each task's code goes in, with its ID in brackets (e.g. `[orders]`, or `[orders#refund-on-cancel]` " +
          "for a goal), or a file path inside that component. Setup tasks outside every component can say `[none]`.",
      },
    },
    "tasks-written": { when: { file: "specs/*/tasks.md" }, check: ["task-components"], on_fail: "warn" },
    implement: {
      when: { skill: ["speckit.implement", "speckit-implement"] },
      tell: { brief: "named", text: "Build each task inside the component it names. When a planned component or goal is done, run `codemap mark-built <ref>`." },
    },
  },
};

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);

function parseWhen(raw: unknown, bad: (m: string) => void): When | undefined {
  if (raw === "stop") return { kind: "stop", patterns: [] };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    bad(`\`when\` must be one of ${WHEN_KINDS.map((k) => `{ ${k}: … }`).join(", ")}`);
    return undefined;
  }
  const keys = Object.keys(raw);
  if (keys.length !== 1 || !(WHEN_KINDS as readonly string[]).includes(keys[0])) {
    bad(`\`when\` needs exactly one of ${WHEN_KINDS.join(", ")}${keys.length ? ` (got ${keys.join(", ")})` : ""}`);
    return undefined;
  }
  const kind = keys[0] as WhenKind;
  const value = (raw as Record<string, unknown>)[kind];
  if (kind === "stop") {
    if (value !== true) bad("`when: { stop: true }` takes no pattern");
    return value === true ? { kind, patterns: [] } : undefined;
  }
  const patterns = list(value);
  if (!patterns.length || !patterns.every((p) => typeof p === "string" && p.trim())) {
    bad(`\`when: { ${kind}: … }\` needs a ${kind === "prompt" ? "regex" : kind === "file" ? "glob" : kind} or a list of them`);
    return undefined;
  }
  if (kind === "prompt") {
    for (const p of patterns as string[]) {
      try {
        new RegExp(p, "i");
      } catch {
        bad(`\`when: { prompt }\`: ${p} isn't a valid regex`);
        return undefined;
      }
    }
  }
  return { kind, patterns: (patterns as string[]).map((p) => p.trim()) };
}

function parseStep(name: string, raw: unknown, preset: string | undefined, problems: string[]): WorkflowStep | undefined {
  const where = preset ? `preset ${preset}, step ${name}` : `step ${name}`;
  const bad = (m: string) => problems.push(`${where}: ${m}`);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    bad("must be a mapping with `when` and a `tell` or `check`");
    return undefined;
  }
  const r = raw as Record<string, unknown>;
  for (const k of Object.keys(r)) if (!["when", "tell", "check", "on_fail"].includes(k)) bad(`unknown key \`${k}\` (a step has when, tell, check and on_fail)`);
  const when = parseWhen(r.when, bad);
  if (!when) return undefined;

  let tell: WorkflowStep["tell"];
  if (r.tell !== undefined) {
    const t = typeof r.tell === "string" ? { text: r.tell } : r.tell;
    if (typeof t !== "object" || t === null || Array.isArray(t)) bad("`tell` is text, or { text, brief }");
    else {
      const { text, brief, ...rest } = t as Record<string, unknown>;
      for (const k of Object.keys(rest)) bad(`unknown key \`tell.${k}\` (tell has text and brief)`);
      const briefs = list(brief);
      const wrong = briefs.filter((b) => !(BRIEF_KINDS as readonly unknown[]).includes(b));
      if (wrong.length) bad(`\`tell.brief\` is ${BRIEF_KINDS.join(", ")} or a list of them (got ${wrong.join(", ")})`);
      if (text !== undefined && typeof text !== "string") bad("`tell.text` must be text");
      const ok = briefs.filter((b): b is BriefKind => (BRIEF_KINDS as readonly unknown[]).includes(b));
      if ((typeof text === "string" && text.trim()) || ok.length) tell = { ...(typeof text === "string" && text.trim() ? { text: text.trim() } : {}), brief: ok };
    }
  }

  const checks = list(r.check);
  const check: CheckName[] = [];
  for (const c of checks) {
    if (!(CHECKS as readonly unknown[]).includes(c)) bad(`unknown check ${String(c)} (checks: ${CHECKS.join(", ")})`);
    else if (FILE_CHECKS.includes(c as CheckName) && when.kind !== "file") bad(`check ${c} reads the file the step wrote, so it needs \`when: { file: … }\``);
    else if (when.kind === "prompt" || when.kind === "skill") bad(`checks run at file, command or stop steps, not when a ${when.kind} starts (${c})`);
    else check.push(c as CheckName);
  }
  const onFail = r.on_fail ?? "warn";
  if (onFail !== "block" && onFail !== "warn") bad("`on_fail` is block or warn");
  if (!tell && !check.length) {
    bad("does nothing: give it a `tell`, a `check`, or both");
    return undefined;
  }
  return { name, when, ...(tell ? { tell } : {}), check, onFail: onFail === "block" ? "block" : "warn", ...(preset ? { preset } : {}) };
}

/** The steps from a raw config mapping (`presets` and `workflow`). */
export function parseWorkflow(raw: Record<string, unknown>): Workflow {
  const problems: string[] = [];
  const presets = list(raw.presets).filter((p): p is string => {
    if (typeof p === "string" && PRESETS[p]) return true;
    problems.push(`unknown preset ${String(p)} (presets: ${Object.keys(PRESETS).join(", ")})`);
    return false;
  });
  const own = raw.workflow ?? {};
  if (typeof own !== "object" || own === null || Array.isArray(own)) {
    problems.push("`workflow` must be a mapping of step names to steps");
    return { steps: [], presets, problems };
  }
  const entries = new Map<string, { raw: unknown; preset?: string }>();
  for (const p of presets) for (const [name, step] of Object.entries(PRESETS[p])) entries.set(name, { raw: step, preset: p });
  for (const [name, step] of Object.entries(own)) {
    if (step === false || step === "off" || step === null) entries.delete(name);
    else entries.set(name, { raw: step });
  }
  const steps: WorkflowStep[] = [];
  for (const [name, e] of entries) {
    const step = parseStep(name, e.raw, e.preset, problems);
    if (step) steps.push(step);
  }
  return { steps, presets, problems };
}

export function loadWorkflow(root: string): Workflow {
  const path = join(root, CONFIG_FILE);
  let raw: unknown;
  try {
    raw = existsSync(path) ? (parseYaml(readFileSync(path, "utf8")) ?? {}) : {};
  } catch (e) {
    return { steps: [], presets: [], problems: [`${CONFIG_FILE}: ${(e as Error).message}`] };
  }
  return parseWorkflow(typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {});
}

// ── Events ──────────────────────────────────────────────────────────────────

/** Something Codemap saw happen in a session. `text` is what came with it, for finding named components. */
export type WorkflowEvent =
  | { kind: "prompt"; text: string }
  | { kind: "skill"; name: string; text?: string }
  | { kind: "file"; path: string }
  | { kind: "command"; command: string }
  | { kind: "stop" };

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const norm = (s: string) => s.trim().replace(/^\//, "").toLowerCase();

/**
 * Skill names match with or without the plugin prefix: `core:epic-planner` and `epic-planner` match each other
 * (two different plugins' prefixes don't). `*` matches anything.
 */
function skillMatches(pattern: string, name: string): boolean {
  const p = norm(pattern);
  const n = norm(name);
  const re = (s: string) => new RegExp(`^${s.split("*").map(escape).join(".*")}$`);
  const bare = (s: string) => s.slice(s.lastIndexOf(":") + 1);
  if (re(p).test(n)) return true;
  return (!p.includes(":") || !n.includes(":")) && re(bare(p)).test(bare(n));
}

/** A command pattern matches as whole words anywhere a command starts: `gh pr create` in `cd x && gh pr create --fill`. */
function commandMatches(pattern: string, command: string): boolean {
  const words = pattern.trim().split(/\s+/).map(escape).join("\\s+");
  return new RegExp(`(^|[;&|(\`]|\\$\\()\\s*(?:\\w+=\\S*\\s+)*${words}(\\s|$|[;&|)])`).test(command);
}

/** Globs match repo paths; a glob starting with `/` or `~/` matches the absolute path (plans kept outside the repo). */
function fileMatches(root: string, pattern: string, path: string): boolean {
  const abs = isAbsolute(path) ? path : join(root, path);
  if (pattern.startsWith("/") || pattern.startsWith("~/")) {
    const glob = pattern.startsWith("~/") ? join(homedir(), pattern.slice(2)) : pattern;
    return matcher([toPosix(glob)])(toPosix(abs));
  }
  const rel = toPosix(relative(root, abs));
  return !rel.startsWith("..") && !isAbsolute(rel) && matcher([pattern])(rel);
}

export function stepMatches(root: string, step: WorkflowStep, event: WorkflowEvent): boolean {
  if (step.when.kind !== event.kind) return false;
  const ps = step.when.patterns;
  switch (event.kind) {
    case "stop":
      return true;
    case "skill":
      return ps.some((p) => skillMatches(p, event.name));
    case "command":
      return ps.some((p) => commandMatches(p, event.command));
    case "file":
      return ps.some((p) => fileMatches(root, p, event.path));
    case "prompt":
      return ps.some((p) => new RegExp(p, "i").test(event.text));
  }
}

/** A prompt that starts with `/name` invokes that skill or command too. */
export function promptEvents(text: string): WorkflowEvent[] {
  const events: WorkflowEvent[] = [{ kind: "prompt", text }];
  const m = /^\s*\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(text);
  if (m) events.unshift({ kind: "skill", name: m[1], text: m[2] ?? "" });
  return events;
}

// ── Tell ────────────────────────────────────────────────────────────────────

const MAX_TELL_CHARS = 16_000;
const MAX_NAMED = 3;

const mentions = (text: string, term: string, min: number) =>
  term.length >= min && new RegExp(`(^|[^\\w/-])${escape(term)}($|[^\\w/-])`, "i").test(text);

/** Components a text names: by ID (`orders`, `orders/fulfilment`, `orders#refund-on-cancel`) or label, whole words. */
export function componentsNamedIn(text: string, components: Component[]): Component[] {
  return components.filter((b) => {
    const last = b.id.split("/").pop()!;
    return (
      mentions(text, b.id, b.id.includes("/") ? 1 : 3) ||
      mentions(text, b.label, 4) ||
      (last !== b.id && mentions(text, last, 6)) ||
      (b.goals ?? []).some((g) => mentions(text, `${b.id}#${g.id}`, 1))
    );
  });
}

function outermost(ids: string[]): string[] {
  return ids.filter((id) => !ids.some((o) => o !== id && id.startsWith(o + "/")));
}

/** The text the event brings with it: a prompt or skill's arguments, the file written (its path and content). */
function eventText(root: string, event: WorkflowEvent): string {
  if (event.kind === "prompt") return event.text;
  if (event.kind === "skill") return event.text ?? "";
  if (event.kind === "command") return event.command;
  if (event.kind === "file") {
    const abs = isAbsolute(event.path) ? event.path : join(root, event.path);
    try {
      return `${event.path}\n${readFileSync(abs, "utf8").slice(0, 200_000)}`;
    } catch {
      return event.path;
    }
  }
  return "";
}

/** What Claude is told at this step: the step's text, then the briefs it asks for. */
export function tellText(root: string, step: WorkflowStep, event: WorkflowEvent, input: BriefInput = loadBriefInput(root)): string | undefined {
  if (!step.tell) return undefined;
  const parts = [`Codemap, workflow step \`${step.name}\`${step.tell.text ? `: ${step.tell.text}` : "."}`];
  const text = eventText(root, event);
  for (const kind of step.tell.brief) {
    if (kind === "system") parts.push(systemBrief(input).trim());
    if (kind === "named") {
      const named = outermost(componentsNamedIn(text, input.map.components).map((b) => b.id));
      // A file written inside a component names that component.
      if (event.kind === "file") {
        const rel = toPosix(relative(root, isAbsolute(event.path) ? event.path : join(root, event.path)));
        const owner = rel.startsWith("..") ? undefined : resolveOwnership(input.map, [rel], loadConfig(root)).owner.get(rel);
        if (owner && !named.includes(owner)) named.unshift(owner);
      }
      if (!named.length) {
        parts.push("No component is named yet. Once you know which components this work touches, load each one's brief with `codemap brief <component>` before changing it.");
      }
      for (const id of named.slice(0, MAX_NAMED)) parts.push(componentBrief(input, id).trim());
      if (named.length > MAX_NAMED) parts.push(`Also named: ${named.slice(MAX_NAMED).map((id) => `\`${id}\``).join(", ")}; load with \`codemap brief <component>\`.`);
    }
    if (kind === "change") {
      const changes = input.map.changes.filter((c) => mentions(text, c.id, 1));
      if (!changes.length) {
        parts.push(
          input.map.changes.length
            ? `Changes in the map: ${input.map.changes.map((c) => `\`${c.id}\` (${c.title})`).join(", ")}. \`codemap brief --change <id>\` gives one's whole design.`
            : "No change is being designed in the map yet.",
        );
      }
      for (const c of changes.slice(0, MAX_NAMED)) parts.push(changeBrief(input, c.id).trim());
    }
  }
  const out = parts.join("\n\n---\n\n");
  return out.length <= MAX_TELL_CHARS ? out : `${out.slice(0, MAX_TELL_CHARS)}\n\n… (truncated; run the \`codemap brief\` commands above)`;
}

// ── Checks ──────────────────────────────────────────────────────────────────

export interface CheckResult {
  check: CheckName;
  ok: boolean;
  /** What's wrong, one line each; or, when ok, notes worth knowing. */
  problems: string[];
}

const MAX_PROBLEMS = 10;

/** `changed`: the files changed in this branch (against HEAD, or `base`) pass `codemap check`. */
export async function checkChanged(root: string, base?: string): Promise<CheckResult> {
  const files = changedFiles(root, base);
  if (!files.length) return { check: "changed", ok: true, problems: [] };
  const a = await analyze(root, { files, unbuilt: !base });
  const errors = a.findings.filter((f) => f.severity === "error");
  const problems = errors.slice(0, MAX_PROBLEMS).map((f) => `[${f.check}] ${f.message}`);
  if (errors.length > MAX_PROBLEMS) problems.push(`… and ${errors.length - MAX_PROBLEMS} more (run \`codemap check --changed\`)`);
  return { check: "changed", ok: !errors.length, problems };
}

/** The `## Architecture` section of a markdown document (any heading level), up to the next heading as high. */
export function architectureSection(text: string): string | undefined {
  const lines = text.split("\n");
  let fenced = false;
  let start = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) fenced = !fenced;
    if (fenced) continue;
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(lines[i]);
    if (!h) continue;
    if (start < 0 && /^architecture\b/i.test(h[2])) {
      start = i;
      level = h[1].length;
    } else if (start >= 0 && h[1].length <= level) return lines.slice(start, i).join("\n");
  }
  return start < 0 ? undefined : lines.slice(start).join("\n");
}

/**
 * `plan-architecture`: the plan has an Architecture section. One made by `codemap brief --change <id> --format doc`
 * must still match the change (same digest); one written by hand must name at least one real component.
 */
export function checkPlanArchitecture(root: string, file: string, input: BriefInput = loadBriefInput(root)): CheckResult {
  const fail = (problems: string[]): CheckResult => ({ check: "plan-architecture", ok: false, problems });
  let text: string;
  try {
    text = readFileSync(isAbsolute(file) ? file : join(root, file), "utf8");
  } catch {
    return fail([`can't read ${file}`]);
  }
  const section = architectureSection(text);
  const how =
    "Add an `## Architecture` section: for a change, the output of `codemap brief --change <id> --format doc`; if the work stays inside existing components, name them there.";
  if (!section) return fail([`${file} has no Architecture section. ${how}`]);
  const marker = new RegExp(`<!--\\s*${escape(ARCH_MARKER)}\\s+([^>]*?)\\s*-->`).exec(section);
  if (marker) {
    const attrs = Object.fromEntries([...marker[1].matchAll(/(\w+)=(\S+)/g)].map((m) => [m[1], m[2]]));
    const id = attrs.change;
    if (id) {
      if (!input.map.changes.some((c) => c.id === id)) {
        return { check: "plan-architecture", ok: true, problems: [`change ${id} is no longer in the map (built and closed, or renamed): the section is a record now`] };
      }
      const now = changeDigest(input.map, id);
      if (attrs.digest && attrs.digest !== now) {
        return fail([`the Architecture section is out of date: change ${id} has changed since it was exported. Regenerate it with \`codemap brief --change ${id} --format doc\` and replace the section.`]);
      }
      return { check: "plan-architecture", ok: true, problems: [] };
    }
  }
  const named = componentsNamedIn(section, input.map.components);
  if (!named.length) return fail([`the Architecture section in ${file} names no component of the map. ${how}`]);
  return { check: "plan-architecture", ok: true, problems: [] };
}

/** `[orders]`, `[orders#goal]`, `[none]`: the tags a task can carry. */
const TAG = /\[([\w./#-]+)\]/g;
const PATH = /(?:^|[\s`'"(])((?:\.\/)?[\w@.-]+(?:\/[\w@.*-]+)+\.\w+)/g;

/**
 * `task-components`: each task (a `- [ ]` checklist item) names the component its code goes in (an ID or label,
 * a `[component]` tag, or a file path a component covers), and every `Components:` line names real components.
 * `[none]` marks a task that belongs to no component, e.g. setup.
 */
export function checkTaskComponents(root: string, file: string, input: BriefInput = loadBriefInput(root)): CheckResult {
  const fail = (problems: string[]): CheckResult => ({ check: "task-components", ok: false, problems });
  let text: string;
  try {
    text = readFileSync(isAbsolute(file) ? file : join(root, file), "utf8");
  } catch {
    return fail([`can't read ${file}`]);
  }
  const { components } = input.map;
  const ids = new Set(components.map((b) => b.id));
  const config = loadConfig(root);
  const known = (ref: string) => {
    const [id, goal] = ref.split("#");
    const b = components.find((c) => c.id === id || c.label.toLowerCase() === id.toLowerCase());
    return !!b && (!goal || !!b.goals?.some((g) => g.id === goal));
  };
  const problems: string[] = [];
  let named = 0;
  for (const m of text.matchAll(/^\s*(?:[-*]\s*)?\**components?\**\s*:\s*(.+)$/gim)) {
    for (const ref of m[1].split(/[,;]/).map((s) => s.replace(/[`*[\]]/g, "").trim()).filter(Boolean)) {
      if (/^(none|n\/a|-)$/i.test(ref)) continue;
      if (known(ref)) named++;
      else problems.push(`Components: ${ref} isn't a component in the map (components: ${[...ids].join(", ")})`);
    }
  }
  const tasks = [...text.matchAll(/^\s*[-*]\s+\[[ xX]\]\s+(.+)$/gm)].map((m) => m[1].trim());
  const loose: string[] = [];
  for (const task of tasks) {
    const tags = [...task.matchAll(TAG)].map((m) => m[1]);
    if (tags.some((t) => t.toLowerCase() === "none")) continue;
    const bad = tags.filter((t) => (t.includes("/") || t.includes("#") || ids.has(t.split("#")[0])) && !known(t));
    for (const t of bad) problems.push(`task "${oneLine(task)}" names [${t}], which isn't a component or open goal in the map`);
    if (bad.length) continue;
    const paths = [...task.matchAll(PATH)].map((m) => m[1].replace(/^\.\//, ""));
    const owned = paths.length ? resolveOwnership(input.map, paths, config).owner.size > 0 : false;
    if (tags.some(known) || owned || componentsNamedIn(task, components).length) named++;
    else loose.push(task);
  }
  for (const task of loose.slice(0, MAX_PROBLEMS)) problems.push(`task names no component: "${oneLine(task)}" (tag it, e.g. [${components[0]?.id ?? "component"}], or [none])`);
  if (loose.length > MAX_PROBLEMS) problems.push(`… and ${loose.length - MAX_PROBLEMS} more tasks without a component`);
  if (!tasks.length && !named && !problems.length) problems.push(`${file} names no component: add a \`Components:\` line, or tag each task with its component`);
  return problems.length ? fail(problems) : { check: "task-components", ok: true, problems: [] };
}

function oneLine(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max - 1) + "…" : flat;
}

export async function runCheck(root: string, check: CheckName, event: WorkflowEvent, input?: BriefInput): Promise<CheckResult> {
  if (check === "changed") return checkChanged(root);
  if (event.kind !== "file") return { check, ok: false, problems: [`${check} needs a file`] };
  return check === "plan-architecture" ? checkPlanArchitecture(root, event.path, input) : checkTaskComponents(root, event.path, input);
}

// ── Running steps ───────────────────────────────────────────────────────────

export interface StepOutcome {
  step: WorkflowStep;
  tell?: string;
  checks: CheckResult[];
}

/** Run every step the events match: what Claude is told and what the checks found. */
export async function runSteps(root: string, workflow: Workflow, events: WorkflowEvent[], opts: { told?: Set<string> } = {}): Promise<StepOutcome[]> {
  const out: StepOutcome[] = [];
  const done = new Set<string>();
  let input: BriefInput | undefined;
  for (const step of workflow.steps) {
    const event = events.find((e) => stepMatches(root, step, e));
    if (!event || done.has(step.name)) continue;
    done.add(step.name);
    input ??= loadBriefInput(root);
    // Tell once per step and subject (file, skill) per session; checks run every time.
    const key = `${step.name}:${event.kind === "file" ? event.path : event.kind === "skill" ? event.name : event.kind === "command" ? "" : event.kind}`;
    const tell = opts.told?.has(key) ? undefined : tellText(root, step, event, input);
    if (tell) opts.told?.add(key);
    const checks: CheckResult[] = [];
    for (const c of step.check) checks.push(await runCheck(root, c, event, input));
    out.push({ step, ...(tell ? { tell } : {}), checks });
  }
  return out;
}

// ── Claude Code hooks ───────────────────────────────────────────────────────

export type HookMode = "prompt" | "pre" | "post" | "stop";

/** What Claude Code sends a hook on stdin (the fields used here). */
export interface HookInput {
  session_id?: string;
  cwd?: string;
  prompt?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  stop_hook_active?: boolean;
}

const FILE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

/** The events a hook call stands for. */
export function hookEvents(root: string, mode: HookMode, input: HookInput): WorkflowEvent[] {
  const ti = input.tool_input ?? {};
  if (mode === "prompt") return typeof input.prompt === "string" && input.prompt.trim() ? promptEvents(input.prompt) : [];
  if (mode === "pre") return input.tool_name === "Bash" && typeof ti.command === "string" ? [{ kind: "command", command: ti.command }] : [];
  if (mode === "post") {
    if (input.tool_name === "Skill" && typeof ti.skill === "string") return [{ kind: "skill", name: ti.skill, text: typeof ti.args === "string" ? ti.args : "" }];
    const file = ti.file_path ?? ti.notebook_path;
    if (input.tool_name && FILE_TOOLS.has(input.tool_name) && typeof file === "string") {
      return [{ kind: "file", path: isAbsolute(file) ? file : resolve(input.cwd ?? root, file) }];
    }
    return [];
  }
  return input.stop_hook_active ? [] : [{ kind: "stop" }];
}

function toldPath(sessionId: string | undefined): string | undefined {
  return sessionId ? join(tmpdir(), `codemap-workflow-${String(sessionId).replace(/[^\w-]/g, "_")}.json`) : undefined;
}

function failureText(outcomes: StepOutcome[], onFail: "block" | "warn"): string {
  return outcomes
    .flatMap((o) =>
      o.checks
        .filter((c) => !c.ok && o.step.onFail === onFail)
        .map((c) => `Codemap, workflow step \`${o.step.name}\`: check ${c.check} failed:\n${c.problems.map((p) => `- ${p}`).join("\n")}`),
    )
    .join("\n\n");
}

/**
 * Run the workflow for one hook call and return the hook's JSON output, or undefined to stay quiet.
 * prompt (UserPromptSubmit): tell. pre (PreToolUse on Bash): tell, and a blocking check denies the command.
 * post (PostToolUse on Skill and file writes): tell; a blocking check sends the failure back as a block.
 * stop (Stop): tell or a blocking failure keeps Claude going (once in a row); a warning shows to the user.
 */
export async function workflowHook(root: string, mode: HookMode, input: HookInput): Promise<object | undefined> {
  const workflow = loadWorkflow(root);
  if (!workflow.steps.length) return undefined;
  const events = hookEvents(root, mode, input);
  if (!events.length) return undefined;
  const path = toldPath(input.session_id);
  let told: Set<string> | undefined;
  if (path) {
    try {
      told = new Set(existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as string[]) : []);
    } catch {
      told = new Set();
    }
  }
  const outcomes = await runSteps(root, workflow, events, { told });
  if (!outcomes.length) return undefined;
  if (path && told) {
    try {
      writeFileSync(path, JSON.stringify([...told]));
    } catch {
      // Without the state file a step may tell twice; never fail the hook over it.
    }
  }
  const tells = outcomes.map((o) => o.tell).filter((t): t is string => !!t).join("\n\n---\n\n");
  const blocking = failureText(outcomes, "block");
  const warnings = failureText(outcomes, "warn");
  const context = [tells, warnings].filter(Boolean).join("\n\n---\n\n");

  if (mode === "prompt") return context ? { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: context } } : undefined;
  if (mode === "pre") {
    if (blocking) {
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: `${blocking}\n\nNot run. Fix these first (change the code, not the map, unless the user agrees a map change), then run it again.${tells ? `\n\n${tells}` : ""}`,
        },
      };
    }
    return context ? { hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: context } } : undefined;
  }
  if (mode === "post") {
    const out: Record<string, unknown> = {};
    if (blocking) Object.assign(out, { decision: "block", reason: blocking });
    if (context) out.hookSpecificOutput = { hookEventName: "PostToolUse", additionalContext: context };
    return Object.keys(out).length ? out : undefined;
  }
  // stop
  const reason = [blocking, tells].filter(Boolean).join("\n\n---\n\n");
  if (reason) return { decision: "block", reason, ...(warnings ? { systemMessage: warnings } : {}) };
  return warnings ? { systemMessage: warnings } : undefined;
}

/** One line per step, for `codemap workflow`. */
export function describeWhen(when: When): string {
  if (when.kind === "stop") return "Claude finishes (stop)";
  const ps = when.patterns.map((p) => `\`${p}\``).join(" or ");
  return { skill: `skill ${ps} starts`, file: `a file matching ${ps} is written`, command: `command ${ps} is about to run`, prompt: `a prompt matches ${ps}` }[when.kind];
}
