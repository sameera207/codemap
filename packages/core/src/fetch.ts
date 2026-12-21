// Fetched maps (docs/specs/multi-repo.md §5): to see a repo that isn't checked out, only its map files
// (`.codemap/` and its map root) are fetched from the remote's default branch, with plain git, so any host
// works. They're cached read-only per repo in `~/.codemap/cache/maps/`, shared by every workspace and check
// on the machine.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { normalizeRepoUrl } from "./codebases.js";
import { CONFIG_FILE, STATE_DIR } from "./config.js";
import { codemapHome } from "./home.js";

/** Where one repo's fetched map is cached. */
export function mapCacheDir(url: string): string {
  const slug = normalizeRepoUrl(url).replace(/[^a-z0-9._-]+/g, "_");
  return join(codemapHome(), "cache", "maps", slug);
}

export interface FetchedMap {
  /** The cached checkout holding only the map files. */
  dir: string;
  url: string;
  /** The remote's default branch, as fetched. */
  branch: string;
  commit: string;
  /** When it was fetched (ms since epoch). */
  fetchedAt: number;
}

const META = "codemap-fetch.json";

function git(args: string[], cwd?: string): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 }).trim();
}

/** What was fetched for `url` last, if anything. */
export function readFetched(url: string): FetchedMap | undefined {
  const dir = mapCacheDir(url);
  const meta = join(dir, ".git", META);
  if (!existsSync(meta)) return undefined;
  try {
    const m = JSON.parse(readFileSync(meta, "utf8")) as Omit<FetchedMap, "dir">;
    return { ...m, dir };
  } catch {
    return undefined;
  }
}

/** Map root from a config file's text (default `docs/arch`). */
function mapRootOf(configText: string | undefined): string {
  try {
    const raw = configText ? (parseYaml(configText) as { map_root?: unknown } | null) : undefined;
    return typeof raw?.map_root === "string" ? raw.map_root.replace(/\/+$/, "") : "docs/arch";
  } catch {
    return "docs/arch";
  }
}

/**
 * Fetch (or refresh) the map files of the repo at `url` from its default branch. Throws with git's message when
 * the repo can't be reached. A repo with no Codemap map is fetched too: its cache simply has no `.codemap/`.
 */
export function fetchMap(url: string): FetchedMap {
  const dir = mapCacheDir(url);
  const fresh = !existsSync(join(dir, ".git"));
  try {
    if (fresh) {
      mkdirSync(dir, { recursive: true });
      git(["clone", "--quiet", "--depth", "1", "--no-checkout", "--filter=blob:none", url, dir]);
    } else {
      git(["remote", "set-url", "origin", url], dir);
      git(["fetch", "--quiet", "--depth", "1", "origin", "HEAD"], dir);
      git(["update-ref", "HEAD", "FETCH_HEAD"], dir);
    }
    let branch = "HEAD";
    try {
      branch = git(["ls-remote", "--symref", "origin", "HEAD"], dir).match(/^ref: refs\/heads\/(\S+)\s+HEAD/m)?.[1] ?? branch;
    } catch {
      // keep HEAD
    }
    const commit = git(["rev-parse", "HEAD"], dir);
    let config: string | undefined;
    try {
      config = git(["show", `HEAD:${CONFIG_FILE}`], dir);
    } catch {
      config = undefined;
    }
    // Only the map files (and CODEOWNERS, for suggesting whose repo it is).
    const paths = [`/${STATE_DIR}/`, `/${mapRootOf(config)}/`, "/CODEOWNERS", "/.github/CODEOWNERS", "/docs/CODEOWNERS"];
    git(["sparse-checkout", "set", "--no-cone", ...paths], dir);
    git(["checkout", "--quiet", "--force", "HEAD"], dir);
    // Per-machine files and editor handoffs never come from a remote.
    rmSync(join(dir, STATE_DIR, "local.yaml"), { force: true });
    rmSync(join(dir, STATE_DIR, "pending"), { recursive: true, force: true });
    const fetched: FetchedMap = { dir, url, branch, commit, fetchedAt: Date.now() };
    writeFileSync(join(dir, ".git", META), JSON.stringify({ url, branch, commit, fetchedAt: fetched.fetchedAt }));
    return fetched;
  } catch (e) {
    if (fresh) rmSync(dir, { recursive: true, force: true });
    const err = e as Error & { stderr?: string };
    throw new Error(`couldn't fetch the map of ${url}: ${(err.stderr || err.message).toString().trim().split("\n").pop()}`);
  }
}

/** The branch a local checkout is on (`HEAD` when detached, undefined when it isn't a git repo). */
export function checkoutBranch(root: string): string | undefined {
  try {
    return git(["rev-parse", "--abbrev-ref", "HEAD"], root);
  } catch {
    return undefined;
  }
}

/** Which version of a repo is shown (spec §5): a local checkout first, else the fetched default branch. */
export interface MapVersion {
  source: "local" | "remote";
  branch?: string;
  fetchedAt?: number;
  /** e.g. `local · feat/refunds`, `remote · main`. */
  label: string;
}

export function localVersion(root: string): MapVersion {
  const branch = checkoutBranch(root);
  return { source: "local", ...(branch ? { branch } : {}), label: `local${branch ? ` · ${branch}` : ""}` };
}

export function remoteVersion(f: Pick<FetchedMap, "branch" | "fetchedAt">): MapVersion {
  return { source: "remote", branch: f.branch, fetchedAt: f.fetchedAt, label: `remote · ${f.branch}` };
}
