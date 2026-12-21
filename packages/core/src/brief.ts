import { resolveOwnership, isAncestor, matcher } from "./ownership.js";
import { loadMap } from "./map.js";
import { loadConfig } from "./config.js";
import { listRepoFiles } from "./files.js";
import { isCrossCodebaseLine, isPlannedLine } from "./connect.js";
import { isExternalComponent } from "./codebases.js";
import { changeDigest, changeGoals, changeLines, findChange, notesMarkdown } from "./change.js";
import { renderChange } from "./render.js";
import { containerSkeleton, L2_KINDS, type Container } from "./containers.js";
import type { ChangeNote, ChangeRepo, Component, Codebase, CodeMap, Config, Port, PortField, Line } from "./types.js";

/**
 * Briefs: the map as plain markdown for any planner, agent or person. `systemBrief` is a compact
 * map of every component; `componentBrief` is everything needed to plan or build inside one component. Both use only
 * the map and file ownership (no adapter run), so they're fast enough for session hooks.
 */

export interface BriefInput {
  map: CodeMap;
  filesByComponent: Record<string, string[]>;
}

const MAX_FILES_LISTED = 15;
const MAP_GOAL_CHARS = 280;

/** Load what a brief needs from a repo. */
export function loadBriefInput(root: string): BriefInput {
  const config = loadConfig(root);
  const { map } = loadMap(root, config.mapRoot);
  const { filesByComponent } = resolveOwnership(map, listRepoFiles(root), config);
  return { map, filesByComponent: Object.fromEntries(filesByComponent) };
}

/** Find a component by ID or label (case-insensitive). */
export function findComponent(map: CodeMap, ref: string): Component | undefined {
  const r = ref.trim().toLowerCase();
  return map.components.find((b) => b.id.toLowerCase() === r) ?? map.components.find((b) => b.label.toLowerCase() === r);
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
export function operations(port: Port): string[] {
  return port.operations.map(
    (op) => `${op.name}(${fields(op.input)}) → { ${fields(op.output)} }${op.errors.length ? ` raises ${op.errors.join(", ")}` : ""}`,
  );
}

function where(component: Component, files: number, hasChildren: boolean): string {
  if (!component.covers.length) {
    if (component.status === "planned" && !hasChildren) return "location not decided yet (no covers)";
    return "no files of its own (groups nested components)";
  }
  const globs = component.covers.map((c) => `\`${c}\``).join(", ");
  return component.status === "planned" && files === 0 ? `${globs} (nothing there yet)` : `${globs} (${files} file${files === 1 ? "" : "s"})`;
}

function codebaseOf(map: CodeMap, component: Component): Codebase | undefined {
  return component.codebase ? map.codebases.find((c) => c.id === component.codebase) : undefined;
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
  "Code in one component may reference another component only through a declared line (to one of its ports where it has them). " +
  "`library` components may be used by anyone; `external` components only by their adapter. New lines, ports or covers are proposed to the user, never added just to make checks pass.";

/** A compact map of every component, for session context. */
export function systemBrief({ map, filesByComponent }: BriefInput): string {
  const out = [
    `# Architecture map (Codemap)`,
    "",
    `This repo's modules are defined in \`${map.mapRoot}/<id>/<name>.md\` (frontmatter: \`covers\` = where the code lives, \`ports\`, \`lines\` = allowed dependencies). ${RULES_SUMMARY}`,
    "",
    "Before planning or building work in a component, run `codemap brief <component>` (or `~/.codemap/bin/codemap brief <component>`) for its goal, location, ports it can use and rules. Planned components are agreed but not built yet.",
    "",
  ];
  const external = map.codebases.filter((c) => !c.home);
  if (external.length) {
    out.push(
      "Components tagged with another codebase have their code in that repo, not this one (covers are paths in that repo, and checks here don't look at them):",
      ...external.map((c) => `- ${describeCodebase(c)}`),
      "",
    );
  }
  const planned = map.components.filter((b) => b.status === "planned");
  const emitOne = (component: Component, depth: number) => {
    {
      const indent = "  ".repeat(depth);
      const files = filesByComponent[component.id]?.length ?? 0;
      const tags = [
        component.kind !== "module" ? component.kind : "",
        component.status === "planned" ? "PLANNED" : "",
        component.dragons ? "here be dragons" : "",
        !component.parent && isExternalComponent(map, component) ? `in ${codebaseOf(map, component)?.name ?? component.codebase}` : "",
      ].filter(Boolean);
      const uses = component.lines.map((l) => `${l.via ? `${l.to} via ${l.via}` : l.to}${l.note ? ` (“${l.note}”)` : ""}`);
      out.push(
        `${indent}- **${component.label}** \`${component.id}\`${tags.length ? ` (${tags.join(", ")})` : ""}${component.description ? `: ${component.description}` : ""}`,
        `${indent}  code: ${where(component, files, map.components.some((b) => b.parent === component.id))}${uses.length ? ` · uses: ${uses.join(", ")}` : ""}${component.ports.length ? ` · offers: ${component.ports.map((p) => p.name).join(", ")}` : ""}`,
      );
      if (component.status === "planned" && component.goal) out.push(`${indent}  goal: ${oneLine(component.goal, MAP_GOAL_CHARS)}`);
      for (const g of component.goals ?? []) out.push(`${indent}  open goal \`${component.id}#${g.id}\`: ${oneLine(g.text, MAP_GOAL_CHARS)}`);
      for (const child of map.components.filter((b) => b.parent === component.id)) emitOne(child, depth + 1);
    }
  };
  // Once a codebase is carved into containers (C4 level 2), components are listed under their containers.
  const { containers } = containerSkeleton(map);
  if (containers.some((c) => c.virtual)) {
    out.push("Containers (big areas of the system) hold the components; `codemap brief <container>` gives one container's components and the lines in and out of it.", "");
    const byId = new Map(map.components.map((b) => [b.id, b]));
    for (const c of containers) {
      if (c.virtual && !c.ungrouped) {
        emitOne(byId.get(c.id)!, 0);
        continue;
      }
      if (!c.components.length) continue;
      out.push(c.ungrouped ? `- **Ungrouped** \`${c.id}\` (top-level components not in a container yet)` : `- **${c.label}** \`${c.id}\` (a codebase that is one container)`);
      for (const id of c.components) emitOne(byId.get(id)!, 1);
    }
    for (const b of map.components.filter((b) => !b.parent && L2_KINDS.includes(b.kind))) emitOne(b, 0);
  } else for (const b of map.components.filter((b) => !b.parent)) emitOne(b, 0);
  if (planned.length) {
    out.push("", `Planned, not built yet: ${planned.map((b) => `\`${b.id}\``).join(", ")}. Build one with \`/codemap:build <id>\`, or plan it with any other skill using \`codemap brief <id>\`.`);
  }
  if (map.changes.length) {
    out.push(
      "",
      `Changes being designed or built (each spans components): ${map.changes
        .map((c) => `\`${c.id}\` (${c.title}; ${changeGoals(map, c.id).length} goals)`)
        .join(", ")}. \`codemap brief --change <id>\` gives the whole design.`,
    );
  }
  const goals = map.components.flatMap((b) => (b.goals ?? []).map((g) => `\`${b.id}#${g.id}\``));
  if (goals.length) {
    out.push("", `Open goals (agreed changes, not built yet): ${goals.join(", ")}. Build one with \`/codemap:build <component>#<goal>\`.`);
  }
  return out.join("\n") + "\n";
}

