#!/usr/bin/env node
/** codemap-conformance: check an adapter against the contract, from any language's CI. */
import { resolve } from "node:path";
import { readExpected, runConformance, updateExpected } from "./conformance.js";

const USAGE = `usage: codemap-conformance <expected.json> [--update] -- <adapter command...>

  <expected.json>  { "root": "<sample project, relative to this file>", "edges": [...], "signatures": [...] }
  --update         write what the adapter prints now into <expected.json>; review the diff before committing`;

const MAX_PROBLEMS = 20;

function main(argv: string[]): number {
  const split = argv.indexOf("--");
  const own = split < 0 ? argv : argv.slice(0, split);
  const command = split < 0 ? [] : argv.slice(split + 1);
  const update = own.includes("--update");
  const files = own.filter((a) => a !== "--update");
  if (files.length !== 1 || files[0].startsWith("-") || !command.length) {
    console.error(USAGE);
    return 2;
  }
  // The adapter runs in the sample project, as core runs it in the repo, so a relative path has to be made absolute.
  const resolved = command.map((a) => (/^\.{1,2}\//.test(a) ? resolve(a) : a));
  try {
    if (update) {
      updateExpected(resolved, files[0]);
      console.log(`wrote ${files[0]}`);
      return 0;
    }
    const { root, expected } = readExpected(files[0]);
    const results = runConformance(resolved, root, expected);
    for (const r of results) {
      console.log(`${r.problems.length ? "✖" : "✔"} ${r.name}`);
      for (const p of r.problems.slice(0, MAX_PROBLEMS)) console.log(`    ${p}`);
      if (r.problems.length > MAX_PROBLEMS) console.log(`    … and ${r.problems.length - MAX_PROBLEMS} more`);
    }
    const failed = results.filter((r) => r.problems.length).length;
    console.log(failed ? `✖ ${failed} of ${results.length} failed` : `✔ conforms to the adapter contract (${results.length} checks)`);
    return failed ? 1 : 0;
  } catch (e) {
    console.error(`codemap-conformance: ${(e as Error).message}`);
    return 2;
  }
}

process.exitCode = main(process.argv.slice(2));
