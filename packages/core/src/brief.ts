import { resolveOwnership, isAncestor, matcher } from "./ownership.js";
import { loadMap } from "./map.js";
import { loadConfig } from "./config.js";
import { listRepoFiles } from "./files.js";
import { isCrossCodebaseLine, isPlannedLine } from "./connect.js";
import { isExternalBox } from "./codebases.js";
import type { Box, Codebase, CodeMap, Config, Port, PortField, Line } from "./types.js";

/**
 * Briefs: the map as plain markdown for any planner, agent or person. `systemBrief` is a compact
 * map of every box; `boxBrief` is everything needed to plan or build inside one box. Both use only
 * the map and file ownership (no adapter run), so they're fast enough for session hooks.
 */

export interface BriefInput {
  map: CodeMap;
  filesByBox: Record<string, string[]>;
}

const MAX_FILES_LISTED = 15;
const MAP_GOAL_CHARS = 280;

/** Load what a brief needs from a repo. */
export function loadBriefInput(root: string): BriefInput {
  const config = loadConfig(root);
  const { map } = loadMap(root, config.mapRoot);
  const { filesByBox } = resolveOwnership(map, listRepoFiles(root), config);
  return { map, filesByBox: Object.fromEntries(filesByBox) };
}

/** Find a box by ID or label (case-insensitive). */
export function findBox(map: CodeMap, ref: string): Box | undefined {
  const r = ref.trim().toLowerCase();
  return map.boxes.find((b) => b.id.toLowerCase() === r) ?? map.boxes.find((b) => b.label.toLowerCase() === r);
}

function type(f: PortField): string {
  return f.enum ? f.enum.join(" | ") : f.type;
}

function fields(fs: Record<string, PortField>): string {
  return Object.entries(fs)
    .map(([k, f]) => `${k}${f.optional ? "?" : ""}: ${type(f)}`)
    .join(", ");
}

/** `charge(customerId: string, amountCents: int) → { chargeId: string } raises X` */
function operations(port: Port): string[] {
  return port.operations.map(
    (op) => `${op.name}(${fields(op.input)}) → { ${fields(op.output)} }${op.errors.length ? ` raises ${op.errors.join(", ")}` : ""}`,
  );
}

function where(box: Box, files: number, hasChildren: boolean): string {
  if (!box.covers.length) {
    if (box.status === "planned" && !hasChildren) return "location not decided yet (no covers)";
    return "no files of its own (groups nested boxes)";
  }
  const globs = box.covers.map((c) => `\`${c}\``).join(", ");
  return box.status === "planned" && files === 0 ? `${globs} (nothing there yet)` : `${globs} (${files} file${files === 1 ? "" : "s"})`;
}

function codebaseOf(map: CodeMap, box: Box): Codebase | undefined {
  return box.codebase ? map.codebases.find((c) => c.id === box.codebase) : undefined;
}

/** `**Billing service** (git@…/billing.git), checked out at ../billing` */
function describeCodebase(c: Codebase): string {
  const parts = [`**${c.name}** \`${c.id}\``];
  if (c.repo) parts.push(`(${c.repo})`);
  parts.push(c.resolvedPath && c.found ? `checked out at \`${c.resolvedPath}\`` : c.resolvedPath ? `expected at \`${c.resolvedPath}\` (not found on this machine)` : `not checked out on this machine (set its path in \`.codemap/local.yaml\` or the editor's Codebases section)`);
  return parts.join(" ");
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max - 1) + "…" : flat;
}

const RULES_SUMMARY =
  "Code in one box may reference another box only through a declared line (to one of its ports where it has them). " +
  "`library` boxes may be used by anyone; `external` boxes only by their adapter. New lines, ports or covers are proposed to the user, never added just to make checks pass.";

