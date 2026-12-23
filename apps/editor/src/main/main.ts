import { existsSync, mkdirSync, readFileSync, rmSync, statSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from "electron";
import {
  analyze,
  componentBrief,
  checkConnect,
  connectComponents,
  disconnectComponents,
  keepLine,
  removalRefs,
  stillUsedMessage,
  planRemoval,
  setLineNote,
  type LineRef,
  type RemovalGoal,
  loadBriefInput,
  checkNewComponentId,
  createComponent,
  deleteComponent,
  checkMoveComponent,
  moveComponent,
  planDeleteComponent,
  type NestedChoice,
  findRepoRoot,
  hasStateDir,
  isCodemapHome,
  previewCovers,
  toCover,
  updateComponent,
  editGoal,
  changeBrief,
  checkChangeId,
  createChange,
  updateChange,
  finishChange,
  type ComponentUpdate,
  type GoalEdit,
  type NewComponent,
  saveCodebase,
  removeCodebase,
  checkCodebaseId,
  type CodebaseSpec,
  editNote,
  type NoteEdit,
  EDITOR_DESCRIBE_FILE,
  EDITOR_DESCRIBED_FILE,
  EDITOR_DONE_FILE,
  EDITOR_FOCUS_FILE,
  EDITOR_PID_FILE,
  EDITOR_WAITING_FILE,
  componentStructure,
  coversForFiles,
  groupingClean,
  tryGrouping,
  writeGrouping,
  type Analysis,
  type GroupSpec,
  listRepoFiles, loadMap, loadConfig, matcher, STATE_DIR,
  LAYOUT_FILE,
  VIEW_FILE,
  readLayout,
  readSavedView,
  saveLayoutPosition,
  saveLayoutSize,
  saveView,
  type Position,
  type Size,
  type SavedView,
  editorCommand,
  openPlan,
  type OpenTarget,
  assembleWorkspace,
  createWorkspace,
  fetchWorkspace,
  initMap,
  joinWorkspace,
  listWorkspaces,
  readWorkspace,
  registerWorkspace,
  removeWorkspaceRepo,
  saveWorkspaceRepo,
  workspacesForRepo,
  WORKSPACE_FILE,
  type WorkspaceRepoSpec,
  approveUse,
  connectAcross,
  remoteTarget,
  linkPlannedRepo,
  plannedRoot,
  guessMine,
  moveToRepo,
  planMove,
  prStatus,
} from "@codemap/core";
import { execFileSync, spawn } from "node:child_process";
import type { CoverResult, DescribeGroup, EditorState, RecentMap } from "../shared/state.js";
import { startAutoUpdate } from "./update.js";
import { ownerIndex, recordChanges, type Snapshot } from "./changes.js";

const here = dirname(fileURLToPath(import.meta.url));
// Changes under these never affect the map or checks.
const IGNORED = /(^|\/)(\.git|node_modules|dist|bundle|\.turbo|out)(\/|$)/;
const DEBOUNCE_MS = 300;
// While files keep changing (Claude building, say), re-check at most this often.
const REFRESH_EVERY_MS = 5000;

let win: BrowserWindow | undefined;
let watcher: FSWatcher | undefined;
let wsWatcher: FSWatcher | undefined;
let state: EditorState | undefined;

function repoArg(): string | undefined {
  const argv = process.argv;
  const i = argv.indexOf("--repo");
  if (i >= 0 && argv[i + 1]) return resolve(argv[i + 1]);
  const eq = argv.find((a) => a.startsWith("--repo="));
  return eq ? resolve(eq.slice("--repo=".length)) : undefined;
}

/** `--<name> <value>` or `--<name>=<value>` on the command line. */
function valueArg(name: string): string | undefined {
  const argv = process.argv;
  const i = argv.indexOf(`--${name}`);
  if (i >= 0 && argv[i + 1]) return argv[i + 1];
  const eq = argv.find((a) => a.startsWith(`--${name}=`));
  return eq ? eq.slice(name.length + 3) : undefined;
}

/**
 * The file that changed last, for an editor opened from a Claude session (C4 levels spec, Starting level, rule 2):
 * the newest live change, else the most recently written uncommitted file in git. Undefined when nothing has changed.
 */
function lastChangedFile(root: string): string | undefined {
  const live = state?.changes?.find((c) => c.kind !== "deleted");
  if (live) return live.file;
  try {
    const out = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: root, encoding: "utf8", timeout: 5000 });
    const files = out
      .split("\n")
      .filter((l) => l.length > 3 && !l.startsWith(" D") && !l.startsWith("D "))
      .map((l) => l.slice(3).replace(/^.* -> /, "").replace(/^"(.*)"$/, "$1"))
      .filter((f) => !f.startsWith(".codemap/"));
    let best: { file: string; at: number } | undefined;
    for (const file of files) {
      const at = statSync(join(root, file), { throwIfNoEntry: false })?.mtimeMs ?? 0;
      if (!best || at > best.at) best = { file, at };
    }
    return best?.file;
  } catch {
    return undefined;
  }
}

/** What the editor opens on: a change, a container or component (`select`), or the file Claude changed last. */
interface FocusRequest {
  change?: string | null;
  select?: string;
  /** 2: the containers view (`codemap open --level 2`). */
  level?: 2;
  fromClaude?: boolean;
}

/** Show a change, a node or the last change (or just the map) and bring the window forward. */
function focusOn(req: FocusRequest): void {
  if (!state) return;
  const file = req.fromClaude && !req.change && !req.select ? lastChangedFile(state.root) : undefined;
  state = { ...state, focus: { change: req.change ?? undefined, select: req.select, file, ...(req.level === 2 ? { level: 2 as const } : {}), at: Date.now() } };
  send();
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    app.focus({ steal: true });
  }
}

/** A focus request `codemap open --change` left for this editor: act on it once, then delete it. */
function takeFocusRequest(root: string): void {
  const path = join(root, EDITOR_FOCUS_FILE);
  if (!existsSync(path)) return;
  let req: FocusRequest = {};
  try {
    req = JSON.parse(readFileSync(path, "utf8")) as FocusRequest;
  } catch {
    // a half-written file: still bring the window forward
  }
  rmSync(path, { force: true });
  focusOn(req);
}

