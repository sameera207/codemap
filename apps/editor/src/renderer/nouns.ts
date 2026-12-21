import type { ComponentKind } from "@codemap/core";

/**
 * What a line goes through on a component, in the words of its kind (SPEC §3): the map calls every one a port,
 * but only a module's is one; an HTTP API's is an endpoint, a queue's a message. UI wording only.
 */
const NOUNS: Record<ComponentKind, readonly [string, string]> = {
  module: ["port", "ports"],
  http_api: ["endpoint", "endpoints"],
  database: ["table", "tables"],
  queue: ["message", "messages"],
  external: ["operation", "operations"],
  library: ["export", "exports"],
  job: ["trigger", "triggers"],
};

/** Word used where several kinds mix (the system's count, a goal hint with no component). */
export const ENTRY = ["entry point", "entry points"] as const;

/** `port`, `endpoints`… for a component's kind (a module's when none is set or it's unknown). */
export function entryNoun(kind: ComponentKind | undefined, n = 1): string {
  const [one, many] = NOUNS[kind ?? "module"] ?? NOUNS.module;
  return n === 1 ? one : many;
}

/** The same, capitalized: `Ports`, `Endpoint`. */
export const EntryNoun = (kind: ComponentKind | undefined, n = 1) => {
  const w = entryNoun(kind, n);
  return w[0].toUpperCase() + w.slice(1);
};

/** One noun for entries on several components: theirs if they share a kind, else `entry point`. */
export function sharedNoun(kinds: (ComponentKind | undefined)[], n = 1): string {
  const words = new Set(kinds.map((k) => entryNoun(k, n)));
  return words.size === 1 ? [...words][0] : n === 1 ? ENTRY[0] : ENTRY[1];
}