/** A compact map of every box, for session context. */
export function systemBrief({ map, filesByBox }: BriefInput): string {
  const out = [
    `# Architecture map (Codemap)`,
    "",
    `This repo's modules are defined in \`${map.mapRoot}/<id>/<name>.md\` (frontmatter: \`covers\` = where the code lives, \`ports\`, \`lines\` = allowed dependencies). ${RULES_SUMMARY}`,
    "",
    "Before planning or building work in a box, run `codemap brief <box>` (or `~/.codemap/bin/codemap brief <box>`) for its goal, location, ports it can use and rules. Planned boxes are agreed but not built yet.",
    "",
  ];
  const external = map.codebases.filter((c) => !c.home);
  if (external.length) {
    out.push(
      "Boxes tagged with another codebase have their code in that repo, not this one (covers are paths in that repo, and checks here don't look at them):",
      ...external.map((c) => `- ${describeCodebase(c)}`),
      "",
    );
  }
  const planned = map.boxes.filter((b) => b.status === "planned");
  const emit = (parent: string | undefined, depth: number) => {
    for (const box of map.boxes.filter((b) => b.parent === parent)) {
      const indent = "  ".repeat(depth);
      const files = filesByBox[box.id]?.length ?? 0;
      const tags = [
        box.kind !== "component" ? box.kind : "",
        box.status === "planned" ? "PLANNED" : "",
        box.dragons ? "here be dragons" : "",
        !box.parent && isExternalBox(map, box) ? `in ${codebaseOf(map, box)?.name ?? box.codebase}` : "",
      ].filter(Boolean);
      const uses = box.lines.map((l) => `${l.via ? `${l.to} via ${l.via}` : l.to}${l.note ? ` (“${l.note}”)` : ""}`);
      out.push(
        `${indent}- **${box.label}** \`${box.id}\`${tags.length ? ` (${tags.join(", ")})` : ""}${box.description ? `: ${box.description}` : ""}`,
        `${indent}  code: ${where(box, files, map.boxes.some((b) => b.parent === box.id))}${uses.length ? ` · uses: ${uses.join(", ")}` : ""}${box.ports.length ? ` · offers: ${box.ports.map((p) => p.name).join(", ")}` : ""}`,
      );
      if (box.status === "planned" && box.goal) out.push(`${indent}  goal: ${oneLine(box.goal, MAP_GOAL_CHARS)}`);
      emit(box.id, depth + 1);
    }
  };
  emit(undefined, 0);
  if (planned.length) {
    out.push("", `Planned, not built yet: ${planned.map((b) => `\`${b.id}\``).join(", ")}. Build one with \`/codemap:build <id>\`, or plan it with any other skill using \`codemap brief <id>\`.`);
  }
  return out.join("\n") + "\n";
}

