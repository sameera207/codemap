import { existsSync, mkdirSync, readFileSync, rmSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from "electron";
import {
  analyze,
  componentBrief,
  checkConnect,
  connectComponents,
  disconnectComponents,
  setLineNote,
  type LineRef,
  loadBriefInput,
  checkNewComponentId,
  createComponent,
  deleteComponent,
  checkMoveComponent,
  moveComponent,
  planDeleteComponent,
  findRepoRoot,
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
  EDITOR_DONE_FILE,
  EDITOR_FOCUS_FILE,
  EDITOR_PID_FILE,
  EDITOR_WAITING_FILE,
  listRepoFiles, loadMap, loadConfig, matcher, STATE_DIR } from "@codemap/core";
import type { CoverResult, EditorState, RecentMap } from "../shared/state.js";
import { startAutoUpdate } from "./update.js";

const here = dirname(fileURLToPath(import.meta.url));
// Changes under these never affect the map or checks.
const IGNORED = /(^|\/)(\.git|node_modules|dist|bundle|\.turbo|out)(\/|$)/;
const DEBOUNCE_MS = 300;

let win: BrowserWindow | undefined;
let watcher: FSWatcher | undefined;
let state: EditorState | undefined;

function repoArg(): string | undefined {
  const argv = process.argv;
  const i = argv.indexOf("--repo");
  if (i >= 0 && argv[i + 1]) return resolve(argv[i + 1]);
  const eq = argv.find((a) => a.startsWith("--repo="));
  return eq ? resolve(eq.slice("--repo=".length)) : undefined;
}

/** `--change <id>`: open on that change. */
function changeArg(): string | undefined {
  const argv = process.argv;
  const i = argv.indexOf("--change");
  if (i >= 0 && argv[i + 1]) return argv[i + 1];
  const eq = argv.find((a) => a.startsWith("--change="));
  return eq ? eq.slice("--change=".length) : undefined;
}

/** Show a change (or just the map, for null) and bring the window forward. */
function focusOn(change: string | null): void {
  if (!state) return;
  state = { ...state, focus: { change: change ?? undefined, at: Date.now() } };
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
  let change: string | null = null;
  try {
    change = (JSON.parse(readFileSync(path, "utf8")) as { change?: string | null }).change ?? null;
  } catch {
    // a half-written file: still bring the window forward
  }
  rmSync(path, { force: true });
  focusOn(change);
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

function readLayout(root: string): EditorState["layout"] {
  const path = join(root, STATE_DIR, "layout.json");
  try {
    return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  } catch {
    return {};
  }
}

function coverStats(root: string): EditorState["coverStats"] {
  const config = loadConfig(root);
  const { map } = loadMap(root, config.mapRoot);
  const files = listRepoFiles(root);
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

/** Run checks and push the result; coalesces bursts of file changes into one run. */
async function refresh(): Promise<void> {
  if (!state) return;
  if (running) {
    rerun = true;
    return;
  }
  running = true;
  state = { ...state, running: true };
  send();
  const root = state.root;
  try {
    const analysis = await analyze(root);
    state = { root, analysis, coverStats: coverStats(root), layout: readLayout(root), ranAt: Date.now(), running: false, ...(state?.focus ? { focus: state.focus } : {}), waiting: state?.waiting };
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

/** Dev aid: `CODEMAP_SCREENSHOT=out.png` captures the window after the first check run, then quits. */
async function screenshot(path: string): Promise<void> {
  await new Promise((r) => setTimeout(r, 1500));
  const image = await win!.webContents.capturePage();
  writeFileSync(path, image.toPNG());
  app.quit();
}

function watchRepo(root: string): void {
  watcher?.close();
  let timer: NodeJS.Timeout | undefined;
  watcher = watch(root, { recursive: true }, (_event, file) => {
    if (file && IGNORED.test(file.toString())) return;
    const name = file?.toString().split("\\").join("/");
    if (name === EDITOR_FOCUS_FILE) return takeFocusRequest(root);
    if (name === EDITOR_PID_FILE || name === EDITOR_DONE_FILE) return;
    if (name === EDITOR_WAITING_FILE) return updateWaiting(root);
    clearTimeout(timer);
    timer = setTimeout(() => void refresh(), DEBOUNCE_MS);
  });
}

function openRepo(dir: string): boolean {
  const root = findRepoRoot(dir);
  if (!root) {
    dialog.showErrorBox("Not a Codemap repo", `No ${STATE_DIR}/ found in ${dir} or above. Run \`codemap init\` there first.`);
    return false;
  }
  if (state?.root !== root) releaseRepo(state?.root);
  state = { root, coverStats: {}, layout: {}, ranAt: 0, running: false };
  claimRepo(root);
  rmSync(join(root, EDITOR_FOCUS_FILE), { force: true });
  rememberMap(root);
  win?.setTitle(`Codemap — ${root}`);
  watchRepo(root);
  updateWaiting(root);
  void refresh();
  return true;
}

// Maps opened recently, newest first, for the map switcher.
const RECENT_MAX = 10;
const recentFile = () => join(app.getPath("userData"), "recent-maps.json");

function readRecent(): RecentMap[] {
  try {
    const list = JSON.parse(readFileSync(recentFile(), "utf8")) as RecentMap[];
    return list.filter((m) => existsSync(join(m.root, STATE_DIR)));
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
  if (!(arg ? openRepo(arg) : await pickRepo()) && !state) return app.quit();
  const change = changeArg();
  if (change) focusOn(change);
}

ipcMain.on("codemap:ready", send);
ipcMain.handle("codemap:refresh", () => refresh());
ipcMain.handle("codemap:open-repo", () => pickRepo());
ipcMain.handle("codemap:recent-maps", () => readRecent());
ipcMain.handle("codemap:open-map", (_e, root: string) => openRepo(root));
ipcMain.handle("codemap:open-folder", (_e, path: string) => shell.openPath(path));
ipcMain.handle("codemap:copy-text", (_e, text: string) => clipboard.writeText(text));
ipcMain.handle("codemap:copy-brief", (_e, id: string) => clipboard.writeText(componentBrief(loadBriefInput(repoRoot()), id)));
ipcMain.handle("codemap:reveal-file", (_e, file: string) => {
  if (state) shell.showItemInFolder(join(state.root, file));
});

ipcMain.handle("codemap:update-component", async (_e, id: string, update: ComponentUpdate) => {
  if (!state) throw new Error("no repo open");
  updateComponent(state.root, id, update);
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
  createComponent(repoRoot(), spec);
  await refresh();
});
ipcMain.handle("codemap:edit-goal", async (_e, componentId: string, edit: GoalEdit) => {
  const { id } = editGoal(repoRoot(), componentId, edit);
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
ipcMain.handle("codemap:plan-delete-component", (_e, id: string) => planDeleteComponent(repoRoot(), id));
ipcMain.handle("codemap:delete-component", async (_e, id: string) => {
  deleteComponent(repoRoot(), id);
  await refresh();
});
ipcMain.handle("codemap:move-component", async (_e, id: string, parent?: string) => {
  const moved = moveComponent(repoRoot(), id, parent || undefined);
  await refresh();
  return moved.id;
});
ipcMain.handle("codemap:check-move-component", (_e, id: string, parent?: string) => checkMoveComponent(repoRoot(), id, parent || undefined));
ipcMain.handle("codemap:check-connect", (_e, line: LineRef) => checkConnect(repoRoot(), line));
ipcMain.handle("codemap:connect-components", async (_e, line: LineRef & { note: string }) => {
  connectComponents(repoRoot(), line);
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
ipcMain.handle("codemap:check-new-component-id", (_e, id: string) => checkNewComponentId(repoRoot(), id));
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
