#!/usr/bin/env node
/**
 * codemap-adapter-node: the reference adapter. Speaks the @codemap/contract JSON protocol:
 * one command per invocation, JSON on stdout, diagnostics on stderr.
 */
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { CONTRACT_VERSION, type DescribeOutput } from "@codemap/contract";
import { EXTENSIONS, extractEdges, isSource } from "./edges.js";
import { extractSignatures } from "./signatures.js";

const VERSION = "0.1.0";
const SKIP = new Set([".git", "node_modules", "dist", ".turbo", "out", "bundle"]);

function flagValues(argv: string[], name: string): string[] | undefined {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const values: string[] = [];
  for (let j = i + 1; j < argv.length && !argv[j].startsWith("--"); j++) values.push(argv[j]);
  return values;
}

/** Every file in the repo (git tracked + untracked), repo-relative. */
function listFiles(root: string): string[] {
  try {
    return execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .split("\0")
      .filter(Boolean);
  } catch {
    const out: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (SKIP.has(e.name)) continue;
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else out.push(relative(root, p).split("\\").join("/"));
      }
    };
    walk(root);
    return out;
  }
}

function main(argv: string[]): number {
  const [command] = argv;
  const root = resolve(flagValues(argv, "root")?.[0] ?? ".");
  switch (command) {
    case "describe": {
      const out: DescribeOutput = { contract: CONTRACT_VERSION, language: "node", version: VERSION, extensions: EXTENSIONS, commands: ["edges", "signatures"] };
      console.log(JSON.stringify(out));
      return 0;
    }
    case "edges": {
      const repoFiles = listFiles(root);
      const files = (flagValues(argv, "files") ?? repoFiles).filter(isSource);
      const { edges, unresolved } = extractEdges(root, files, repoFiles);
      for (const u of unresolved) console.error(`unresolved: ${u}`);
      console.log(JSON.stringify(edges));
      return 0;
    }
    case "signatures": {
      const file = flagValues(argv, "file")?.[0];
      const symbol = flagValues(argv, "symbol")?.[0];
      if (!file || !symbol) {
        console.error("usage: codemap-adapter-node signatures --file <f> --symbol <name>");
        return 2;
      }
      console.log(JSON.stringify(extractSignatures(root, file, symbol)));
      return 0;
    }
    default:
      console.error(`usage: codemap-adapter-node <describe|edges|signatures> [--root <dir>]`);
      return 2;
  }
}

process.exitCode = main(process.argv.slice(2));
