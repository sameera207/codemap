#!/usr/bin/env node
// Claude Code hook (SessionStart): keep a release install of Codemap up to date.
//   - Starts ~/.codemap/update.mjs in the background (at most every 6 hours, see --if-due) and
//     returns at once, so a session never waits on the network.
//   - If a background update finished since the last session, says so once.
// Does nothing for a dev install (`pnpm install:local`) or when Codemap wasn't installed from a release.
// Set CODEMAP_NO_AUTO_UPDATE=1 to turn it off.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const home = process.env.CODEMAP_HOME ?? join(homedir(), ".codemap");
const updater = join(home, "update.mjs");

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

const install = readJson(join(home, "install.json"));
if (install?.source === "release" && existsSync(updater)) {
  const noticePath = join(home, "update-notice.json");
  const notice = readJson(noticePath);
  if (notice?.to) {
    rmSync(noticePath, { force: true });
    process.stdout.write(
      JSON.stringify({
        systemMessage: `Codemap updated ${notice.from ?? ""}${notice.from ? " → " : ""}${notice.to}. The CLI and editor are current; restart Claude Code if the plugin's commands look out of date.`,
      }),
    );
  }
  if (!process.env.CODEMAP_NO_AUTO_UPDATE) {
    const child = spawn(process.execPath, [updater, "update", "--if-due", "--quiet"], { detached: true, stdio: "ignore" });
    child.unref();
  }
}