/**
 * A container by ID or label: a virtual container's component ID, `codebase:<id>`, `ungrouped:<codebase>`, or its
 * name ("Billing", "Ungrouped" when there's one).
 */
export function findContainer(map: CodeMap, ref: string): Container | undefined {
  const r = ref.trim().toLowerCase();
  const { containers } = containerSkeleton(map);
  return containers.find((c) => c.id.toLowerCase() === r) ?? containers.filter((c) => c.label.toLowerCase() === r).at(0);
}

/**
 * One container (C4 level 2): where it sits, its components (nested ones indented), and its declared lines to and
 * from other containers, databases, queues and externals, each with the component lines behind it. Map only, like
 * the other briefs.
 */
export function containerBrief({ map, filesByComponent }: BriefInput, id: string): string {
  const { containers, containerOf } = containerSkeleton(map);
  const container = containers.find((c) => c.id === id);
  if (!container) throw new Error(`no container ${id}`);
  const byId = new Map(map.components.map((b) => [b.id, b]));
  const inside = (cid: string) => containerOf[cid] === id && !(L2_KINDS.includes(byId.get(cid)?.kind ?? "module") && !byId.get(cid)?.parent);
  const members = map.components.filter((b) => inside(b.id) && b.id !== container.id);
  const files = members.reduce((n, b) => n + (filesByComponent[b.id]?.length ?? 0), 0);
  const codebase = container.codebase === "." ? map.systemLabel : (map.codebases.find((c) => c.id === container.codebase)?.name ?? container.codebase);
  const home = container.codebase === "." || !!map.codebases.find((c) => c.id === container.codebase)?.home;
  const nodeLabel = (n: string) => containers.find((c) => c.id === n)?.label ?? byId.get(n)?.label ?? n;
  const nodeKind = (n: string) => (containers.some((c) => c.id === n) ? "container" : (byId.get(n)?.kind ?? "component"));

  const out = [`# ${container.label} (container)`, ""];
  out.push(
    `- Container \`${container.id}\` · ${container.ungrouped ? "the top-level components of" : container.virtual ? "virtual container in" : "the whole of"} **${codebase}** (${home ? "this repo" : "another repo"}) · ${members.length} component${members.length === 1 ? "" : "s"} · ${files} file${files === 1 ? "" : "s"}`,
  );
  const self = byId.get(container.id);
  if (self?.description) out.push(`- ${self.description}`);
  if (self) out.push(`- Defined in \`${self.file}\``);

  out.push("", "## Components", "");
  const tops = container.virtual && !container.ungrouped ? map.components.filter((b) => b.parent === container.id) : container.components.map((cid) => byId.get(cid)!);
  const emit = (b: Component, depth: number) => {
    const indent = "  ".repeat(depth);
    const n = filesByComponent[b.id]?.length ?? 0;
    out.push(`${indent}- **${b.label}** \`${b.id}\`${b.kind !== "module" ? ` (${b.kind})` : ""}${b.status === "planned" ? " (planned)" : ""}${b.description ? `: ${b.description}` : ""} — ${where(b, n, map.components.some((x) => x.parent === b.id))}`);
    for (const k of map.components.filter((x) => x.parent === b.id)) emit(k, depth + 1);
  };
  if (!tops.length) out.push("None yet. Move components in, or create them inside it.");
  for (const b of tops) emit(b, 0);

  // Declared lines that leave the container, grouped by the L2 node at the other end.
  const lineText = (l: Line) => `\`${l.from}\` → \`${l.to}\`${l.via ? ` via ${l.via}` : ""}${l.note ? `: ${l.note}` : ""}${isPlannedLine(map, l) ? " (planned)" : ""}`;
  const section = (title: string, lines: Line[], other: (l: Line) => string, none: string) => {
    out.push("", title, "");
    const groups = new Map<string, Line[]>();
    for (const l of lines) groups.set(other(l), [...(groups.get(other(l)) ?? []), l]);
    if (!groups.size) out.push(none);
    for (const [n, ls] of groups) {
      out.push(`- **${nodeLabel(n)}** \`${n}\` (${nodeKind(n)})`);
      for (const l of ls) out.push(`  - ${lineText(l)}`);
    }
  };
  const leaving = map.lines.filter((l) => inside(l.from) && containerOf[l.to] && !inside(l.to));
  const arriving = map.lines.filter((l) => inside(l.to) && containerOf[l.from] && !inside(l.from));
  section("## Uses (declared lines out)", leaving, (l) => containerOf[l.to], "None declared.");
  section("## Used by (declared lines in)", arriving, (l) => containerOf[l.from], "No line comes in from outside.");

  out.push("", "## Rules", "");
  out.push(
    `- ${RULES_SUMMARY}`,
    "- A reference from this container into another needs a declared line between the two components. A new line between containers is a decision about the system's big areas: propose it to the engineer.",
    "- Before working in one of its components, run `codemap brief <component>` for where its code goes, its ports and its own rules.",
  );
  return out.join("\n") + "\n";
}