const alive = (pid: unknown) => {
  if (typeof pid !== "number") return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * The change Claude is waiting on (`codemap open --change <id> --wait`), if any: the editor shows Done for
 * it. `stalled`: the waiting process is gone (Claude Code timed it out, say), so the engineer has to type
 * "continue" in Claude Code after Done.
 */
function readWaiting(root: string): EditorState["waiting"] {
  try {
    const w = JSON.parse(readFileSync(join(root, EDITOR_WAITING_FILE), "utf8")) as { change?: unknown; pid?: unknown };
    return typeof w.change === "string" ? { change: w.change, stalled: !alive(w.pid) } : undefined;
  } catch {
    return undefined;
  }
}

let waitPoll: NodeJS.Timeout | undefined;

function updateWaiting(root: string): void {
  if (!state || state.root !== root) return;
  const waiting = readWaiting(root);
  // A wait can stop without touching any file: check on it while one is on record.
  clearInterval(waitPoll);
  waitPoll = waiting && !waiting.stalled ? setInterval(() => updateWaiting(root), 3000) : undefined;
  if (waiting?.change === state.waiting?.change && waiting?.stalled === state.waiting?.stalled) return;
  state = { ...state, waiting };
  send();
}

/**
 * A grouping waiting to be described (`codemap open --describe <component>`), if any: the editor opens the Describe
 * dialog on it. `waiting`: a Claude session is waiting on it (`--wait`); `stalled`: that wait has stopped.
 */
function readDescribe(root: string): EditorState["describe"] {
  try {
    const d = JSON.parse(readFileSync(join(root, EDITOR_DESCRIBE_FILE), "utf8")) as { component?: unknown; groups?: unknown; description?: unknown; pid?: unknown; at?: unknown };
    if (typeof d.component !== "string") return undefined;
    return {
      component: d.component,
      ...(Array.isArray(d.groups) ? { groups: d.groups as GroupSpec[] } : {}),
      ...(typeof d.description === "string" ? { description: d.description } : {}),
      waiting: d.pid !== undefined,
      stalled: d.pid !== undefined && !alive(d.pid),
      at: typeof d.at === "number" ? d.at : 0,
    };
  } catch {
    return undefined;
  }
}

let describePoll: NodeJS.Timeout | undefined;

function updateDescribe(root: string): void {
  if (!state || state.root !== root) return;
  const describe = readDescribe(root);
  clearInterval(describePoll);
  describePoll = describe?.waiting && !describe.stalled ? setInterval(() => updateDescribe(root), 3000) : undefined;
  const before = state.describe;
  if (JSON.stringify(describe) === JSON.stringify(before)) return;
  state = { ...state, describe };
  send();
  // A new proposal: bring the window forward for it.
  if (describe && describe.at !== before?.at && win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    app.focus({ steal: true });
  }
}

/** Settle a describe proposal: tell a waiting Claude session what happened, and clear it. */
function settleDescribe(root: string, outcome: Record<string, unknown> & { component: string }): void {
  const pending = readDescribe(root);
  if (pending?.component === outcome.component) rmSync(join(root, EDITOR_DESCRIBE_FILE), { force: true });
  mkdirSync(dirname(join(root, EDITOR_DESCRIBED_FILE)), { recursive: true });
  writeFileSync(join(root, EDITOR_DESCRIBED_FILE), JSON.stringify(outcome));
  updateDescribe(root);
}

/** The dialog's groups as specs: a group keeps its proposed covers until its files change. */
function groupSpecs(analysis: Pick<Analysis, "filesByComponent" | "unmapped">, groups: DescribeGroup[]): GroupSpec[] {
  return groups.map((g) => ({
    id: g.id,
    label: g.label,
    ...(g.description?.trim() ? { description: g.description.trim() } : {}),
    covers: g.covers ?? coversForFiles(analysis, g.files ?? []),
  }));
}

/** Tell `codemap open` this repo has an editor, so it reuses this one. */
function claimRepo(root: string): void {
  try {
    mkdirSync(dirname(join(root, EDITOR_PID_FILE)), { recursive: true });
    writeFileSync(join(root, EDITOR_PID_FILE), JSON.stringify({ pid: process.pid }));
  } catch {
    // not worth failing an open over
  }
}

function releaseRepo(root: string | undefined): void {
  if (!root) return;
  try {
    const path = join(root, EDITOR_PID_FILE);
    if (existsSync(path) && (JSON.parse(readFileSync(path, "utf8")) as { pid?: number }).pid === process.pid) rmSync(path);
  } catch {
    // leave it; a dead pid is ignored anyway
  }
}

function coverStats(root: string, files: string[]): EditorState["coverStats"] {
  const config = loadConfig(root);
  const { map } = loadMap(root, config.mapRoot);
  return Object.fromEntries(
    map.components.map((b) => [
      b.id,
      b.covers.map((glob) => {
        const test = matcher([glob.replace(/^!/, "")]);
        return { glob, count: files.filter(test).length };
      }),
    ]),
  );
}

function send(): void {
  if (state && win && !win.isDestroyed()) win.webContents.send("codemap:state", state);
}

let running = false;
let rerun = false;
let lastRunAt = 0;
let refreshTimer: NodeJS.Timeout | undefined;
// Paths the watcher saw change since the last run (path → when), and the repo as the last run saw it.
let touched = new Map<string, number>();
let known: Snapshot | undefined;

/** Refresh soon after the first change, then at most every REFRESH_EVERY_MS while changes keep coming. */
function scheduleRefresh(): void {
  if (refreshTimer) return;
  const delay = Math.max(DEBOUNCE_MS, lastRunAt + REFRESH_EVERY_MS - Date.now());
  refreshTimer = setTimeout(() => {
    refreshTimer = undefined;
    void refresh();
  }, delay);
}

/** Reset change tracking (a map was opened). */
function resetChanges(): void {
  clearTimeout(refreshTimer);
  refreshTimer = undefined;
  touched = new Map();
  known = undefined;
}

/** Run checks and push the result; coalesces bursts of file changes into one run. */
async function refresh(): Promise<void> {
  if (!state) return;
  if (running) {
    rerun = true;
    return;
  }
  running = true;
  lastRunAt = Date.now();
  clearTimeout(refreshTimer);
  refreshTimer = undefined;
  const seen = touched;
  touched = new Map();
  state = { ...state, running: true };
  send();
  const root = state.root;
  try {
    const own = await analyze(root);
    const wsDir = state.workspace;
    let analysis: Analysis = own;
    let workspaceError: string | undefined;
    if (wsDir) {
      try {
        analysis = joinWorkspace(own, assembleWorkspace(wsDir));
      } catch (e) {
        workspaceError = `The workspace couldn't be read: ${(e as Error).message}`;
      }
    }
    const files = listRepoFiles(root);
    const after: Snapshot = { files: new Set(files), owner: ownerIndex(analysis.filesByComponent), unmapped: new Set(analysis.unmapped), mapRoot: analysis.config.mapRoot };
    // The first run after opening has nothing to compare against, so it records nothing.
    const changes = known && seen.size ? recordChanges(state.changes ?? [], seen, known, after) : (state.changes ?? []);
    known = after;
    state = { root, analysis, coverStats: coverStats(root, files), layout: readLayout(root), savedView: state?.savedView, ranAt: Date.now(), running: false, version: app.getVersion(), ...(state?.focus ? { focus: state.focus } : {}), waiting: state?.waiting, describe: state?.describe, changes, ...(wsDir ? { workspace: wsDir } : {}), ...(workspaceError ? { error: workspaceError } : {}) };
  } catch (e) {
    state = { ...state, running: false, ranAt: Date.now(), error: (e as Error).message };
  }
  running = false;
  send();
  if (process.env.CODEMAP_SCREENSHOT) void screenshot(process.env.CODEMAP_SCREENSHOT);
  if (rerun) {
    rerun = false;
    void refresh();
  }
}

/**
 * Dev aid: `CODEMAP_SCREENSHOT=out.png` captures the window after the first check run, then quits.
 * `CODEMAP_SCREENSHOT_DELAY=<ms>` waits longer first (default 1500), for slower machines.
 */
async function screenshot(path: string): Promise<void> {
  await new Promise((r) => setTimeout(r, Number(process.env.CODEMAP_SCREENSHOT_DELAY) || 1500));
  const image = await win!.webContents.capturePage();
  writeFileSync(path, image.toPNG());
  app.quit();
}

function watchRepo(root: string): void {
  watcher?.close();
  watcher = watch(root, { recursive: true }, (_event, file) => {
    if (file && IGNORED.test(file.toString())) return;
    const name = file?.toString().split("\\").join("/");
    if (name === EDITOR_FOCUS_FILE) return takeFocusRequest(root);
    if (name === EDITOR_PID_FILE || name === EDITOR_DONE_FILE || name === EDITOR_DESCRIBED_FILE || name === VIEW_FILE) return;
    // Positions don't change what the checks say: send the new layout without a check run.
    if (name === LAYOUT_FILE) {
      if (state) {
        state = { ...state, layout: readLayout(root) };
        send();
      }
      return;
    }
    if (name === EDITOR_WAITING_FILE) return updateWaiting(root);
    if (name === EDITOR_DESCRIBE_FILE) return updateDescribe(root);
    if (name) touched.set(name, Date.now());
    scheduleRefresh();
  });
}

function openRepo(dir: string, workspace?: string | null): boolean {
  const root = findRepoRoot(dir);
  if (!root) {
    dialog.showErrorBox("Not a Codemap repo", `No ${STATE_DIR}/ found in ${dir} or above. Run \`codemap init\` there first.`);
    return false;
  }
  if (state?.root !== root) releaseRepo(state?.root);
  // The workspace to show it in: the one asked for, the one it was last shown in, or the only one it's in.
  const ws = workspace === null ? undefined : (workspace ?? rememberedWorkspace(root));
  state = { root, coverStats: {}, layout: readLayout(root), ranAt: 0, running: false, version: app.getVersion(), changes: [], savedView: readSavedView(root), ...(ws ? { workspace: ws } : {}) };
  rememberWorkspace(root, ws);
  watchWorkspace(ws);
  resetChanges();
  claimRepo(root);
  rmSync(join(root, EDITOR_FOCUS_FILE), { force: true });
  rememberMap(root);
  win?.setTitle(`Codemap — ${root}`);
  watchRepo(root);
  updateWaiting(root);
  updateDescribe(root);
  void refresh();
  return true;
}

// Maps opened recently, newest first, for the map switcher.
const RECENT_MAX = 10;
const recentFile = () => join(app.getPath("userData"), "recent-maps.json");

function readRecent(): RecentMap[] {
  try {
    const list = JSON.parse(readFileSync(recentFile(), "utf8")) as RecentMap[];
    return list.filter((m) => hasStateDir(m.root));
  } catch {
    return [];
  }
}

function rememberMap(root: string): void {
  let label = basename(root);
  try {
    label = loadMap(root, loadConfig(root).mapRoot).map.systemLabel;
  } catch {
    // keep the folder name
  }
  const list = [{ root, label }, ...readRecent().filter((m) => m.root !== root)].slice(0, RECENT_MAX);
  try {
    writeFileSync(recentFile(), JSON.stringify(list, null, 2));
  } catch {
    // not worth failing an open over
  }
}

// ---------------------------------------------------------------- workspaces (docs/specs/multi-repo.md)

const wsByRepoFile = () => join(app.getPath("userData"), "repo-workspaces.json");

function readWsByRepo(): Record<string, string | null> {
  try {
    return JSON.parse(readFileSync(wsByRepoFile(), "utf8")) as Record<string, string | null>;
  } catch {
    return {};
  }
}

/** The workspace this repo was last shown in (null: shown on its own), else the only registered one it's in. */
function rememberedWorkspace(root: string): string | undefined {
  const saved = readWsByRepo()[root];
  if (saved === null) return undefined;
  if (saved && existsSync(join(saved, WORKSPACE_FILE))) return saved;
  const found = workspacesForRepo(root);
  return found.length === 1 ? found[0].path : undefined;
}

function rememberWorkspace(root: string, ws: string | undefined): void {
  try {
    writeFileSync(wsByRepoFile(), JSON.stringify({ ...readWsByRepo(), [root]: ws ?? null }, null, 2));
  } catch {
    // not worth failing an open over
  }
}

/** Planned components live in the workspace folder, and its file lists the repos: refresh when either changes. */
function watchWorkspace(ws: string | undefined): void {
  wsWatcher?.close();
  wsWatcher = undefined;
  if (!ws || !existsSync(ws)) return;
  wsWatcher = watch(ws, { recursive: true }, (_event, file) => {
    const name = file?.toString().split("\\").join("/") ?? "";
    if (name === WORKSPACE_FILE || name.startsWith("planned/")) scheduleRefresh();
  });
}

/** Show the open repo in `ws` (undefined: on its own). */
function useWorkspace(ws: string | undefined): void {
  if (!state) return;
  state = { ...state, workspace: ws };
  rememberWorkspace(state.root, ws);
  watchWorkspace(ws);
  void refresh();
}

function currentWorkspace(): string {
  if (!state?.workspace) throw new Error("no workspace open");
  return state.workspace;
}

/**
 * Where a component's map is written: this repo, or, for a component of a planned codebase (its ID is
 * `<codebase>:<id>`, or a top-level one is created with that codebase), the workspace's `planned/<repo>/`
 * (spec §6). Components of another repo's own map are read-only here.
 */
function routed(id: string, codebase?: string): { root: string; id: string; planned: boolean } {
  const remote = remoteTarget(id);
  const cbId = remote?.codebase ?? codebase;
  const cb = cbId ? state?.analysis?.map.codebases.find((c) => c.id === cbId) : undefined;
  if (cb?.workspace?.status === "planned" && state?.workspace) return { root: plannedRoot(state.workspace, cb.workspace.repoId), id: remote?.id ?? id, planned: true };
  if (remote && cb && !cb.home && state?.analysis?.map.components.some((c) => c.foreign && (c.id === id || c.id === id.slice(0, id.lastIndexOf("/"))))) {
    throw new Error(`${cb.name}'s map is kept in its own repo: open its map to change it`);
  }
  if (!remote && cb?.workspace?.viewOnly) throw new Error(`${cb.name}'s map is kept in its own repo: open its map to add components there`);
  return { root: repoRoot(), id, planned: false };
}

/** The first repo of a workspace that has a map checked out here: what the window opens on. */
function firstMapIn(ws: string): string | undefined {
  return assembleWorkspace(ws).repos.find((r) => r.status === "checked-out")?.root;
}

/**
 * First run, or no repo given: create a workspace, open one, or open a single repo. A new workspace starts by
 * adding a repo's folder (setting up a map in it if it has none); the rest are added in Settings → Repos.
 */
async function welcome(): Promise<boolean> {
  const known = listWorkspaces().filter((w) => existsSync(join(w.path, WORKSPACE_FILE)));
  const buttons = ["Create a workspace…", ...(known.length ? ["Open a workspace…"] : []), "Open a repo…", "Quit"];
  const r = await dialog.showMessageBox({
    type: "none",
    message: "Codemap",
    detail: "A workspace shows several repos together, each with its own map. Or open one repo's map on its own.",
    buttons,
    cancelId: buttons.length - 1,
    defaultId: 0,
  });
  const choice = buttons[r.response];
  if (choice === "Create a workspace…") return newWorkspace();
  if (choice === "Open a workspace…") return pickWorkspace();
  if (choice === "Open a repo…") return pickRepo();
  return false;
}

async function newWorkspace(): Promise<boolean> {
  const where = await dialog.showOpenDialog({ title: "Choose or create a folder for the workspace (outside any repo)", properties: ["openDirectory", "createDirectory"] });
  if (where.canceled || !where.filePaths[0]) return false;
  const dir = where.filePaths[0];
  try {
    if (!existsSync(join(dir, WORKSPACE_FILE))) createWorkspace(dir, basename(dir));
    else registerWorkspace(dir, readWorkspace(dir).name);
  } catch (e) {
    dialog.showErrorBox("Couldn't create the workspace", (e as Error).message);
    return false;
  }
  const repo = await dialog.showOpenDialog({ title: "Add your first repo: choose its folder", properties: ["openDirectory"] });
  if (repo.canceled || !repo.filePaths[0]) return false;
  const added = await addRepoFolder(dir, repo.filePaths[0], true);
  return added ? openRepo(added, dir) : false;
}

async function pickWorkspace(): Promise<boolean> {
  const r = await dialog.showOpenDialog({ title: `Open a workspace (a folder with ${WORKSPACE_FILE})`, properties: ["openDirectory"] });
  if (r.canceled || !r.filePaths[0]) return false;
  return openWorkspace(r.filePaths[0]);
}

function openWorkspace(dir: string): boolean {
  if (!existsSync(join(dir, WORKSPACE_FILE))) {
    dialog.showErrorBox("Not a workspace", `No ${WORKSPACE_FILE} in ${dir}.`);
    return false;
  }
  registerWorkspace(dir, readWorkspace(dir).name);
  const first = firstMapIn(dir);
  if (!first) {
    dialog.showErrorBox("No map to show yet", "None of this workspace's repos is checked out here with a map. Add one with Create a workspace…, or open a repo.");
    return false;
  }
  return openRepo(first, dir);
}

/** Add the repo at `folder` to workspace `ws` (its URL from its git remote), setting up a map if it has none. */
async function addRepoFolder(ws: string, folder: string, mine?: boolean): Promise<string | undefined> {
  const root = findRepoRoot(folder) ?? folder;
  if (isCodemapHome(join(root, STATE_DIR))) {
    dialog.showErrorBox("That's your home folder", "Codemap itself is installed there. Choose the repo's own folder.");
    return undefined;
  }
  if (!hasStateDir(root)) {
    const ok = await dialog.showMessageBox({
      type: "question",
      message: `${basename(root)} has no Codemap map yet`,
      detail: "Set one up? This writes .codemap/ and docs/arch/ into that repo; commit them on a branch when you're ready.",
      buttons: ["Set up a map", "Cancel"],
      cancelId: 1,
    });
    if (ok.response !== 0) return undefined;
    initMap(root);
  }
  const url = gitRemote(root);
  const id = basename(root).toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+/, "") || "repo";
  let unique = id;
  const ids = new Set(readWorkspace(ws).repos.map((r) => r.id));
  for (let n = 2; ids.has(unique); n++) unique = `${id}-${n}`;
  try {
    saveWorkspaceRepo(ws, { id: unique, name: loadMap(root, loadConfig(root).mapRoot).map.systemLabel || basename(root), path: root, ...(url ? { repo: url } : {}), ...(mine !== undefined ? { mine } : {}) });
  } catch (e) {
    // Already in the workspace: that's fine, open it.
    if (!/already this repo/.test((e as Error).message)) throw e;
  }
  return root;
}