/** Everything needed to plan or build inside one box. */
export function boxBrief({ map, filesByBox }: BriefInput, id: string): string {
  const box = map.boxes.find((b) => b.id === id);
  if (!box) throw new Error(`no box ${id}`);
  const byId = new Map(map.boxes.map((b) => [b.id, b]));
  const files = filesByBox[id] ?? [];
  const planned = box.status === "planned";
  const out: string[] = [];
  /** Lines to or from another, planned box: part of that box's plan, not in the code yet. */
  const plannedTag = (l: Line) =>
    !planned && isPlannedLine(map, l) ? " (planned)" : isCrossCodebaseLine(map, l) ? " (across codebases: not visible to checks here)" : "";

  out.push(`# ${box.label}${planned ? " (planned, not built yet)" : ""}`, "");
  out.push(`- Box \`${box.id}\` · ${box.kind} · defined in \`${box.file}\``);
  if (box.parent) out.push(`- Inside **${byId.get(box.parent)?.label ?? box.parent}** \`${box.parent}\``);
  const codebase = codebaseOf(map, box);
  const external = isExternalBox(map, box);
  if (codebase) out.push(`- Codebase: ${describeCodebase(codebase)}${codebase.home ? " (this repo)" : ""}`);
  const nested = map.boxes.filter((b) => b.parent === id);
  if (nested.length) out.push(`- Contains: ${nested.map((b) => `**${b.label}** \`${b.id}\``).join(", ")}`);
  if (box.description) out.push(`- ${box.description}`);
  if (box.dragons) out.push("- **Here be dragons**: risky and not yet understood; move carefully and ask before restructuring.");

  if (box.goal) out.push("", "## Goal", "", box.goal);

  out.push("", planned ? "## Where the code goes" : "## Where the code lives", "");
  if (external && codebase) {
    out.push(
      `In the **${codebase.name}** codebase, not this repo${codebase.resolvedPath ? `: paths below are relative to \`${codebase.resolvedPath}\`` : ""}. Codemap doesn't check that repo from here, so file counts and checks don't apply.`,
      "",
    );
  }
  out.push(
    box.covers.length
      ? box.covers.map((c) => `- \`${c}\``).join("\n")
      : nested.length
        ? "- No covers: this box groups its nested boxes; their code lives under their own covers."
        : planned
          ? "- Not decided yet: propose `covers` (the folder or files the code will live in) as part of the plan."
          : "- No covers: this box owns no files.",
  );
  if (files.length) {
    out.push("", `Files (${files.length}):`, ...files.slice(0, MAX_FILES_LISTED).map((f) => `- ${f}`));
    if (files.length > MAX_FILES_LISTED) out.push(`- … ${files.length - MAX_FILES_LISTED} more`);
  } else if (planned) {
    out.push("", "Nothing is there yet.");
  }

  const descendants = map.boxes.filter((b) => isAncestor(id, b.id));
  if (descendants.length) {
    out.push("", "## Nested boxes", "");
    for (const b of descendants) {
      const depth = b.id.split("/").length - id.split("/").length - 1;
      const indent = "  ".repeat(depth);
      out.push(
        `${indent}- **${b.label}** \`${b.id}\`${b.status === "planned" ? " (planned)" : ""}${b.description ? `: ${b.description}` : ""}`,
        `${indent}  code: ${where(b, filesByBox[b.id]?.length ?? 0, map.boxes.some((c) => c.parent === b.id))}${b.ports.length ? ` · offers: ${b.ports.map((p) => p.name).join(", ")}` : ""}${b.lines.length ? ` · uses: ${b.lines.map((l) => (l.via ? `${l.to} via ${l.via}` : l.to)).join(", ")}` : ""}`,
      );
      if (b.goal) out.push(...b.goal.split("\n").map((l, i) => `${indent}  ${i === 0 ? "goal: " : "      "}${l}`));
    }
    out.push("", `Run \`codemap brief <id>\` for any of them on its own.`);
  }

  out.push("", "## Ports it offers", "");
  if (!box.ports.length) out.push(planned ? "None yet. If other boxes will call it, propose ports for them." : "None.");
  for (const p of box.ports) {
    out.push(`- **${p.name}** (${p.direction}${p.version ? `, v${p.version}` : ""}) — \`${p.file}\``);
    for (const op of operations(p)) out.push(`  - \`${op}\``);
  }

  out.push("", "## Depends on (declared lines)", "");
  const deps = box.lines;
  if (!deps.length) out.push("None declared.");
  for (const l of deps) {
    const target = byId.get(l.to);
    out.push(`- **${target?.label ?? l.to}** \`${l.to}\`${l.via ? ` via **${l.via}**` : ""}${plannedTag(l)}${target ? ` — code in ${target.covers.map((c) => `\`${c}\``).join(", ") || "nested boxes"}` : ""}`);
    if (l.note) out.push(`  - What it means: ${l.note}`);
    const port = target?.ports.find((p) => p.name === l.via) ?? box.ports.find((p) => p.name === l.via);
    for (const op of port ? operations(port) : []) out.push(`  - \`${op}\``);
  }

  const users = map.lines.filter((l) => l.to === id || isAncestor(id, l.to));
  out.push("", "## Used by", "");
  if (!users.length) out.push("No box declares a line to it yet.");
  for (const l of users) out.push(`- **${byId.get(l.from)?.label ?? l.from}** \`${l.from}\`${l.via ? ` via ${l.via}` : ""}${plannedTag(l)}${l.note ? `: ${l.note}` : ""}`);

  const others = map.boxes.filter((b) => b.id !== id && !isAncestor(id, b.id) && !isAncestor(b.id, id) && !deps.some((l) => l.to === b.id));
  const libraries = others.filter((b) => b.kind === "library");
  const withPorts = others.filter((b) => b.kind !== "library" && b.ports.some((p) => p.direction === "inbound"));
  if (libraries.length || withPorts.length) {
    out.push("", "## Also available (would need a proposed line, except libraries)", "");
    for (const b of libraries) out.push(`- **${b.label}** \`${b.id}\` (library, usable without a line) — ${b.covers.map((c) => `\`${c}\``).join(", ")}`);
    for (const b of withPorts) {
      const ports = b.ports.filter((p) => p.direction === "inbound").map((p) => p.name);
      out.push(`- **${b.label}** \`${b.id}\` — ports: ${ports.join(", ")}`);
    }
  }

  out.push("", "## Rules", "");
  out.push(
    box.covers.length
      ? `- Put this box's code under its covers (${box.covers.map((c) => `\`${c}\``).join(", ")}). If it can't fit, propose a \`covers\` change.`
      : nested.length
        ? "- Put code in the nested box it belongs to, under that box's covers."
        : "- Agree where the code will live first: propose `covers` for this box before writing code.",
    "- Reference another box only through a declared line above, calling its port where it has one. To depend on something new, propose the line (and port) to the user first.",
    "- Don't edit generated Mermaid blocks; edit frontmatter, then run `codemap render`.",
    "- When done, run `codemap check` and fix any errors the work introduced by changing code, not the map.",
  );
  if (map.lines.some((l) => (l.from === id || l.to === id) && isPlannedLine(map, l))) {
    out.push("- The planned connections above were drawn while planning: build each one as its note says, through the port named if there is one (add the port if it doesn't exist yet).");
  }
  if (planned) out.push("- Once the work adds no check errors and the box owns files, remove `status: planned` from its frontmatter (keep the goal).");
  return out.join("\n") + "\n";
}

