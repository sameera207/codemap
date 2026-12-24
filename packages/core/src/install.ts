/**
 * `codemap adapters install`: download released adapters into the global cache (D15, D16). They come from the
 * codemap-adapters repo, whose index.json lists every released version with its checksum.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { maxSatisfying, valid } from "semver";
import { CONTRACT_VERSION } from "@codemap/contract";
import { adapterCacheDir, adapterEntry } from "./adapters.js";
import type { AdapterRef } from "./types.js";

const INDEX = "https://raw.githubusercontent.com/sameera207/codemap-adapters/main/index.json";
const TIMEOUT_MS = 60_000;

interface Released {
  /** An https URL, or a path next to an index that is a local file. */
  url: string;
  sha256: string;
  contract: number;
}
type Index = Record<string, Record<string, Released>>;

export interface InstallResult {
  name: string;
  version?: string;
  status: "installed" | "present" | "failed";
  /** Where it is, or why it failed. */
  detail: string;
}

/** The released adapters: CODEMAP_ADAPTERS_INDEX (a URL or a file) replaces the index, for tests and mirrors. */
const indexLocation = () => process.env.CODEMAP_ADAPTERS_INDEX || INDEX;
const isUrl = (s: string) => /^https?:\/\//.test(s);

async function read(location: string): Promise<Buffer> {
  if (!isUrl(location)) return readFileSync(location);
  let res: Response;
  try {
    res = await fetch(location, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    const { message, cause } = e as Error & { cause?: Error };
    throw new Error(`could not download ${location}: ${cause?.message ?? message}`);
  }
  if (!res.ok) throw new Error(`could not download ${location}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function readIndex(): Promise<Index> {
  const location = indexLocation();
  const text = (await read(location)).toString();
  let adapters: unknown;
  try {
    adapters = (JSON.parse(text) as { adapters?: unknown }).adapters;
  } catch {
    // reported below
  }
  if (typeof adapters !== "object" || adapters === null) throw new Error(`${location} is not an adapter index`);
  return adapters as Index;
}

async function installOne(index: Index, ref: AdapterRef): Promise<InstallResult> {
  const fail = (detail: string): InstallResult => ({ name: ref.name, status: "failed", detail });
  const released = Object.hasOwn(index, ref.name) ? index[ref.name] : undefined;
  if (!released) return fail(`there's no such adapter (available: ${Object.keys(index).sort().join(", ") || "none"})`);
  const versions = Object.keys(released).filter((v) => valid(v));
  const usable = versions.filter((v) => released[v].contract === CONTRACT_VERSION);
  const version = maxSatisfying(usable, ref.range ?? "*");
  if (!version) {
    if (maxSatisfying(versions, ref.range ?? "*")) return fail("the matching versions need another version of Codemap; run `codemap update`");
    return fail(`no released version matches ${ref.range ?? "*"} (released: ${versions.join(", ") || "none"})`);
  }

  const cache = adapterCacheDir();
  const dest = join(cache, `${ref.name}@${version}`);
  if (adapterEntry(dest, ref.name)) return { name: ref.name, version, status: "present", detail: dest };

  const { url, sha256 } = released[version];
  mkdirSync(cache, { recursive: true });
  const stage = mkdtempSync(join(cache, ".stage-"));
  try {
    const tarball = await read(isUrl(url) ? url : resolve(dirname(indexLocation()), url));
    const actual = createHash("sha256").update(tarball).digest("hex");
    if (actual !== sha256) return fail(`${url} doesn't match its checksum, so it wasn't installed`);
    writeFileSync(join(stage, "adapter.tgz"), tarball);
    const unpacked = join(stage, "adapter");
    mkdirSync(unpacked);
    await promisify(execFile)("tar", ["-xzf", join(stage, "adapter.tgz"), "-C", unpacked, "--strip-components", "1"]);
    if (!adapterEntry(unpacked, ref.name)) return fail(`${url} has no adapter in it`);
    // Whatever is there has no adapter in it (checked above): an install that was cut short.
    if (existsSync(dest)) rmSync(dest, { recursive: true, force: true });
    renameSync(unpacked, dest);
    return { name: ref.name, version, status: "installed", detail: dest };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

/** Install the newest released version each ref allows, unless it's already in the cache. Throws if the index can't be read. */
export async function installAdapters(refs: AdapterRef[]): Promise<InstallResult[]> {
  const index = await readIndex();
  return Promise.all(
    refs.map((ref) => installOne(index, ref).catch((e: Error): InstallResult => ({ name: ref.name, status: "failed", detail: e.message }))),
  );
}