/** Everything needed to plan or build inside one component; with `goalId`, building that open goal. */
export function componentBrief({ map, filesByComponent }: BriefInput, id: string, goalId?: string): string {
  const component = map.components.find((b) => b.id === id);
  if (!component) throw new Error(`no component ${id}`);
  const focus = goalId === undefined ? undefined : component.goals?.find((g) => g.id === goalId);
  if (goalId !== undefined && !focus) {
    const open = component.goals?.map((g) => g.id) ?? [];
    throw new Error(`no goal ${goalId} in ${id}${open.length ? `. Open goals: ${open.join(", ")}` : " (it has no open goals)"}`);
  }
  const byId = new Map(map.components.map((b) => [b.id, b]));
  const files = filesByComponent[id] ?? [];
  const planned = component.status === "planned";
  const out: string[] = [];
  /** Lines to or from another, planned component: part of that component's plan, not in the code yet. */
  const plannedTag = (l: Line) =>
    l.remove
      ? ` (to be removed by goal \`${l.from}#${l.remove}\`)`
      : l.goal && isPlannedLine(map, l)
      ? ` (planned for goal \`${l.from}#${l.goal}\`)`
      : !planned && isPlannedLine(map, l)
        ? " (planned)"
        : isCrossCodebaseLine(map, l)
          ? " (across codebases: not visible to checks here)"
          : "";
  /** The lines a goal removes, as brief bullets. */
  const removals = (goalId: string) =>
    component.lines
      .filter((l) => l.remove === goalId)
      .map((l) => `- ✕ **${byId.get(l.to)?.label ?? l.to}** \`${l.to}\`${l.via ? ` via **${l.via}**` : ""}${l.note ? ` (today: ${l.note})` : ""}`);
  /** A goal's planned lines, as brief bullets. */
  const goalLines = (goalId: string) =>
    component.lines
      .filter((l) => l.goal === goalId)
      .map((l) => `- → **${byId.get(l.to)?.label ?? l.to}** \`${l.to}\`${l.via ? ` via **${l.via}**` : ""}${l.note ? `: ${l.note}` : ""}`);

  out.push(`# ${component.label}${planned ? " (planned, not built yet)" : ""}`, "");
  out.push(`- Component \`${component.id}\` · ${component.kind} · defined in \`${component.file}\``);
  if (component.parent) out.push(`- Inside **${byId.get(component.parent)?.label ?? component.parent}** \`${component.parent}\``);
  const codebase = codebaseOf(map, component);
  const external = isExternalComponent(map, component);
  if (codebase) out.push(`- Codebase: ${describeCodebase(codebase)}${codebase.home ? " (this repo)" : ""}`);
  const nested = map.components.filter((b) => b.parent === id);
  if (nested.length) out.push(`- Contains: ${nested.map((b) => `**${b.label}** \`${b.id}\``).join(", ")}`);
  if (component.description) out.push(`- ${component.description}`);
  if (component.dragons) out.push("- **Here be dragons**: risky and not yet understood; move carefully and ask before restructuring.");

  const partOf = focus?.change ?? component.change;
  const change = partOf ? findChange(map, partOf) : undefined;
  if (change) {
    out.push("", `Part of change **${change.title}** \`${change.id}\`: \`codemap brief --change ${change.id}\` gives the whole design.`);
  }
  if (focus) {
    out.push("", `## Goal to build: \`${id}#${focus.id}\``, "", focus.text);
    const connections = goalLines(focus.id);
    if (connections.length) out.push("", "Connections planned for it (approved: build each as its note says):", ...connections);
    const gone = removals(focus.id);
    if (gone.length)
      out.push(
        "",
        "Connections it removes (approved: once it's built, this component's code references none of them, nested components' code included; the goal says what takes their place):",
        ...gone,
      );
  }
  if (component.goal) out.push("", planned ? "## Goal" : "## Original goal", "", component.goal);
  const otherGoals = (component.goals ?? []).filter((g) => g !== focus);
  if (otherGoals.length) {
    out.push("", focus ? "## Other open goals" : "## Open goals", "", "Agreed changes to this component, not built yet:");
    for (const g of otherGoals) {
      const n = component.lines.filter((l) => l.goal === g.id).length;
      const r = component.lines.filter((l) => l.remove === g.id).length;
      out.push(
        `- \`${g.id}\`: ${g.text.split("\n").join("\n  ")}${n ? ` (${n} planned connection${n === 1 ? "" : "s"})` : ""}${r ? ` (removes ${r} connection${r === 1 ? "" : "s"})` : ""}${g.change ? ` (part of change \`${g.change}\`)` : ""}`,
      );
    }
  }

  out.push("", planned ? "## Where the code goes" : "## Where the code lives", "");
  if (external && codebase) {
    out.push(
      `In the **${codebase.name}** codebase, not this repo${codebase.resolvedPath ? `: paths below are relative to \`${codebase.resolvedPath}\`` : ""}. Codemap doesn't check that repo from here, so file counts and checks don't apply.`,
      "",
    );
  }
  out.push(
    component.covers.length
      ? component.covers.map((c) => `- \`${c}\``).join("\n")
      : nested.length
        ? "- No covers: this component groups its nested components; their code lives under their own covers."
        : planned
          ? "- Not decided yet: propose `covers` (the folder or files the code will live in) as part of the plan."
          : "- No covers: this component owns no files.",
  );
  if (files.length) {
    out.push("", `Files (${files.length}):`, ...files.slice(0, MAX_FILES_LISTED).map((f) => `- ${f}`));
    if (files.length > MAX_FILES_LISTED) out.push(`- … ${files.length - MAX_FILES_LISTED} more`);
  } else if (planned) {
    out.push("", "Nothing is there yet.");
  }

  const descendants = map.components.filter((b) => isAncestor(id, b.id));
  if (descendants.length) {
    out.push("", "## Nested components", "");
    for (const b of descendants) {
      const depth = b.id.split("/").length - id.split("/").length - 1;
      const indent = "  ".repeat(depth);
      out.push(
        `${indent}- **${b.label}** \`${b.id}\`${b.status === "planned" ? " (planned)" : ""}${b.description ? `: ${b.description}` : ""}`,
        `${indent}  code: ${where(b, filesByComponent[b.id]?.length ?? 0, map.components.some((c) => c.parent === b.id))}${b.ports.length ? ` · offers: ${b.ports.map((p) => p.name).join(", ")}` : ""}${b.lines.length ? ` · uses: ${b.lines.map((l) => (l.via ? `${l.to} via ${l.via}` : l.to)).join(", ")}` : ""}`,
      );
      if (b.goal) out.push(...b.goal.split("\n").map((l, i) => `${indent}  ${i === 0 ? "goal: " : "      "}${l}`));
    }
    out.push("", `Run \`codemap brief <id>\` for any of them on its own.`);
  }

  out.push("", "## Ports it offers", "");
  if (!component.ports.length) out.push(planned ? "None yet. If other components will call it, propose ports for them." : "None.");
  for (const p of component.ports) {
    out.push(`- **${p.name}** (${p.direction}${p.version ? `, v${p.version}` : ""}) — \`${p.file}\``);
    for (const op of operations(p)) out.push(`  - \`${op}\``);
  }

  out.push("", "## Depends on (declared lines)", "");
  const deps = component.lines;
  if (!deps.length) out.push("None declared.");
  for (const l of deps) {
    const target = byId.get(l.to);
    out.push(`- **${target?.label ?? l.to}** \`${l.to}\`${l.via ? ` via **${l.via}**` : ""}${plannedTag(l)}${target ? ` — code in ${target.covers.map((c) => `\`${c}\``).join(", ") || "nested components"}` : ""}`);
    if (l.note) out.push(`  - What it means: ${l.note}`);
    const port = target?.ports.find((p) => p.name === l.via) ?? component.ports.find((p) => p.name === l.via);
    for (const op of port ? operations(port) : []) out.push(`  - \`${op}\``);
  }

  const users = map.lines.filter((l) => l.to === id || isAncestor(id, l.to));
  out.push("", "## Used by", "");
  if (!users.length) out.push("No component declares a line to it yet.");
  for (const l of users) out.push(`- **${byId.get(l.from)?.label ?? l.from}** \`${l.from}\`${l.via ? ` via ${l.via}` : ""}${plannedTag(l)}${l.note ? `: ${l.note}` : ""}`);

  const others = map.components.filter((b) => b.id !== id && !isAncestor(id, b.id) && !isAncestor(b.id, id) && !deps.some((l) => l.to === b.id));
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
    component.covers.length
      ? `- Put this component's code under its covers (${component.covers.map((c) => `\`${c}\``).join(", ")}). If it can't fit, propose a \`covers\` change.`
      : nested.length
        ? "- Put code in the nested component it belongs to, under that component's covers."
        : "- Agree where the code will live first: propose `covers` for this component before writing code.",
    "- Reference another component only through a declared line above, calling its port where it has one. To depend on something new, propose the line (and port) to the user first.",
    "- Don't edit generated Mermaid blocks; edit frontmatter, then run `codemap render`.",
    "- When done, run `codemap check` and fix any errors the work introduced by changing code, not the map.",
  );
  if (map.lines.some((l) => (l.from === id || l.to === id) && isPlannedLine(map, l))) {
    out.push("- The planned connections above were drawn while planning: build each one as its note says, through the port named if there is one (add the port if it doesn't exist yet).");
  }
  if (planned) out.push("- Once the work adds no check errors and the component owns files, remove `status: planned` from its frontmatter (keep the goal).");
  if (focus) {
    out.push(
      `- Build only this goal. Once it's built and adds no check errors, remove \`${focus.id}\` from \`goals:\` in \`${component.file}\` (git keeps the record)` +
        (goalLines(focus.id).length ? ", and remove `goal: " + focus.id + "` from its lines so they become ordinary lines." : "."),
    );
    if (removals(focus.id).length)
      out.push(
        `- Take out every reference to the connections it removes, then delete those lines (\`remove: ${focus.id}\`); \`codemap mark-built ${id}#${focus.id}\` does both checks and deletes them, and lists any reference left.`,
      );
  } else if (component.goals?.length) {
    out.push(`- Build an open goal only if the user asked (\`/codemap:build ${id}#<goal>\`); once it's built, remove it from \`goals:\`.`);
  }
  return out.join("\n") + "\n";
}

