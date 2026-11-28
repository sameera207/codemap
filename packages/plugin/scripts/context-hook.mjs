#!/usr/bin/env node
// Claude Code hook: give Claude the part of the architecture it's about to work on, not all of it.
//   session  SessionStart: a one-line index of the components, and how to load an area
//   prompt   UserPromptSubmit: work out the area from the prompt (component names or IDs, file or folder
//            paths) and add those components' briefs (`codemap brief <component>`), each once per session
// Does nothing outside a Codemap repo (no `.codemap/`) or when the CLI isn't installed.
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { findCli, findRoot, codemap, readInput } from "./codemap-cli.mjs";

const MAX_PROMPT_CHARS = 16_000;
const MAX_BRIEFS = 3;
const MAX_PATHS = 8;
/** Shorter names match too many ordinary words. */
const MIN_TERM = 4;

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

/** The index: component IDs and names only. Areas load on demand. */
export function sessionIndex(components) {
  // Show the label only when it says more than the ID (ignoring case and punctuation).
  const norm = (t) => t.toLowerCase().replace(/[^a-z0-9]/g, "");
  const name = (b) => (norm(b.label) === norm(b.id.split("/").pop()) ? `\`${b.id}\`` : `\`${b.id}\` (${b.label})`);
  const planned = components.filter((b) => b.status === "planned");
  return [
    `Codemap architecture map: this repo's code is divided into components: ${components.map(name).join(", ")}.`,
    planned.length ? `Planned, not built yet: ${planned.map((b) => `\`${b.id}\``).join(", ")}.` : "",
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
  const components = listComponents(cli, root);
  if (components?.length) emit("SessionStart", sessionIndex(components));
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
  const names = (b) => [...new Set([b.id, b.id.split("/").pop(), b.label])];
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
  const fresh = area.filter((id) => !seen.has(id)).slice(0, MAX_BRIEFS);
  if (!fresh.length) return 0;

  const briefs = fresh.map((id) => ({ id, r: codemap(cli, root, ["brief", id]) })).filter(({ r }) => r.code === 0 && r.stdout.trim());
  if (!briefs.length) return 0;
  for (const { id } of briefs) seen.add(id);
  writeSeen(statePath, seen);

  const ids = briefs.map(({ id }) => `\`${id}\``).join(", ");
  const intro =
    `Codemap: this work touches ${ids}. Here ${briefs.length === 1 ? "is its brief" : "are their briefs"}: where the code goes, ` +
    "what it may depend on, who uses it and the rules. Follow it whichever skill plans or builds the work; load other areas with `codemap brief <component>` if the work spreads.";
  emit("UserPromptSubmit", clip(`${intro}\n\n${briefs.map(({ r }) => r.stdout.trim()).join("\n\n---\n\n")}`, MAX_PROMPT_CHARS, "run `codemap brief <component>`"));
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
  return 0;
}

// Run as a hook; stay importable for tests.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
