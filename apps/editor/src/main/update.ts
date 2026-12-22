// Auto-update for the packaged editor (a release install in ~/.codemap). On launch, and every few
// hours while open, run ~/.codemap/update.mjs (which shares its "checked recently" record with the
// plugin hook). When a newer version is installed, by this check or by the plugin, offer a restart.
// Dev runs (`pnpm start`, or a checkout from `install:local`) skip all of this.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { app, dialog, type BrowserWindow } from "electron";
import { otherInstalledEditor } from "./installedApp.js";

const HOME = process.env.CODEMAP_HOME ?? join(homedir(), ".codemap");
const UPDATER = join(HOME, "update.mjs");
const RECHECK_MS = 6 * 60 * 60 * 1000;

let offered: string | undefined;

function installed(): { source?: string; version?: string } {
  try {
    return JSON.parse(readFileSync(join(HOME, "install.json"), "utf8"));
  } catch {
    return {};
  }
}

function newer(a: string, b: string): boolean {
  const pa = a.split(/[.-]/).map(Number);
  const pb = b.split(/[.-]/).map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
}

function runUpdater(): Promise<void> {
  return new Promise((done) => {
    // Electron as Node, so this works without a `node` on the GUI app's PATH.
    const child = spawn(process.execPath, [UPDATER, "update", "--if-due", "--quiet"], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      stdio: "ignore",
    });
    child.on("exit", () => done());
    child.on("error", () => done());
  });
}

async function offerRestart(win: BrowserWindow | undefined): Promise<void> {
  const version = installed().version;
  if (!version || !newer(version, app.getVersion()) || offered === version) return;
  offered = version;
  const options = {
    type: "info" as const,
    message: `Codemap ${version} is installed`,
    detail: `You're running ${app.getVersion()}. Restart the editor to use the new version.`,
    buttons: ["Restart now", "Later"],
    defaultId: 0,
    cancelId: 1,
  };
  const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
  if (response === 0) {
    // The updater replaces the editor in ~/.codemap; a copy run from elsewhere is still the old one, so open that.
    const execPath = otherInstalledEditor(HOME, process.execPath);
    app.relaunch(execPath ? { execPath } : undefined);
    app.quit();
  }
}

export function startAutoUpdate(getWindow: () => BrowserWindow | undefined): void {
  if (!app.isPackaged || process.env.CODEMAP_NO_AUTO_UPDATE || process.env.CODEMAP_SCREENSHOT) return;
  if (installed().source !== "release" || !existsSync(UPDATER)) return;
  const tick = async () => {
    await runUpdater();
    await offerRestart(getWindow());
  };
  void tick();
  setInterval(() => void tick(), RECHECK_MS).unref();
}