export interface FileBrief {
  /** What the card is about, for de-duplicating within a session: a component ID, `unmapped` or `overlap:a,b`. */
  key: string;
  text: string;
}

const MAX_COMPONENTS_LISTED = 30;

/**
 * A short card for a file Claude is about to edit or create: its component, where that component's code
 * lives, what it may depend on, who uses it. For a path no component covers, the components and their
 * locations, so new code lands in the right place. Undefined for files the map doesn't
 * cover by design (outside `include`, or excluded), e.g. docs and config.
 */
export function fileBrief(input: BriefInput, config: Config, file: string): FileBrief | undefined {
  const { map } = input;
  if (matcher(config.exclude)(file)) return undefined;
  const { owner, unmapped, findings } = resolveOwnership(map, [file], config);
  const byId = new Map(map.components.map((b) => [b.id, b]));
  const id = owner.get(file);

  if (!id) {
    const overlap = findings.find((f) => f.check === "overlap");
    if (overlap?.component && overlap.target) {
      const ids = [overlap.component, overlap.target].sort();
      return {
        key: `overlap:${ids.join(",")}`,
        text: `Codemap: \`${file}\` is covered by both ${ids.map((i) => `**${byId.get(i)?.label ?? i}** \`${i}\``).join(" and ")} (an overlap). Ask the user which component should own it before building on it.\n`,
      };
    }
    if (!unmapped.includes(file)) return undefined;
    const lines = [
      `Codemap: \`${file}\` isn't in any component of the architecture map. Put code in the component it belongs to (under that component's covers); if it truly belongs nowhere yet, tell the user and suggest a component. Components and where their code lives:`,
    ];
    for (const b of map.components.slice(0, MAX_COMPONENTS_LISTED)) {
      const loc = b.covers.length ? b.covers.map((c) => `\`${c}\``).join(", ") : b.status === "planned" ? "location not decided yet" : "groups nested components";
      lines.push(`- **${b.label}** \`${b.id}\`${b.status === "planned" ? " (planned)" : ""}: ${loc}${b.description ? ` — ${b.description}` : ""}`);
    }
    if (map.components.length > MAX_COMPONENTS_LISTED) lines.push(`- … ${map.components.length - MAX_COMPONENTS_LISTED} more (\`codemap brief\`)`);
    return { key: "unmapped", text: lines.join("\n") + "\n" };
  }

  const component = byId.get(id)!;
  const lines = [`Codemap: \`${file}\` is in component **${component.label}** \`${component.id}\`${component.kind !== "module" ? ` (${component.kind})` : ""}${component.description ? `: ${component.description}` : ""}.`];
  if (component.covers.length) lines.push(`- Its code lives in ${component.covers.map((c) => `\`${c}\``).join(", ")}.`);
  if (component.status === "planned") {
    lines.push(`- It's **planned, not built yet**. Build it only if the user asked (e.g. \`/codemap:build ${component.id}\`).${component.goal ? ` Goal: ${oneLine(component.goal, MAP_GOAL_CHARS)}` : ""}`);
  }
  if (component.goals?.length) {
    lines.push(
      `- Open goals (agreed, not built yet): ${component.goals.map((g) => `\`${component.id}#${g.id}\` (${oneLine(g.text, 80)}${g.change ? `; change \`${g.change}\`` : ""})`).join(", ")}.`,
    );
  }
  if (component.change) lines.push(`- Part of change \`${component.change}\`: \`codemap brief --change ${component.change}\` gives the whole design.`);
  if (component.dragons) lines.push("- **Here be dragons**: risky and not yet understood; change carefully and ask before restructuring.");
  // Lines declared by this component or any component it sits in apply to its code.
  const deps = map.lines.filter((l) => l.from === id || isAncestor(l.from, id));
  const libraries = map.components.filter((b) => b.kind === "library" && b.id !== id && !deps.some((l) => l.to === b.id));
  const depText = deps.map((l) => {
    const target = byId.get(l.to);
    const port = target?.ports.find((p) => p.name === l.via);
    const ops = port ? ` (${port.operations.map((o) => o.name).join(", ")})` : "";
    return `**${target?.label ?? l.to}** \`${l.to}\`${l.via ? ` via ${l.via}${ops}` : ""}${l.note ? ` (${l.note})` : ""}`;
  });
  lines.push(
    `- It may depend on: ${depText.length ? depText.join("; ") : "no other components"}${libraries.length ? `; libraries anyone may use: ${libraries.map((b) => `**${b.label}** \`${b.id}\``).join(", ")}` : ""}. Anything else needs a line proposed to the user first.`,
  );
  const users = map.lines.filter((l) => l.to === id || isAncestor(l.to, id));
  if (users.length) {
    lines.push(`- Used by: ${users.map((l) => `**${byId.get(l.from)?.label ?? l.from}**${l.via ? ` via ${l.via}` : ""}${l.note ? ` (${l.note})` : ""}`).join(", ")}${component.ports.length ? `; keep its ports (${component.ports.map((p) => p.name).join(", ")}) compatible` : ""}.`);
  }
  lines.push(`- Full brief: \`codemap brief ${component.id}\`.`);
  return { key: component.id, text: lines.join("\n") + "\n" };
}