function gitRemote(root: string): string | undefined {
  try {
    return execFileSync("git", ["remote", "get-url", "origin"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || undefined;
  } catch {
    return undefined;
  }
}

async function pickRepo(): Promise<boolean> {
  const r = await dialog.showOpenDialog({ title: "Open a map (a folder with .codemap/)", properties: ["openDirectory"] });
  return !r.canceled && r.filePaths[0] ? openRepo(r.filePaths[0]) : false;
}

async function createWindow(): Promise<void> {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    title: "Codemap",
    webPreferences: { preload: join(here, "preload.cjs"), contextIsolation: true, sandbox: true },
  });
  if (process.env.CODEMAP_SCREENSHOT) win.webContents.on("console-message", (_e, _level, message) => console.log(`[renderer] ${message}`));
  await win.loadFile(join(here, "..", "renderer", "index.html"));
  const arg = repoArg();
  const wsArg = valueArg("workspace");
  const opened = arg ? openRepo(arg, wsArg ? resolve(wsArg) : undefined) : wsArg ? openWorkspace(resolve(wsArg)) : await welcome();
  if (!opened && !state) return app.quit();
  const change = valueArg("change");
  const select = valueArg("select");
  const fromClaude = process.argv.includes("--from-claude");
  const level = valueArg("level") === "2" ? (2 as const) : undefined;
  if (change || select || fromClaude || level) focusOn({ change, select, fromClaude, level });
}