export interface FileBrief {
  /** What the card is about, for de-duplicating within a session: a box ID, `unmapped` or `overlap:a,b`. */
  key: string;
  text: string;
}

const MAX_BOXES_LISTED = 30;

/**
 * A short card for a file Claude is about to edit or create: its box, where that box's code
 * lives, what it may depend on, who uses it. For a path no box covers, the boxes and their
 * locations, so new code lands in the right place. Undefined for files the map doesn't
 * cover by design (outside `include`, or excluded), e.g. docs and config.
 */
export function fileBrief(input: BriefInput, config: Config, file: string): FileBrief | undefined {
  const { map } = input;
  if (matcher(config.exclude)(file)) return undefined;
  const { owner, unmapped, findings } = resolveOwnership(map, [file], config);
  const byId = new Map(map.boxes.map((b) => [b.id, b]));
  const id = owner.get(file);

  if (!id) {
    const overlap = findings.find((f) => f.check === "overlap");
    if (overlap?.box && overlap.target) {
      const ids = [overlap.box, overlap.target].sort();
      return {
        key: `overlap:${ids.join(",")}`,
        text: `Codemap: \`${file}\` is covered by both ${ids.map((i) => `**${byId.get(i)?.label ?? i}** \`${i}\``).join(" and ")} (an overlap). Ask the user which box should own it before building on it.\n`,
      };
    }
    if (!unmapped.includes(file)) return undefined;
    const lines = [
      `Codemap: \`${file}\` isn't in any box of the architecture map. Put code in the box it belongs to (under that box's covers); if it truly belongs nowhere yet, tell the user and suggest a box. Boxes and where their code lives:`,
    ];
    for (const b of map.boxes.slice(0, MAX_BOXES_LISTED)) {
      const loc = b.covers.length ? b.covers.map((c) => `\`${c}\``).join(", ") : b.status === "planned" ? "location not decided yet" : "groups nested boxes";
      lines.push(`- **${b.label}** \`${b.id}\`${b.status === "planned" ? " (planned)" : ""}: ${loc}${b.description ? ` — ${b.description}` : ""}`);
    }
    if (map.boxes.length > MAX_BOXES_LISTED) lines.push(`- … ${map.boxes.length - MAX_BOXES_LISTED} more (\`codemap brief\`)`);
    return { key: "unmapped", text: lines.join("\n") + "\n" };
  }

  const box = byId.get(id)!;
  const lines = [`Codemap: \`${file}\` is in box **${box.label}** \`${box.id}\`${box.kind !== "component" ? ` (${box.kind})` : ""}${box.description ? `: ${box.description}` : ""}.`];
  if (box.covers.length) lines.push(`- Its code lives in ${box.covers.map((c) => `\`${c}\``).join(", ")}.`);
  if (box.status === "planned") {
    lines.push(`- It's **planned, not built yet**. Build it only if the user asked (e.g. \`/codemap:build ${box.id}\`).${box.goal ? ` Goal: ${oneLine(box.goal, MAP_GOAL_CHARS)}` : ""}`);
  }
  if (box.dragons) lines.push("- **Here be dragons**: risky and not yet understood; change carefully and ask before restructuring.");
  // Lines declared by this box or any box it sits in apply to its code.
  const deps = map.lines.filter((l) => l.from === id || isAncestor(l.from, id));
  const libraries = map.boxes.filter((b) => b.kind === "library" && b.id !== id && !deps.some((l) => l.to === b.id));
  const depText = deps.map((l) => {
    const target = byId.get(l.to);
    const port = target?.ports.find((p) => p.name === l.via);
    const ops = port ? ` (${port.operations.map((o) => o.name).join(", ")})` : "";
    return `**${target?.label ?? l.to}** \`${l.to}\`${l.via ? ` via ${l.via}${ops}` : ""}${l.note ? ` (${l.note})` : ""}`;
  });
  lines.push(
    `- It may depend on: ${depText.length ? depText.join("; ") : "no other boxes"}${libraries.length ? `; libraries anyone may use: ${libraries.map((b) => `**${b.label}** \`${b.id}\``).join(", ")}` : ""}. Anything else needs a line proposed to the user first.`,
  );
  const users = map.lines.filter((l) => l.to === id || isAncestor(l.to, id));
  if (users.length) {
    lines.push(`- Used by: ${users.map((l) => `**${byId.get(l.from)?.label ?? l.from}**${l.via ? ` via ${l.via}` : ""}${l.note ? ` (${l.note})` : ""}`).join(", ")}${box.ports.length ? `; keep its ports (${box.ports.map((p) => p.name).join(", ")}) compatible` : ""}.`);
  }
  lines.push(`- Full brief: \`codemap brief ${box.id}\`.`);
  return { key: box.id, text: lines.join("\n") + "\n" };
}