/** What a change's export says about one component a goal depends on, offers or is used by. */
export interface ChangeLink {
  component: string;
  label: string;
  via?: string;
  /** Signatures of the port's operations, when it goes through a port. */
  operations: string[];
  note?: string;
  /** Part of this change (not in the code yet). */
  planned: boolean;
  /** Removed by this change: it works today, and the change takes it out. */
  removed?: boolean;
  /** Where the other component's code lives. */
  covers: string[];
}

export interface ChangeGoalExport {
  ref: string;
  kind: "component" | "goal";
  /** The change's other goals this one uses (refs): a fact for the planner, not a build order. */
  needs: string[];
  /** The change's other goals that use this one (refs). */
  neededBy: string[];
  component: { id: string; label: string; description?: string; kind: string; parent?: string; planned: boolean };
  /** What to build: the goal's text, or the new component's goal. */
  text: string;
  /** Where its code goes. */
  covers: string[];
  /** Files already there (an existing component), up to a few. */
  files: string[];
  fileCount: number;
  offers: { name: string; direction: string; operations: string[] }[];
  dependsOn: ChangeLink[];
  usedBy: ChangeLink[];
  /** Done when: what has to be true for this goal to count as built. */
  done: string[];
}

/**
 * A change as structured data: the architecture it needs, for a planner to slice and an agent with no other
 * context to build. Codemap doesn't decide the slices or their order.
 */