ipcMain.on("codemap:ready", send);
ipcMain.handle("codemap:refresh", () => refresh());
ipcMain.handle("codemap:clear-changes", () => {
  if (!state) return;
  state = { ...state, changes: [] };
  send();
});
ipcMain.handle("codemap:open-repo", () => pickRepo());
ipcMain.handle("codemap:recent-maps", () => readRecent());
ipcMain.handle("codemap:open-map", (_e, root: string) => openRepo(root, state?.workspace ?? undefined));
/**
 * Open code in the user's editor (L4): the configured `editor`, `$VISUAL` or `$EDITOR`, else the OS default app. A
 * command that can't start (not on the app's PATH, say) falls back to the OS default, with a notice saying so.
 */
async function openInEditor(root: string, targets: OpenTarget[]): Promise<string | undefined> {
  const cmd = editorCommand(loadConfig(root).editor, process.env, targets);
  if (cmd) {
    const started = await new Promise<string | undefined>((done) => {
      const child = spawn(cmd.command, cmd.args, { cwd: root, detached: true, stdio: "ignore" });
      child.once("spawn", () => {
        child.unref();
        done(undefined);
      });
      child.once("error", (e) => done(e.message));
    });
    if (!started) return undefined;
    for (const t of targets) await shell.openPath(t.path);
    return `Couldn't run ${cmd.command} (${started}), so it opened in the default app. Set \`editor\` in .codemap/config.yaml to a full path if it isn't on the app's PATH.`;
  }
  for (const t of targets) {
    const error = await shell.openPath(t.path);
    if (error) return error;
  }
  return undefined;
}

