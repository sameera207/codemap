import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

const WALK_SKIP = new Set([".git", "node_modules", "dist", ".turbo", "out"]);

export function toPosix(p: string): string {
  return sep === "/" ? p : p.split(sep).join("/");
}

function git(root: string, args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
}

/**
 * All files in the repo, repo-relative with forward slashes. Uses git (tracked + untracked,
 * respecting .gitignore) and falls back to a directory walk outside a git repo.
 */
export function listRepoFiles(root: string): string[] {
  try {
    return git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
      .split("\0")
      .filter((f) => f && existsSync(join(root, f)))
      .sort();
  } catch {
    const out: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (WALK_SKIP.has(e.name)) continue;
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.isFile()) out.push(toPosix(relative(root, p)));
      }
    };
    walk(root);
    return out.sort();
  }
}

/**
 * Files changed against HEAD, plus untracked files; with `base` (e.g. `origin/main` in CI), also every file the
 * branch changed since it left `base`. Empty outside a git repo.
 */
export function changedFiles(root: string, base?: string): string[] {
  try {
    const diff = git(root, ["diff", "--name-only", "-z", "HEAD"]).split("\0");
    const untracked = git(root, ["ls-files", "-z", "--others", "--exclude-standard"]).split("\0");
    if (base) {
      // A wrong base must fail loudly: an empty list would pass CI without checking anything.
      try {
        diff.push(...git(root, ["diff", "--name-only", "-z", "--diff-filter=d", `${base}...HEAD`]).split("\0"));
      } catch {
        throw new BaseRefError(base);
      }
    }
    return [...new Set([...diff, ...untracked].filter(Boolean))].sort();
  } catch (e) {
    if (e instanceof BaseRefError) throw e;
    return [];
  }
}

export class BaseRefError extends Error {
  constructor(base: string) {
    super(`can't compare with ${base}: no such ref, or no common history (in CI, fetch it first, e.g. \`git fetch origin main\` or checkout with fetch-depth: 0)`);
  }
}