export interface ChangeExport {
  id: string;
  title: string;
  file: string;
  /** Where the design came from: a spec, epic or proposal. */
  source?: string;
  /** Context, questions (with answers) and review notes written while it was designed. */
  notes: ChangeNote[];
  /** The design, free-form markdown from the change file. */
  body: string;
  /** Mermaid source of the change's view. */
  mermaid: string;
  goals: ChangeGoalExport[];
  /** Other repos the change spans, each with its own change file and goals (multi-repo spec §8). */
  repos: (ChangeRepo & { name: string; url?: string })[];
  rules: string[];
}

const RULES = [
  "Build each goal inside its own component, under that component's covers. If code can't fit there, raise it before writing it elsewhere.",
  "A component may use another only through the connections listed for it (calling the port named, where there is one). Any other dependency is proposed to the design's owner first, not added.",
  "New components are created where their goal says, with the ports listed; existing ports keep working for the components that already use them.",
];

/** Export a change for a planner or an agent with no other context. */
export function changeExport({ map, filesByComponent }: BriefInput, id: string): ChangeExport {
  const change = findChange(map, id);
  if (!change) throw new Error(`no change ${id}${map.changes.length ? `. Changes: ${map.changes.map((c) => c.id).join(", ")}` : ""}`);
  const byId = new Map(map.components.map((b) => [b.id, b]));
  const own = new Set(changeLines(map, id));
  const inChange = new Set(changeGoals(map, id).map((s) => s.ref));
  const removedHere = (l: Line) => inChange.has(`${l.from}#${l.remove}`);
  const link = (l: Line, other: string): ChangeLink => {
    const target = byId.get(l.to);
    const port = l.via ? (target?.ports.find((p) => p.name === l.via) ?? byId.get(l.from)?.ports.find((p) => p.name === l.via)) : undefined;
    const o = byId.get(other);
    return {
      component: other,
      label: o?.label ?? other,
      ...(l.via ? { via: l.via } : {}),
      operations: port ? operations(port) : [],
      ...(l.note ? { note: l.note } : {}),
      planned: own.has(l) || isPlannedLine(map, l),
      ...(l.remove && removedHere(l) ? { removed: true } : {}),
      covers: o?.covers ?? [],
    };
  };
  const all = changeGoals(map, id);
  const goals = all.map((s): ChangeGoalExport => {
    const b = s.component;
    const planned = b.status === "planned";
    // A goal on an existing component: its existing lines plus its own goal's; other goals' lines aren't built yet.
    const deps = b.lines.filter((l) => !l.goal || (s.kind === "goal" && l.goal === s.goal!.id) || s.kind === "component");
    const users = map.lines.filter((l) => l.to === b.id && (!l.goal || own.has(l)));
    const files = filesByComponent[b.id] ?? [];
    const done = [
      s.kind === "goal" ? `The goal is built in ${b.label}, inside its covers.` : `${b.label} exists, with its code inside its covers.`,
      // Only the connections this goal makes; the ones into it are the using goal's work.
      ...deps.filter((l) => own.has(l)).map((l) => `${byId.get(l.from)?.label ?? l.from} uses ${byId.get(l.to)?.label ?? l.to}${l.via ? ` through ${l.via}` : ""}${l.note ? `: ${l.note}` : ""}.`),
      ...(s.kind === "goal" ? b.lines.filter((l) => l.remove === s.goal!.id).map((l) => `${b.label} no longer uses ${byId.get(l.to)?.label ?? l.to}${l.via ? ` through ${l.via}` : ""}, and that line is gone from the map.`) : []),
      "No dependency outside the connections listed (`codemap check` passes where the repo uses Codemap).",
      s.kind === "goal"
        ? `The goal is removed from the map (\`${s.goal!.id}\` from \`goals:\` in \`${b.file}\`, and \`goal: ${s.goal!.id}\` from its lines).`
        : `The map marks it built (\`status: planned\` and \`change: ${id}\` removed from \`${b.file}\`).`,
    ];
    return {
      ref: s.ref,
      kind: s.kind,
      needs: s.needs,
      neededBy: all.filter((t) => t.needs.includes(s.ref)).map((t) => t.ref),
      component: { id: b.id, label: b.label, ...(b.description ? { description: b.description } : {}), kind: b.kind, ...(b.parent ? { parent: b.parent } : {}), planned },
      text: s.kind === "goal" ? s.goal!.text : (b.goal ?? b.description ?? ""),
      covers: b.covers,
      files: files.slice(0, MAX_FILES_LISTED),
      fileCount: files.length,
      offers: b.ports.map((p) => ({ name: p.name, direction: p.direction, operations: operations(p) })),
      dependsOn: deps.map((l) => link(l, l.to)),
      usedBy: users.map((l) => link(l, l.from)),
      done,
    };
  });
  return {
    id: change.id,
    title: change.title,
    file: change.file,
    ...(change.source ? { source: change.source } : {}),
    notes: change.notes,
    body: change.body,
    mermaid: renderChange(map, change),
    goals,
    repos: (change.repos ?? []).map((r) => {
      const cb = map.codebases.find((c) => c.id === r.codebase);
      return { ...r, name: cb?.name ?? r.codebase, ...(cb?.repo ? { url: cb.repo } : {}) };
    }),
    rules: RULES,
  };
}