ipcMain.handle("codemap:open-code", async (_e, id: string): Promise<{ notice?: string }> => {
  const analysis = state?.analysis;
  const component = analysis?.map.components.find((c) => c.id === id);
  if (!analysis || !component) throw new Error(`no component ${id}`);
  const root = repoRoot();
  const plan = openPlan(component.covers, analysis.filesByComponent[id] ?? []);
  if (!plan) return { notice: `${component.label} has no files yet.` };
  const failed = await openInEditor(root, plan.paths.map((p) => ({ path: join(root, p) })));
  const notice = [plan.notice, failed].filter(Boolean).join(" ");
  return notice ? { notice } : {};
});
ipcMain.handle("codemap:open-file", async (_e, file: string, line?: number): Promise<{ notice?: string }> => {
  const root = repoRoot();
  const notice = await openInEditor(root, [{ path: join(root, file), ...(line ? { line } : {}) }]);
  return notice ? { notice } : {};
});
ipcMain.handle("codemap:save-position", (_e, view: string, id: string, p: Position) => saveLayoutPosition(repoRoot(), view, id, p));
ipcMain.handle("codemap:save-size", (_e, id: string, size: Size | null) => saveLayoutSize(repoRoot(), id, size ?? undefined));
ipcMain.handle("codemap:save-view", (_e, view: SavedView) => {
  saveView(repoRoot(), view);
  if (state) state = { ...state, savedView: view };
});
ipcMain.handle("codemap:open-folder", (_e, path: string) => shell.openPath(path));
ipcMain.handle("codemap:copy-text", (_e, text: string) => clipboard.writeText(text));
ipcMain.handle("codemap:copy-brief", (_e, id: string) => clipboard.writeText(componentBrief(loadBriefInput(repoRoot()), id)));
ipcMain.handle("codemap:reveal-file", (_e, file: string) => {
  if (state) shell.showItemInFolder(join(state.root, file));
});

