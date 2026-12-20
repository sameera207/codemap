// L4 (C4 levels spec): a component's code opens in the user's own editor, not a diagram. These helpers decide
// what to open and the command that opens it; the editor app's main process runs it (the renderer never spawns).
import { basename } from "node:path";

/** At most this many files open one by one; past it, the folder holding most of them opens instead. */
export const MAX_OPEN_FILES = 20;

export interface OpenPlan {
  /** Repo-relative paths to open: one folder, or up to `MAX_OPEN_FILES` files. */
  paths: string[];
  kind: "folder" | "files";
  /** Said to the user when the plan isn't exactly what they asked for (too many files). */
  notice?: string;
}

const dirOf = (f: string) => (f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : ".");

/** `src/orders/**` (or `src/orders/`) → `src/orders`; anything else (a file, a pattern, a negation) → undefined. */
function coverFolder(cover: string): string | undefined {
  const m = /^([^*?[\]{}!]+?)\/(?:\*\*(?:\/\*)?)?$/.exec(cover);
  return m ? m[1] : undefined;
}

/**
 * What opening a component's code opens: its folder when its covers resolve to one folder, otherwise its files, up
 * to 20; past 20, the folder that holds most of them, with a notice saying so. Nothing when it owns no files.
 */
export function openPlan(covers: string[], files: string[]): OpenPlan | undefined {
  const folders = [...new Set(covers.map(coverFolder))];
  if (covers.length && folders.length === 1 && folders[0]) return { kind: "folder", paths: [folders[0]] };
  if (!files.length) return undefined;
  if (files.length <= MAX_OPEN_FILES) return { kind: "files", paths: [...files].sort() };
  const counts = new Map<string, number>();
  for (const f of files) counts.set(dirOf(f), (counts.get(dirOf(f)) ?? 0) + 1);
  const [folder, n] = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  return {
    kind: "folder",
    paths: [folder],
    notice: `Opened ${folder}, which holds ${n} of its ${files.length} files: too many to open one by one.`,
  };
}

/** One thing to open: an absolute path, and a line for a file opened at a violation. */
export interface OpenTarget {
  path: string;
  line?: number;
}

export interface EditorCommand {
  command: string;
  args: string[];
}

/** Editors that need a terminal: opening them from the app would start them with nowhere to draw. */
const TERMINAL_EDITORS = new Set(["vi", "vim", "nvim", "nano", "pico", "micro", "hx", "helix", "kak", "joe", "ne", "ed", "emacs"]);

/** Split a command line on whitespace, keeping "double" or 'single' quoted parts together. */
function splitCommand(line: string): string[] {
  return (line.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((p) => p.replace(/^(["'])(.*)\1$/, "$2"));
}

/** Arguments that open `targets` in a known editor: VS Code and Cursor take `-g file:line`, Zed takes `file:line`. */
function knownArgs(name: string, targets: OpenTarget[]): string[] | undefined {
  if (name === "code" || name === "cursor") return targets.flatMap((t) => (t.line ? ["-g", `${t.path}:${t.line}`] : [t.path]));
  if (name === "zed") return targets.map((t) => (t.line ? `${t.path}:${t.line}` : t.path));
  return undefined;
}

/**
 * The command that opens `targets`, from the first that's set: `editor` in `.codemap/config.yaml` (`code`, `cursor`,
 * `zed`, or a command with `{files}`), then `$VISUAL`, then `$EDITOR`. Undefined means the OS default (the caller opens
 * each path with it). Editors that need a terminal (vim, nano, …) are passed over, since the app has none.
 */
export function editorCommand(setting: string | undefined, env: Record<string, string | undefined>, targets: OpenTarget[]): EditorCommand | undefined {
  for (const candidate of [setting, env.VISUAL, env.EDITOR]) {
    const line = candidate?.trim();
    if (!line) continue;
    const parts = splitCommand(line);
    const [command, ...rest] = parts;
    const name = basename(command);
    if (TERMINAL_EDITORS.has(name) && !rest.includes("{files}")) continue;
    if (rest.includes("{files}")) {
      const paths = targets.map((t) => t.path);
      return { command, args: rest.flatMap((p) => (p === "{files}" ? paths : [p])) };
    }
    const known = knownArgs(name, targets);
    return { command, args: [...rest, ...(known ?? targets.map((t) => t.path))] };
  }
  return undefined;
}
