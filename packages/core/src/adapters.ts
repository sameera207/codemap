import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { maxSatisfying, valid } from "semver";
import {
  validateDescribe,
  validateEdges,
  validateSignatures,
  type DescribeOutput,
  type Edge,
  type Signature,
} from "@codemap/contract";
import type { AdapterRef } from "./types.js";

/** Global adapter cache, shared across repos (D15): `~/.codemap/adapters/<lang>@<version>/`. */
export function adapterCacheDir(): string {
  return process.env.CODEMAP_HOME ? join(process.env.CODEMAP_HOME, "adapters") : join(homedir(), ".codemap", "adapters");
}

export interface ResolvedAdapter {
  ref: AdapterRef;
  command: string[];
  source: "config" | "cache" | "node_modules" | "path";
}

/** An executable or a `.mjs`/`.js` entry, which is run with the current Node. */
function entryCommand(path: string): string[] {
  return /\.(c|m)?js$/.test(path) ? [process.execPath, path] : [path];
}

/** The adapter's entry inside its folder in the cache, if it's there. */
export function adapterEntry(dir: string, name: string): string | undefined {
  return [`bin/codemap-adapter-${name}`, "adapter.mjs", "adapter.js"].map((e) => join(dir, e)).find((p) => existsSync(p));
}

function fromCache(ref: AdapterRef): string[] | undefined {
  const dir = adapterCacheDir();
  if (!existsSync(dir)) return undefined;
  const versions = readdirSync(dir)
    .filter((d) => d.startsWith(`${ref.name}@`))
    .map((d) => d.slice(ref.name.length + 1))
    .filter((v) => valid(v));
  const version = maxSatisfying(versions, ref.range ?? "*");
  if (!version) return undefined;
  const entry = adapterEntry(join(dir, `${ref.name}@${version}`), ref.name);
  return entry ? entryCommand(entry) : undefined;
}

function onPath(name: string): string | undefined {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (dir && existsSync(join(dir, name))) return join(dir, name);
  }
  return undefined;
}

export function resolveAdapter(root: string, ref: AdapterRef): ResolvedAdapter | undefined {
  if (ref.command?.length) {
    const [exe, ...args] = ref.command;
    const path = exe.startsWith(".") || exe.includes("/") ? (isAbsolute(exe) ? exe : join(root, exe)) : exe;
    return { ref, command: [...entryCommand(path), ...args], source: "config" };
  }
  const cached = fromCache(ref);
  if (cached) return { ref, command: cached, source: "cache" };
  const bin = `codemap-adapter-${ref.name}`;
  const local = join(root, "node_modules", ".bin", bin);
  if (existsSync(local)) return { ref, command: [local], source: "node_modules" };
  const global = onPath(bin);
  if (global) return { ref, command: [global], source: "path" };
  return undefined;
}

export class AdapterError extends Error {}

const TIMEOUT_MS = Number(process.env.CODEMAP_ADAPTER_TIMEOUT_MS ?? 120_000);

function run(adapter: ResolvedAdapter, args: string[], cwd: string): Promise<unknown> {
  const [exe, ...pre] = adapter.command;
  return new Promise((resolve, reject) => {
    // Inside Electron (the editor), process.execPath is Electron itself; make it behave as Node.
    const env = process.versions.electron ? { ...process.env, ELECTRON_RUN_AS_NODE: "1" } : process.env;
    const child = spawn(exe, [...pre, ...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new AdapterError(`adapter ${adapter.ref.name} timed out after ${TIMEOUT_MS}ms running ${args[0]}`));
    }, TIMEOUT_MS);
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => err.push(d));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new AdapterError(`adapter ${adapter.ref.name} failed to start: ${e.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        const msg = Buffer.concat(err).toString().trim().split("\n").slice(-3).join(" ");
        return reject(new AdapterError(`adapter ${adapter.ref.name} ${args[0]} exited with ${code}${msg ? `: ${msg}` : ""}`));
      }
      try {
        resolve(JSON.parse(Buffer.concat(out).toString()));
      } catch {
        reject(new AdapterError(`adapter ${adapter.ref.name} ${args[0]} did not print JSON`));
      }
    });
  });
}

/** A adapter process wrapper: every output is validated against `@codemap/contract`. */
export class Adapter {
  private described?: DescribeOutput;

  constructor(
    readonly resolved: ResolvedAdapter,
    private readonly root: string,
  ) {}

  get name(): string {
    return this.resolved.ref.name;
  }

  async describe(): Promise<DescribeOutput> {
    this.described ??= validateDescribe(await run(this.resolved, ["describe"], this.root));
    return this.described;
  }

  async edges(files?: string[]): Promise<Edge[]> {
    const args = ["edges", "--root", this.root];
    if (files) args.push("--files", ...files);
    return validateEdges(await run(this.resolved, args, this.root));
  }

  async signatures(file: string, symbol: string): Promise<Signature[]> {
    return validateSignatures(await run(this.resolved, ["signatures", "--root", this.root, "--file", file, "--symbol", symbol], this.root));
  }
}
