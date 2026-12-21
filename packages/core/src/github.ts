// GitHub extras (docs/specs/multi-repo.md §9), on top of plain git: CODEOWNERS to suggest whether a repo's map
// is the user's own, and a pull request's state for a change. They use the `gh` CLI when it's installed and
// signed in, and say nothing rather than guess when it isn't.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import picomatch from "picomatch";
import { loadConfig } from "./config.js";

export const isGitHubUrl = (url: string | undefined) => !!url && /(^|[@/.])github\.com[:/]/i.test(url);

const CODEOWNERS = ["CODEOWNERS", ".github/CODEOWNERS", "docs/CODEOWNERS"];

/** A CODEOWNERS pattern as a matcher for repo-relative paths (gitignore-style, as GitHub reads it). */
function ownersMatcher(pattern: string): (path: string) => boolean {
  let p = pattern;
  const anchored = p.startsWith("/");
  if (anchored) p = p.slice(1);
  const dir = p.endsWith("/");
  if (dir) p = p.slice(0, -1);
  const globs = anchored || p.includes("/") ? [p, `${p}/**`] : [`**/${p}`, `**/${p}/**`];
  const m = picomatch(dir ? globs.filter((g) => g.endsWith("/**")) : globs, { dot: true });
  return (path) => m(path);
}

/** Who owns `path` in the repo checked out (or fetched) at `dir`, per its CODEOWNERS; undefined with no file. */
export function ownersOf(dir: string, path: string): string[] | undefined {
  const file = CODEOWNERS.map((f) => join(dir, f)).find(existsSync);
  if (!file) return undefined;
  let owners: string[] = [];
  for (const raw of readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    if (!line) continue;
    const [pattern, ...who] = line.split(/\s+/);
    if (ownersMatcher(pattern)(path)) owners = who; // the last matching rule wins
  }
  return owners;
}

function gh(args: string[]): string | undefined {
  try {
    return execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 15_000 }).trim();
  } catch {
    return undefined;
  }
}

/** The signed-in GitHub user's handle and teams (`@org/team`), from `gh`; undefined when it isn't available. */
export function githubIdentity(): { login: string; teams: string[] } | undefined {
  const login = gh(["api", "user", "--jq", ".login"]);
  if (!login) return undefined;
  const teams = (gh(["api", "user/teams", "--paginate", "--jq", '.[] | "@" + .organization.login + "/" + .slug']) ?? "").split("\n").filter(Boolean);
  return { login, teams };
}

export interface OwnershipGuess {
  /** Owners of the repo's map root, per CODEOWNERS. */
  owners: string[];
  /** True when the user (or a team they're in) is one; false when there are owners and they aren't; undefined when it can't tell. */
  mine?: boolean;
  /** What the guess rests on, to show the user. */
  reason: string;
}

/**
 * A first guess at whether the repo at `dir` is the user's own (spec §8): are they, or a team they're in, an owner of
 * its map root in CODEOWNERS? `who` is the user (undefined: asked of `gh`; null: unknown). Only a suggestion: the user answers, and the answer is kept in the workspace.
 */
export function guessMine(dir: string, who?: { login: string; teams: string[] } | null): OwnershipGuess {
  let mapRoot = "docs/arch";
  try {
    mapRoot = loadConfig(dir).mapRoot;
  } catch {
    // keep the default
  }
  const owners = ownersOf(dir, `${mapRoot}/system.md`);
  // `who` undefined: ask gh (only when there are owners to compare with); null: nobody to compare.
  const identity = who === undefined ? (owners?.length ? githubIdentity() : undefined) : (who ?? undefined);
  if (owners === undefined) return { owners: [], reason: "it has no CODEOWNERS file" };
  if (!owners.length) return { owners, reason: `CODEOWNERS names no owner for ${mapRoot}/` };
  if (!identity) return { owners, reason: `${owners.join(" ")} own ${mapRoot}/ (sign in with \`gh auth login\` to compare with you)` };
  const me = new Set([`@${identity.login}`.toLowerCase(), ...identity.teams.map((t) => t.toLowerCase())]);
  const hit = owners.find((o) => me.has(o.toLowerCase()));
  return hit ? { owners, mine: true, reason: `${hit} owns ${mapRoot}/ in CODEOWNERS` } : { owners, mine: false, reason: `${owners.join(" ")} own ${mapRoot}/, not you or your teams` };
}

export interface PrStatus {
  state: "open" | "draft" | "merged" | "closed";
  title?: string;
}

/** A GitHub pull request's state, via `gh`; undefined for another host or when `gh` can't tell. */
export function prStatus(url: string): PrStatus | undefined {
  if (!isGitHubUrl(url) || !/\/pull\/\d+/.test(url)) return undefined;
  const out = gh(["pr", "view", url, "--json", "state,isDraft,title"]);
  if (!out) return undefined;
  try {
    const j = JSON.parse(out) as { state?: string; isDraft?: boolean; title?: string };
    const state = j.state === "MERGED" ? "merged" : j.state === "CLOSED" ? "closed" : j.isDraft ? "draft" : "open";
    return { state, ...(j.title ? { title: j.title } : {}) };
  } catch {
    return undefined;
  }
}