const linkText = (l: ChangeLink) =>
  `**${l.label}** \`${l.component}\`${l.via ? ` via **${l.via}**` : ""}${l.planned ? " (new in this change)" : l.removed ? " (removed by this change)" : ""}${l.note ? `: ${l.note}` : ""}`;

/** A change as markdown: the design, its diagram, then each goal with everything needed to build it. */
export function changeBrief(input: BriefInput, id: string): string {
  const c = changeExport(input, id);
  const out = [`# Change: ${c.title}`, "", `- Change \`${c.id}\` · defined in \`${c.file}\`${c.source ? ` · from ${c.source}` : ""}`, `- ${c.goals.length} goal${c.goals.length === 1 ? "" : "s"}. Codemap records the architecture; how the work is sliced and in what order is up to your planner (a slice can cover several goals).`];
  // The design's own headings sit under "## Design": push each down a level (outside code blocks).
  let fenced = false;
  const body = c.body
    .split("\n")
    .map((l) => {
      if (/^\s*(```|~~~)/.test(l)) fenced = !fenced;
      return !fenced && /^#{1,5} /.test(l) ? `#${l}` : l;
    })
    .join("\n");
  if (c.body) out.push("", "## Design", "", body);
  if (c.notes.length) out.push("", "## Notes", "", ...notesMarkdown(c.notes));
  if (c.repos.length) {
    out.push(
      "",
      "## Other repos",
      "",
      "This change spans other repos. Each has its own change file with its own goals, built in that repo (its map and code together, one PR per repo); the change is done when every repo's part is built.",
      "",
      ...c.repos.map((r) => `- **${r.name}** \`${r.codebase}\`${r.url ? ` (${r.url})` : ""}${r.first ? " — goes first: it provides what this repo's part uses" : ""}${r.pr ? ` — PR: ${r.pr}` : ""}`),
    );
  }
  out.push("", "## Architecture", "", "New components and connections are dashed; existing components this change modifies are highlighted.", "", "```mermaid", c.mermaid, "```");
  c.goals.forEach((s) => {
    out.push(
      "",
      `## \`${s.ref}\` — ${s.kind === "goal" ? `change to **${s.component.label}**` : `new component **${s.component.label}**`}`,
      "",
      s.text || "_No goal written yet._",
      "",
      `- Component \`${s.component.id}\` (${s.component.kind}${s.component.parent ? `, inside \`${s.component.parent}\`` : ""})${s.component.description ? `: ${s.component.description}` : ""}`,
      ...(s.needs.length ? [`- Needs: ${s.needs.map((r) => `\`${r}\``).join(", ")} (uses what they add, so they have to exist for this to work end to end)`] : []),
      ...(s.neededBy.length ? [`- Needed by: ${s.neededBy.map((r) => `\`${r}\``).join(", ")}`] : []),
      `- Code ${s.component.planned ? "goes" : "lives"} in: ${s.covers.length ? s.covers.map((g) => `\`${g}\``).join(", ") : "not decided yet: propose covers first"}${s.fileCount ? ` (${s.fileCount} file${s.fileCount === 1 ? "" : "s"} today)` : s.component.planned ? " (nothing there yet)" : ""}`,
    );
    if (s.offers.length) {
      out.push("- Offers:");
      for (const p of s.offers) out.push(`  - **${p.name}** (${p.direction})`, ...p.operations.map((o) => `    - \`${o}\``));
    }
    out.push(`- May depend on${s.dependsOn.length ? ":" : ": nothing else"}`);
    for (const l of s.dependsOn) out.push(`  - ${linkText(l)}`, ...l.operations.map((o) => `    - \`${o}\``));
    if (s.usedBy.length) {
      out.push("- Used by:");
      for (const l of s.usedBy) out.push(`  - ${linkText(l)}`);
    }
    out.push("- Done when:", ...s.done.map((d) => `  - ${d}`));
  });
  out.push(
    "",
    "## Rules",
    "",
    ...c.rules.map((r) => `- ${r}`),
    `- In a repo that uses Codemap: \`codemap brief <goal>\` gives one goal's brief, \`/codemap:build <goal> [<goal>…]\` builds the goals a slice covers, and the hooks enforce these boundaries. When the last goal is built, \`codemap change done ${c.id}\` removes the change.`,
  );
  return out.join("\n") + "\n";
}