ipcMain.handle("codemap:update-component", async (_e, id: string, update: ComponentUpdate) => {
  if (!state) throw new Error("no repo open");
  const r = routed(id);
  updateComponent(r.root, r.id, update);
  await refresh();
});

function repoRoot(): string {
  if (!state) throw new Error("no repo open");
  return state.root;
}

function covers(paths: string[]): CoverResult {
  const out: CoverResult = { covers: [], errors: [] };
  for (const p of paths) {
    try {
      out.covers.push(toCover(repoRoot(), p));
    } catch (e) {
      out.errors.push((e as Error).message);
    }
  }
  return out;
}

ipcMain.handle("codemap:create-component", async (_e, spec: NewComponent) => {
  const r = routed(spec.id, spec.codebase);
  createComponent(r.root, r.planned ? { ...spec, id: r.id, codebase: undefined } : spec);
  await refresh();
});
ipcMain.handle("codemap:edit-goal", async (_e, componentId: string, edit: GoalEdit) => {
  // Built, a goal deletes the lines it removes: only once the code no longer uses them (as `codemap mark-built`).
  const component = state?.analysis?.map.components.find((b) => b.id === componentId);
  if ("remove" in edit && edit.lines === "keep" && component && state?.analysis) {
    const refs = removalRefs(component, edit.remove, state.analysis);
    if (refs.length) throw new Error(stillUsedMessage(`${componentId}#${edit.remove}`, refs).replace(/\n\s*/g, " "));
  }
  const r = routed(componentId);
  const { id } = editGoal(r.root, r.id, edit);
  await refresh();
  return id;
});
ipcMain.handle("codemap:check-change-id", (_e, id: string) => checkChangeId(repoRoot(), id));
// Done: hand the design back to the Claude session waiting on it.
ipcMain.handle("codemap:design-done", (_e, changeId: string) => {
  const root = repoRoot();
  mkdirSync(dirname(join(root, EDITOR_DONE_FILE)), { recursive: true });
  writeFileSync(join(root, EDITOR_DONE_FILE), JSON.stringify({ change: changeId }));
});
ipcMain.handle("codemap:edit-note", async (_e, changeId: string, edit: NoteEdit) => {
  editNote(repoRoot(), changeId, edit);
  await refresh();
});
ipcMain.handle("codemap:create-change", async (_e, spec: { id: string; title: string }) => {
  createChange(repoRoot(), spec);
  await refresh();
});
ipcMain.handle("codemap:update-change", async (_e, id: string, update: { title?: string; source?: string }) => {
  updateChange(repoRoot(), id, update);
  await refresh();
});
ipcMain.handle("codemap:finish-change", async (_e, id: string) => {
  finishChange(repoRoot(), id);
  await refresh();
});
ipcMain.handle("codemap:copy-change-brief", (_e, id: string) => clipboard.writeText(changeBrief(loadBriefInput(repoRoot()), id)));
// Describe: group a component's files into nested components, with the lines its code needs (D21).
const currentAnalysis = () => {
  if (!state?.analysis) throw new Error("checks haven't run yet");
  return state.analysis;
};
ipcMain.handle("codemap:component-structure", (_e, id: string) => componentStructure(currentAnalysis(), id));
ipcMain.handle("codemap:try-grouping", (_e, parent: string, groups: DescribeGroup[]) => {
  const analysis = currentAnalysis();
  return tryGrouping(analysis, parent, groupSpecs(analysis, groups));
});
ipcMain.handle("codemap:write-grouping", async (_e, parent: string, groups: DescribeGroup[], description?: string) => {
  const root = repoRoot();
  // Fresh references, so the lines written are the ones the code needs now.
  const analysis = await analyze(root);
  const result = tryGrouping(analysis, parent, groupSpecs(analysis, groups));
  if (!groupingClean(result)) throw new Error("the grouping isn't clean any more: the code changed. Check it again.");
  writeGrouping(root, result, { description });
  settleDescribe(root, {
    component: parent,
    outcome: "written",
    groups: result.groups.map((g) => ({ id: g.id, label: g.label, ...(g.description ? { description: g.description } : {}), covers: g.covers })),
    lines: result.lines.map((l) => ({ from: l.from, to: l.to, count: l.count })),
    ...(description?.trim() ? { description: description.trim() } : {}),
  });
  await refresh();
});
ipcMain.handle("codemap:dismiss-describe", (_e, component: string) => settleDescribe(repoRoot(), { component, outcome: "dismissed" }));
ipcMain.handle("codemap:plan-delete-component", (_e, id: string, nested?: NestedChoice) => {
  const r = routed(id);
  return planDeleteComponent(r.root, r.id, nested);
});
ipcMain.handle("codemap:delete-component", async (_e, id: string, nested?: NestedChoice) => {
  const r = routed(id);
  deleteComponent(r.root, r.id, nested);
  await refresh();
});
ipcMain.handle("codemap:move-component", async (_e, id: string, parent?: string) => {
  const moved = moveComponent(repoRoot(), id, parent || undefined);
  await refresh();
  return moved.id;
});
ipcMain.handle("codemap:check-move-component", (_e, id: string, parent?: string) => checkMoveComponent(repoRoot(), id, parent || undefined));
/**
 * A line to a component that only the workspace shows (its repo isn't declared in this repo's system.md): the
 * codebase is declared on the way, as the line needs it (spec §4). Returns the problem, if any, without writing.
 */
