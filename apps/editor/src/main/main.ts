import { existsSync, readFileSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import { analyze, findRepoRoot, updateBox, type BoxUpdate, listRepoFiles, loadChart, loadConfig, matcher, STATE_DIR } from "@portolan/core";
import type { EditorState } from "../shared/state.js";

const here = dirname(fileURLToPath(import.meta.url));
// Changes under these never affect the chart or soundings.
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
  const { chart } = loadChart(root, config.chartRoot);
  const files = listRepoFiles(root);
  return Object.fromEntries(
    chart.boxes.map((b) => [
      b.id,
      b.covers.map((glob) => {
        const test = matcher([glob.replace(/^!/, "")]);
        return { glob, count: files.filter(test).length };
      }),
    ]),
  );
}

function send(): void {
  if (state && win && !win.isDestroyed()) win.webContents.send("portolan:state", state);
}

let running = false;
let rerun = false;

/** Run soundings and push the result; coalesces bursts of file changes into one run. */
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
    state = { root, analysis, coverStats: coverStats(root), layout: readLayout(root), ranAt: Date.now(), running: false };
  } catch (e) {
    state = { ...state, running: false, ranAt: Date.now(), error: (e as Error).message };
  }
  running = false;
  send();
  if (process.env.PORTOLAN_SCREENSHOT) void screenshot(process.env.PORTOLAN_SCREENSHOT);
  if (rerun) {
    rerun = false;
    void refresh();
  }
}

/** Dev aid: `PORTOLAN_SCREENSHOT=out.png` captures the window after the first soundings run, then quits. */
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
    clearTimeout(timer);
    timer = setTimeout(() => void refresh(), DEBOUNCE_MS);
  });
}

function openRepo(dir: string): boolean {
  const root = findRepoRoot(dir);
  if (!root) {
    dialog.showErrorBox("Not a Portolan repo", `No ${STATE_DIR}/ found in ${dir} or above. Run \`portolan init\` there first.`);
    return false;
  }
  state = { root, coverStats: {}, layout: {}, ranAt: 0, running: false };
  win?.setTitle(`Portolan — ${root}`);
  watchRepo(root);
  void refresh();
  return true;
}

async function pickRepo(): Promise<boolean> {
  const r = await dialog.showOpenDialog({ title: "Open a Portolan repo", properties: ["openDirectory"] });
  return !r.canceled && r.filePaths[0] ? openRepo(r.filePaths[0]) : false;
}

async function createWindow(): Promise<void> {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    title: "Portolan",
    webPreferences: { preload: join(here, "preload.cjs"), contextIsolation: true, sandbox: true },
  });
  if (process.env.PORTOLAN_SCREENSHOT) win.webContents.on("console-message", (_e, _level, message) => console.log(`[renderer] ${message}`));
  await win.loadFile(join(here, "..", "renderer", "index.html"));
  const arg = repoArg();
  if (!(arg ? openRepo(arg) : await pickRepo()) && !state) app.quit();
}

ipcMain.on("portolan:ready", send);
ipcMain.handle("portolan:refresh", () => refresh());
ipcMain.handle("portolan:open-repo", () => pickRepo());
ipcMain.handle("portolan:reveal-file", (_e, file: string) => {
  if (state) shell.showItemInFolder(join(state.root, file));
});

ipcMain.handle("portolan:update-box", async (_e, id: string, update: BoxUpdate) => {
  if (!state) throw new Error("no repo open");
  updateBox(state.root, id, update);
  await refresh();
});

app.whenReady().then(createWindow);
app.on("window-all-closed", () => {
  watcher?.close();
  app.quit();
});