/** Marks the Architecture section a plan embeds, so `plan-architecture` can find it and tell if it's stale. */
export const ARCH_MARKER = "codemap:architecture";

export interface ChangeDocOptions {
  /** Commit the snapshot was taken at. */
  commit?: string;
  /** Where the live design is: a URL to the change file, or its repo path. */
  link?: string;
  /** Heading level of the section (2 → `## Architecture`). */
  level?: number;
}

/**
 * A change as a plan's Architecture section: a pointer to the live design, plus a snapshot (the diagram and an
 * impact table) that reads on its own in a plan, a PR or Confluence. Each component the change touches is new,
 * reshaped (it has a goal in the change) or used unchanged (a connection reaches it).
 */
export function changeDoc(input: BriefInput, id: string, opts: ChangeDocOptions = {}): string {
  const c = changeExport(input, id);
  const digest = changeDigest(input.map, id);
  const { map } = input;
  const byId = new Map(map.components.map((b) => [b.id, b]));
  const rows: string[] = [];
  const seen = new Set<string>();
  const cell = (t: string) => t.replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();
  const covers = (ids: string[]) => (ids.length ? ids.map((g) => `\`${g}\``).join(", ") : "not decided yet");
  for (const s of c.goals.filter((g) => g.kind === "component")) {
    seen.add(s.component.id);
    rows.push(`| **${cell(s.component.label)}** \`${s.component.id}\` | New | ${cell(s.text) || "—"} | ${covers(s.covers)} |`);
  }
  const reshaped = new Map<string, ChangeGoalExport[]>();
  for (const s of c.goals.filter((g) => g.kind === "goal")) reshaped.set(s.component.id, [...(reshaped.get(s.component.id) ?? []), s]);
  for (const [cid, goals] of reshaped) {
    seen.add(cid);
    const what = goals.map((g) => `${g.text} (\`${g.ref}\`)`).join("; ");
    rows.push(`| **${cell(goals[0].component.label)}** \`${cid}\` | Reshaped | ${cell(what)} | ${covers(goals[0].covers)} |`);
  }
  const used = new Map<string, string[]>();
  for (const s of c.goals) {
    for (const l of [...s.dependsOn, ...s.usedBy]) {
      if (!l.planned || seen.has(l.component)) continue;
      const how = `${l.via ? `through ${l.via}` : "connected"}${l.note ? `: ${l.note}` : ""}`;
      used.set(l.component, [...new Set([...(used.get(l.component) ?? []), how])]);
    }
  }
  for (const [cid, hows] of used) {
    const b = byId.get(cid);
    rows.push(`| **${cell(b?.label ?? cid)}** \`${cid}\` | Used, unchanged | ${cell(hows.join("; "))} | ${covers(b?.covers ?? [])} |`);
  }
  const h = "#".repeat(Math.min(Math.max(opts.level ?? 2, 1), 6));
  const marker = [`change=${c.id}`, `digest=${digest}`, ...(opts.commit ? [`commit=${opts.commit}`] : [])].join(" ");
  const live = opts.link ? `[${c.file}](${opts.link})` : `\`${c.file}\``;
  return [
    `${h} Architecture`,
    "",
    `<!-- ${ARCH_MARKER} ${marker} -->`,
    `Codemap change \`${c.id}\`: ${c.title}. Live design: ${live}${opts.commit ? `. Snapshot at \`${opts.commit}\`` : ""}; regenerate with \`codemap brief --change ${c.id} --format doc\`.`,
    "",
    "```mermaid",
    // The generated-block comment is for map files; in a plan it would point at the wrong place to edit.
    c.mermaid.replace(/^%%.*\n/, ""),
    "```",
    "",
    "| Component | Impact | What changes | Code in |",
    "|---|---|---|---|",
    ...rows,
    "",
    "Each component's code stays inside its covers, and components connect only as drawn. New components and connections are built as their goals say.",
    `<!-- /${ARCH_MARKER} -->`,
    "",
  ].join("\n");
}