function declareFor(line: LineRef, write: boolean): string | undefined {
  const remote = remoteTarget(line.to);
  const target = state?.analysis?.map.components.find((c) => c.id === line.to);
  if (!remote || !target?.foreign) return undefined;
  const cb = state!.analysis!.map.codebases.find((c) => c.id === remote.codebase);
  if (!cb?.workspace?.viewOnly) return undefined;
  if (target.foreign.planned) return `${cb.name} has no repo yet. Link it (Settings → Repos) before connecting to it from this repo.`;
  if (!cb.repo) return `${cb.name} has no git URL to declare it by: add one in Settings → Repos first.`;
  if (write) saveCodebase(repoRoot(), { id: cb.id, name: cb.name, repo: cb.repo });
  return undefined;
}
ipcMain.handle("codemap:check-connect", (_e, line: LineRef) => {
  const a = remoteTarget(line.from);
  const b = remoteTarget(line.to);
  if (a) {
    const r = (() => {
      try {
        return routed(line.from);
      } catch (e) {
        return (e as Error).message;
      }
    })();
    if (typeof r === "string") return r;
    if (r.planned) return b?.codebase === a.codebase ? checkConnect(r.root, { ...line, from: a.id, to: b.id }) : "a planned repo's components connect to other repos once it's linked to its repo";
  }
  const problem = declareFor(line, false);
  if (problem) return problem;
  const remote = remoteTarget(line.to);
  const cb = remote && state?.analysis?.map.codebases.find((c) => c.id === remote.codebase);
  // Declared on connect: nothing else to check against this repo's map yet.
  if (cb && cb.workspace?.viewOnly) return undefined;
  return checkConnect(repoRoot(), line);
});
ipcMain.handle("codemap:connect-components", async (_e, line: LineRef & { note: string }) => {
  // Between two components of the same planned codebase: written in the workspace.
  const a = remoteTarget(line.from);
  const b = remoteTarget(line.to);
  if (a && b && a.codebase === b.codebase) {
    const r = routed(line.from);
    if (r.planned) {
      connectComponents(r.root, { ...line, from: a.id, to: b.id });
      await refresh();
      return;
    }
  }
  const problem = declareFor(line, true);
  if (problem) throw new Error(problem);
  if (remoteTarget(line.to) && !state?.analysis?.map.components.some((c) => c.id === line.to && !c.foreign)) connectAcross(repoRoot(), line);
  else connectComponents(repoRoot(), line);
  await refresh();
});
ipcMain.handle("codemap:pr-status", (_e, url: string) => prStatus(url));
ipcMain.handle("codemap:open-url", (_e, url: string) => {
  if (/^https?:\/\//i.test(url)) return shell.openExternal(url);
});
ipcMain.handle("codemap:guess-mine", (_e, repoId: string) => {
  const r = assembleWorkspace(currentWorkspace()).repos.find((x) => x.id === repoId);
  if (!r?.root || r.status === "planned") return { owners: [], reason: "it isn't checked out or fetched here" };
  return guessMine(r.root);
});
ipcMain.handle("codemap:plan-move", (_e, codebase: string) => planMove(repoRoot(), codebase));
ipcMain.handle("codemap:move-to-repo", async (_e, codebase: string) => {
  const r = moveToRepo(repoRoot(), codebase);
  await refresh();
  return r;
});
/** Accept a port's change in another repo: record it as it is now (and follow it if it moved). */
ipcMain.handle("codemap:approve-use", async (_e, key: string) => {
  approveUse(repoRoot(), key);
  await refresh();
});
ipcMain.handle("codemap:set-line-note", async (_e, line: LineRef, note: string) => {
  setLineNote(repoRoot(), line, note);
  await refresh();
});
ipcMain.handle("codemap:disconnect-components", async (_e, line: LineRef) => {
  disconnectComponents(repoRoot(), line);
  await refresh();
});
ipcMain.handle("codemap:plan-removal", async (_e, line: LineRef, goal: RemovalGoal) => {
  const r = planRemoval(repoRoot(), line, goal);
  await refresh();
  return r.goal;
});
ipcMain.handle("codemap:keep-line", async (_e, line: LineRef) => {
  keepLine(repoRoot(), line);
  await refresh();
});
ipcMain.handle("codemap:save-codebase", async (_e, spec: CodebaseSpec) => {
  saveCodebase(repoRoot(), spec);
  await refresh();
});
ipcMain.handle("codemap:remove-codebase", async (_e, id: string) => {
  const root = repoRoot();
  removeCodebase(root, id, loadMap(root, loadConfig(root).mapRoot).map.components);
  await refresh();
});
ipcMain.handle("codemap:check-codebase-id", (_e, id: string) => checkCodebaseId(repoRoot(), id));
ipcMain.handle("codemap:pick-folder", async () => {
  const r = await dialog.showOpenDialog(win!, { title: "Where is this codebase checked out?", defaultPath: dirname(repoRoot()), properties: ["openDirectory"] });
  return r.canceled ? undefined : r.filePaths[0];
});
ipcMain.handle("codemap:workspaces", () => listWorkspaces().filter((w) => existsSync(join(w.path, WORKSPACE_FILE))));
ipcMain.handle("codemap:use-workspace", (_e, dir: string | null) => {
  if (dir) registerWorkspace(dir, readWorkspace(dir).name);
  useWorkspace(dir ?? undefined);
});
ipcMain.handle("codemap:create-workspace", async () => {
  const where = await dialog.showOpenDialog(win!, { title: "Choose or create a folder for the workspace (outside any repo)", properties: ["openDirectory", "createDirectory"] });
  if (where.canceled || !where.filePaths[0]) return undefined;
  const dir = where.filePaths[0];
  if (!existsSync(join(dir, WORKSPACE_FILE))) createWorkspace(dir, basename(dir));
  // The open repo is the first one in it, and it's the user's own.
  await addRepoFolder(dir, repoRoot(), true);
  useWorkspace(dir);
  return dir;
});
ipcMain.handle("codemap:save-workspace-repo", async (_e, spec: WorkspaceRepoSpec) => {
  saveWorkspaceRepo(currentWorkspace(), spec);
  await refresh();
});
ipcMain.handle("codemap:remove-workspace-repo", async (_e, id: string) => {
  removeWorkspaceRepo(currentWorkspace(), id);
  await refresh();
});
ipcMain.handle("codemap:fetch-workspace", async (_e, ids?: string[]) => {
  const r = fetchWorkspace(currentWorkspace(), ids);
  await refresh();
  return r.failed;
});
ipcMain.handle("codemap:add-repo-folder", async () => {
  const r = await dialog.showOpenDialog(win!, { title: "Add a repo: choose its folder", defaultPath: dirname(repoRoot()), properties: ["openDirectory"] });
  if (r.canceled || !r.filePaths[0]) return undefined;
  const root = await addRepoFolder(currentWorkspace(), r.filePaths[0]);
  await refresh();
  return root;
});
ipcMain.handle("codemap:set-up-map", async (_e, root: string) => {
  initMap(root);
  await refresh();
});
/** Clone a workspace repo that's only a URL into a folder the user picks, and use that checkout. */
ipcMain.handle("codemap:clone-repo", async (_e, id: string) => {
  const ws = currentWorkspace();
  const repo = readWorkspace(ws).repos.find((r) => r.id === id);
  if (!repo?.repo) throw new Error(`${id} has no URL to clone`);
  const r = await dialog.showOpenDialog(win!, { title: `Clone ${repo.name} into which folder?`, defaultPath: dirname(repoRoot()), properties: ["openDirectory", "createDirectory"] });
  if (r.canceled || !r.filePaths[0]) return undefined;
  const dest = join(r.filePaths[0], basename(repo.repo).replace(/\.git$/, ""));
  await new Promise<void>((done, fail) => {
    const child = spawn("git", ["clone", "--quiet", repo.repo!, dest], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => (err += String(d)));
    child.on("close", (code) => (code === 0 ? done() : fail(new Error(err.trim() || `git clone exited with ${code}`))));
    child.on("error", fail);
  });
  saveWorkspaceRepo(ws, { id, name: repo.name, repo: repo.repo, path: dest });
  await refresh();
  return dest;
});
ipcMain.handle("codemap:locate-repo", async (_e, id: string) => {
  const ws = currentWorkspace();
  const repo = readWorkspace(ws).repos.find((r) => r.id === id);
  if (!repo) throw new Error(`no repo ${id}`);
  const r = await dialog.showOpenDialog(win!, { title: `Where is ${repo.name} checked out?`, defaultPath: dirname(repoRoot()), properties: ["openDirectory"] });
  if (r.canceled || !r.filePaths[0]) return undefined;
  saveWorkspaceRepo(ws, { id, name: repo.name, ...(repo.repo ? { repo: repo.repo } : {}), path: r.filePaths[0], ...(repo.mine !== undefined ? { mine: repo.mine } : {}) });
  await refresh();
  return r.filePaths[0];
});
ipcMain.handle("codemap:check-new-component-id", (_e, id: string, codebase?: string) => {
  try {
    const r = routed(id, codebase);
    return checkNewComponentId(r.root, r.id);
  } catch (e) {
    return (e as Error).message;
  }
});
/** Add a repo to the open workspace (making one, with this repo in it, if there's none), setting up a map on request. */
ipcMain.handle("codemap:add-workspace-repo", async (_e, spec: WorkspaceRepoSpec, opts: { setUpMap?: boolean }) => {
  if (!state?.workspace) {
    const made = await dialog.showOpenDialog(win!, { title: "Repos are kept in a workspace: choose or create a folder for it (outside any repo)", properties: ["openDirectory", "createDirectory"] });
    if (made.canceled || !made.filePaths[0]) throw new Error("A repo needs a workspace to live in: none was chosen.");
    const dir = made.filePaths[0];
    if (!existsSync(join(dir, WORKSPACE_FILE))) createWorkspace(dir, basename(dir));
    await addRepoFolder(dir, repoRoot(), true);
    state = { ...state!, workspace: dir };
    rememberWorkspace(state.root, dir);
    watchWorkspace(dir);
  }
  saveWorkspaceRepo(currentWorkspace(), spec);
  if (opts.setUpMap && spec.path && spec.repo !== "not-yet") {
    const root = findRepoRoot(spec.path) ?? spec.path;
    if (existsSync(root) && !hasStateDir(root)) initMap(root);
  }
  await refresh();
});
/**
 * Link a planned codebase to its repo: pick (or create) its folder; its planned components move into that repo's
 * map, on a branch when its tree is clean. Resolves to what happened, for the editor to say.
 */
ipcMain.handle("codemap:link-planned", async (_e, repoId: string, url?: string) => {
  const ws = currentWorkspace();
  const repo = readWorkspace(ws).repos.find((r) => r.id === repoId);
  const r = await dialog.showOpenDialog(win!, { title: `Where is ${repo?.name ?? repoId}'s repo? Choose its checkout, or create an empty folder for a new one`, defaultPath: dirname(repoRoot()), properties: ["openDirectory", "createDirectory"] });
  if (r.canceled || !r.filePaths[0]) return undefined;
  const result = linkPlannedRepo(ws, repoId, { path: r.filePaths[0], ...(url?.trim() ? { repo: url.trim() } : {}) });
  await refresh();
  return result;
});
ipcMain.handle("codemap:preview-covers", (_e, list: string[], componentId?: string) => previewCovers(repoRoot(), list, componentId));
ipcMain.handle("codemap:paths-to-covers", (_e, paths: string[]) => covers(paths));
ipcMain.handle("codemap:pick-covers", async () => {
  const r = await dialog.showOpenDialog(win!, {
    title: "Add files or folders to the component",
    defaultPath: repoRoot(),
    properties: ["openFile", "openDirectory", "multiSelections"],
  });
  return r.canceled ? { covers: [], errors: [] } : covers(r.filePaths);
});

app.whenReady().then(async () => {
  await createWindow();
  startAutoUpdate(() => win);
});
// Cmd+Q skips window-all-closed, and a kill skips both: release the repo on every way out.
app.on("will-quit", () => releaseRepo(state?.root));
process.on("SIGTERM", () => {
  releaseRepo(state?.root);
  app.quit();
});
app.on("window-all-closed", () => {
  watcher?.close();
  releaseRepo(state?.root);
  app.quit();
});
