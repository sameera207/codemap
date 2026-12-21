import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, posix } from "node:path";
import { parse as parseYaml } from "yaml";
import { GENERATED_END, GENERATED_START, splitFrontmatter } from "./markdown.js";
import { parseCodebases, remoteTarget, resolveComponentCodebases } from "./codebases.js";
import { CHANGE_NOTE_KINDS, COMPONENT_KINDS, type Change, type ChangeRepo, type ChangeNote, type ChangeNoteKind, type Component, type Codebase, type ComponentKind, type CodeMap, type Finding, type Goal, type Operation, type Port, type PortField, type Line } from "./types.js";

export interface LoadedMap {
  map: CodeMap;
  findings: Finding[];
}

const KNOWN_COMPONENT_KEYS = new Set(["codemap", "id", "label", "description", "status", "goal", "goals", "change", "kind", "covers", "ports", "lines", "dragons", "codebase", "container"]);

function titleCase(id: string): string {
  return basename(id)
    .split(/[_-]+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function parseField(v: unknown): PortField {
  if (typeof v === "string") return { type: v };
  if (typeof v === "object" && v !== null && !Array.isArray(v)) {
    const f = v as { type?: unknown; optional?: unknown; enum?: unknown };
    const field: PortField = { type: typeof f.type === "string" ? f.type : Array.isArray(f.enum) ? "enum" : "unknown" };
    if (f.optional === true) field.optional = true;
    if (Array.isArray(f.enum)) field.enum = f.enum.map(String);
    return field;
  }
  return { type: "unknown" };
}

function parseFields(v: unknown): Record<string, PortField> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
  return Object.fromEntries(Object.entries(v).map(([k, f]) => [k, parseField(f)]));
}

function parsePort(file: string, text: string, componentId: string, findings: Finding[]): Port | undefined {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (e) {
    findings.push({ check: "parse", severity: "error", file, component: componentId, message: `invalid YAML: ${(e as Error).message}` });
    return undefined;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    findings.push({ check: "parse", severity: "error", file, component: componentId, message: "port file must be a YAML mapping" });
    return undefined;
  }
  const p = raw as Record<string, unknown>;
  if (typeof p.name !== "string") {
    findings.push({ check: "parse", severity: "error", file, component: componentId, message: "port is missing `name`" });
    return undefined;
  }
  // `box:` is the key's name from before boxes became components; still read.
  const owner = p.component ?? p.box;
  if (owner !== undefined && owner !== componentId) {
    findings.push({
      check: "map",
      severity: "error",
      file,
      component: componentId,
      message: `port ${p.name} declares component ${String(owner)} but lives in component ${componentId}`,
    });
  }
  const operations: Operation[] = Array.isArray(p.operations)
    ? p.operations
        .filter((o): o is Record<string, unknown> => typeof o === "object" && o !== null)
        .map((o) => ({
          name: String(o.name ?? ""),
          input: parseFields(o.input),
          output: parseFields(o.output),
          errors: Array.isArray(o.errors) ? o.errors.map(String) : [],
        }))
    : [];
  const types =
    typeof p.types === "object" && p.types !== null
      ? Object.fromEntries(Object.entries(p.types).map(([k, v]) => [k, parseFields(v)]))
      : {};
  const implementedBy =
    typeof p.implemented_by === "object" && p.implemented_by !== null
      ? Object.fromEntries(Object.entries(p.implemented_by).map(([k, v]) => [k, String(v)]))
      : {};
  return {
    name: p.name,
    component: componentId,
    direction: p.direction === "outbound" ? "outbound" : "inbound",
    version: p.version === undefined ? undefined : String(p.version),
    implementedBy,
    operations,
    types,
    file,
  };
}

function parseLines(v: unknown, from: string, file: string, findings: Finding[]): Line[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) {
    findings.push({ check: "parse", severity: "error", file, component: from, message: "`lines` must be a list" });
    return [];
  }
  const lines: Line[] = [];
  for (const l of v) {
    if (typeof l === "string") lines.push({ from, to: l });
    else if (typeof l === "object" && l !== null && typeof (l as { to?: unknown }).to === "string") {
      const { to, via, note, goal, remove } = l as { to: string; via?: unknown; note?: unknown; goal?: unknown; remove?: unknown };
      const line: Line = { from, to };
      if (via !== undefined) line.via = String(via);
      if (goal !== undefined && goal !== null) {
        if (typeof goal === "string" && GOAL_ID.test(goal)) line.goal = goal;
        else findings.push({ check: "parse", severity: "error", file, component: from, message: `line to ${to}: \`goal\` must be the ID of one of ${from}'s open goals` });
      }
      if (remove !== undefined && remove !== null) {
        if (typeof remove !== "string" || !GOAL_ID.test(remove)) findings.push({ check: "parse", severity: "error", file, component: from, message: `line to ${to}: \`remove\` must be the ID of one of ${from}'s open goals` });
        else if (line.goal) findings.push({ check: "parse", severity: "error", file, component: from, message: `line to ${to}: a line planned for goal ${line.goal} isn't built yet, so there's nothing to remove: delete the line instead of marking it \`remove\`` });
        else line.remove = remove;
      }
      if (note !== undefined && note !== null) {
        if (typeof note === "string") {
          if (note.trim()) line.note = note.trim();
        } else findings.push({ check: "parse", severity: "error", file, component: from, message: `line to ${to}: \`note\` must be text` });
      }
      lines.push(line);
    } else {
      findings.push({ check: "parse", severity: "error", file, component: from, message: `invalid line ${JSON.stringify(l)}` });
    }
  }
  return lines;
}

function loadComponent(root: string, mapRoot: string, id: string, findings: Finding[], declared: Map<string, string>): Component | undefined {
  const file = posix.join(mapRoot, id, `${basename(id)}.md`);
  let fm: Record<string, unknown> | undefined;
  try {
    fm = splitFrontmatter(readFileSync(join(root, file), "utf8")).frontmatter;
  } catch (e) {
    findings.push({ check: "parse", severity: "error", file, component: id, message: (e as Error).message });
    return undefined;
  }
  if (!fm) {
    findings.push({ check: "parse", severity: "error", file, component: id, message: "component file has no frontmatter" });
    return undefined;
  }
  if (fm.description !== undefined && typeof fm.description !== "string") {
    findings.push({ check: "parse", severity: "error", file, component: id, message: "`description` must be a string" });
  }
  if (fm.status !== undefined && fm.status !== "planned") {
    findings.push({ check: "parse", severity: "error", file, component: id, message: "`status` must be `planned` (or left out once the component is built)" });
  }
  if (fm.goal !== undefined && typeof fm.goal !== "string") {
    findings.push({ check: "parse", severity: "error", file, component: id, message: "`goal` must be a string" });
  }
  const goals = parseGoals(fm.goals, id, file, findings);
  if (fm.codemap !== 1) {
    findings.push({ check: "parse", severity: "error", file, component: id, message: "frontmatter must declare `codemap: 1`" });
  }
  if (fm.change !== undefined && (typeof fm.change !== "string" || !GOAL_ID.test(fm.change))) {
    findings.push({ check: "parse", severity: "error", file, component: id, message: `\`change\` must be the ID of a change in ${CHANGES_DIR}/` });
  }
  if (fm.id !== undefined && fm.id !== id) {
    findings.push({
      check: "map",
      severity: "error",
      file,
      component: id,
      message: `id ${String(fm.id)} does not match the folder path ${id} (component ID = folder path)`,
    });
  }
  if (fm.codebase !== undefined) {
    if (typeof fm.codebase === "string" && fm.codebase.trim()) declared.set(id, fm.codebase.trim());
    else findings.push({ check: "parse", severity: "error", file, component: id, message: "`codebase` must be the ID of a codebase in system.md" });
  }
  // `component` was the default kind's name before components became components; read it as `module`.
  const kind = (fm.kind === undefined || fm.kind === "component" ? "module" : fm.kind) as ComponentKind;
  if (!COMPONENT_KINDS.includes(kind)) {
    findings.push({ check: "parse", severity: "error", file, component: id, message: `unknown kind ${String(fm.kind)}` });
  }
  const covers = fm.covers ?? [];
  if (!Array.isArray(covers) || !covers.every((c) => typeof c === "string")) {
    findings.push({ check: "parse", severity: "error", file, component: id, message: "`covers` must be a list of strings" });
  }
  const ports: Port[] = [];
  for (const rel of Array.isArray(fm.ports) ? fm.ports : []) {
    const portFile = posix.join(mapRoot, id, String(rel));
    if (!existsSync(join(root, portFile))) {
      findings.push({ check: "map", severity: "error", file, component: id, message: `port file ${portFile} does not exist` });
      continue;
    }
    const port = parsePort(portFile, readFileSync(join(root, portFile), "utf8"), id, findings);
    if (port) ports.push(port);
  }
  if (fm.container !== undefined && typeof fm.container !== "boolean") {
    findings.push({ check: "parse", severity: "error", file, component: id, message: "`container` must be true or false" });
  }
  const extra = Object.fromEntries(Object.entries(fm).filter(([k]) => !KNOWN_COMPONENT_KEYS.has(k)));
  return {
    id,
    label: typeof fm.label === "string" ? fm.label : titleCase(id),
    ...(typeof fm.description === "string" && fm.description.trim() ? { description: fm.description.trim() } : {}),
    ...(fm.status === "planned" ? { status: "planned" as const } : {}),
    ...(typeof fm.goal === "string" && fm.goal.trim() ? { goal: fm.goal.trim() } : {}),
    ...(goals.length ? { goals } : {}),
    ...(typeof fm.change === "string" && fm.change.trim() ? { change: fm.change.trim() } : {}),
    kind: COMPONENT_KINDS.includes(kind) ? kind : "module",
    covers: Array.isArray(covers) ? covers.map(String) : [],
    ports,
    lines: goalLines(parseLines(fm.lines, id, file, findings), goals, id, file, findings),
    dragons: fm.dragons === true,
    ...(fm.container === true ? { container: true as const } : {}),
    file,
    extra,
  };
}

/** A goal ID: lowercase words joined by hyphens, e.g. `png-export`. */
export const GOAL_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** `goals:` — a list of `{ id, text }`, IDs unique within the component. */
function parseGoals(raw: unknown, id: string, file: string, findings: Finding[]): Goal[] {
  if (raw === undefined || raw === null) return [];
  const bad = (message: string) => findings.push({ check: "parse", severity: "error", file, component: id, message });
  if (!Array.isArray(raw)) {
    bad("`goals` must be a list of `{ id, text }`");
    return [];
  }
  const goals: Goal[] = [];
  for (const g of raw) {
    const gid = (g as { id?: unknown })?.id;
    const text = (g as { text?: unknown })?.text;
    const change = (g as { change?: unknown })?.change;
    if (typeof gid !== "string" || !GOAL_ID.test(gid)) {
      bad(`each goal needs an \`id\` of lowercase words joined by hyphens (got ${JSON.stringify(gid ?? null)})`);
      continue;
    }
    if (typeof text !== "string" || !text.trim()) {
      bad(`goal ${gid} needs a \`text\` saying what to build`);
      continue;
    }
    if (goals.some((o) => o.id === gid)) {
      bad(`goal ${gid} is listed twice`);
      continue;
    }
    if (change !== undefined && change !== null && (typeof change !== "string" || !GOAL_ID.test(change))) {
      bad(`goal ${gid}: \`change\` must be the ID of a change in ${CHANGES_DIR}/`);
      continue;
    }
    goals.push({ id: gid, text: text.trim(), ...(typeof change === "string" ? { change } : {}) });
  }
  return goals;
}

/** A line planned for a goal needs that goal open on the component it starts from; otherwise it's an ordinary line. */
function goalLines(lines: Line[], goals: Goal[], id: string, file: string, findings: Finding[]): Line[] {
  return lines.map((l) => {
    if (l.remove && !goals.some((g) => g.id === l.remove)) {
      findings.push({
        check: "map",
        severity: "error",
        file,
        component: id,
        message: `line to ${l.to} is to be removed by goal ${l.remove}, but ${id} has no open goal ${l.remove}. Delete the line if the code no longer uses ${l.to}, or remove \`remove:\` to keep it`,
      });
      const { remove: _, ...rest } = l;
      l = rest;
    }
    if (!l.goal || goals.some((g) => g.id === l.goal)) return l;
    findings.push({
      check: "map",
      severity: "error",
      file,
      component: id,
      message: `line to ${l.to} is planned for goal ${l.goal}, but ${id} has no open goal ${l.goal}. Remove \`goal:\` from the line once the goal is built, or the line if it's dropped`,
    });
    const { goal: _, ...rest } = l;
    return rest;
  });
}

/** Folder under the map root that holds change files; not a component. */
export const CHANGES_DIR = "changes";

/** A change file's body: the design, without its `# Title` heading and the generated block. */
function changeBody(body: string): string {
  const start = body.indexOf(GENERATED_START);
  const end = body.indexOf(GENERATED_END);
  const text = start >= 0 && end > start ? body.slice(0, start) + body.slice(end + GENERATED_END.length) : body;
  return text.replace(/^\s*# [^\n]*\n/, "").trim();
}

/** A change's `notes:` list; bad entries are reported and skipped. */
function parseNotes(raw: unknown, bad: (message: string) => void): ChangeNote[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    bad("`notes` must be a list");
    return [];
  }
  const notes: ChangeNote[] = [];
  const seen = new Set<string>();
  for (const n of raw as Record<string, unknown>[]) {
    const nid = typeof n?.id === "string" ? n.id : "";
    if (!GOAL_ID.test(nid)) {
      bad(`note ${nid || "(no id)"}: \`id\` must be lowercase words joined by hyphens`);
      continue;
    }
    if (seen.has(nid)) bad(`note ${nid} is listed twice`);
    seen.add(nid);
    if (!CHANGE_NOTE_KINDS.includes(n.kind as ChangeNoteKind)) {
      bad(`note ${nid}: \`kind\` must be one of ${CHANGE_NOTE_KINDS.join(", ")}`);
      continue;
    }
    if (typeof n.text !== "string" || !n.text.trim()) {
      bad(`note ${nid} needs \`text\``);
      continue;
    }
    const about = typeof n.about === "string" ? [n.about] : Array.isArray(n.about) ? n.about.filter((a): a is string => typeof a === "string") : [];
    notes.push({
      id: nid,
      kind: n.kind as ChangeNoteKind,
      text: n.text.trim(),
      ...(about.length ? { about } : {}),
      ...(typeof n.answer === "string" && n.answer.trim() ? { answer: n.answer.trim() } : {}),
      ...(n.resolved === true ? { resolved: true } : {}),
    });
  }
  return notes;
}

/** `<mapRoot>/changes/<id>.md`: changes being designed or built. */
function loadChanges(root: string, mapRoot: string, findings: Finding[]): Change[] {
  const dir = join(root, mapRoot, CHANGES_DIR);
  if (!existsSync(dir)) return [];
  const changes: Change[] = [];
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".md")).sort()) {
    const id = name.slice(0, -3);
    const file = posix.join(mapRoot, CHANGES_DIR, name);
    const bad = (message: string) => findings.push({ check: "parse", severity: "error", file, message });
    let parsed;
    try {
      parsed = splitFrontmatter(readFileSync(join(root, file), "utf8"));
    } catch (e) {
      bad((e as Error).message);
      continue;
    }
    const fm = parsed.frontmatter;
    if (!fm) {
      bad("change file has no frontmatter");
      continue;
    }
    if (!GOAL_ID.test(id)) bad(`change file name ${name}: use lowercase words joined by hyphens, e.g. refunds.md`);
    if (fm.id !== undefined && fm.id !== id) bad(`id ${String(fm.id)} does not match the file name ${name} (change ID = file name)`);
    if (fm.codemap !== 1) bad("frontmatter must declare `codemap: 1`");
    if (fm.source !== undefined && (typeof fm.source !== "string" || !fm.source.trim())) bad("`source` must be a URL or repo path");
    const repos: ChangeRepo[] = [];
    if (fm.repos !== undefined) {
      if (!Array.isArray(fm.repos)) bad("`repos` must be a list of { codebase, pr?, first? }");
      else
        for (const r of fm.repos as unknown[]) {
          const e = (typeof r === "object" && r !== null ? r : {}) as Record<string, unknown>;
          if (typeof e.codebase !== "string" || !e.codebase) {
            bad(`each of \`repos\` needs a \`codebase\`: ${JSON.stringify(r)}`);
            continue;
          }
          repos.push({ codebase: e.codebase, ...(typeof e.pr === "string" && e.pr.trim() ? { pr: e.pr.trim() } : {}), ...(e.first === true ? { first: true } : {}) });
        }
    }
    changes.push({
      id,
      title: typeof fm.title === "string" && fm.title.trim() ? fm.title.trim() : titleCase(id),
      ...(typeof fm.source === "string" && fm.source.trim() ? { source: fm.source.trim() } : {}),
      ...(repos.length ? { repos } : {}),
      notes: parseNotes(fm.notes, bad),
      body: changeBody(parsed.body),
      file,
    });
  }
  return changes;
}

/** Goals name a change that exists; a planned component loses its tag once built; an empty change is finished. */
function changeFindings(components: Component[], changes: Change[], findings: Finding[]): void {
  const known = new Set(changes.map((c) => c.id));
  const used = new Set<string>();
  for (const b of components) {
    if (b.change) {
      used.add(b.change);
      if (!known.has(b.change)) findings.push({ check: "map", severity: "error", file: b.file, component: b.id, message: `${b.id} is part of change ${b.change}, but there's no ${CHANGES_DIR}/${b.change}.md` });
      if (b.status !== "planned") {
        findings.push({ check: "map", severity: "error", file: b.file, component: b.id, message: `${b.id} is built: remove \`change: ${b.change}\` (a change's new components drop the tag once built)` });
      }
    }
    for (const g of b.goals ?? []) {
      if (!g.change) continue;
      used.add(g.change);
      if (!known.has(g.change)) findings.push({ check: "map", severity: "error", file: b.file, component: b.id, message: `goal ${b.id}#${g.id} is part of change ${g.change}, but there's no ${CHANGES_DIR}/${g.change}.md` });
    }
  }
  const ids = new Set(components.map((b) => b.id));
  for (const c of changes) {
    for (const n of c.notes) {
      for (const a of n.about ?? []) {
        if (!ids.has(a)) findings.push({ check: "map", severity: "warning", file: c.file, message: `note ${n.id} in change ${c.id} is about ${a}, which isn't a component` });
      }
    }
    if (!used.has(c.id)) {
      findings.push({ check: "map", severity: "warning", file: c.file, message: `change ${c.id} has no goals left: delete ${c.file} if it's built (\`codemap change done ${c.id}\`), or add its goals` });
    }
  }
}

/** `container: true` sits on top-level `module` components only (C4 levels spec, map format rules). */
function containerRules(components: Component[], findings: Finding[]): void {
  for (const b of components) {
    if (!b.container) continue;
    if (b.parent) {
      findings.push({ check: "map", severity: "error", file: b.file, component: b.id, message: `Containers sit at the top level; move \`${b.id}\` out first.` });
    }
    if (b.kind !== "module") {
      findings.push({ check: "map", severity: "error", file: b.file, component: b.id, message: `container ${b.id} is a ${b.kind}: a container's kind must be \`module\`` });
    }
  }
}

/** Component folders under the map root: every folder holding `<name>/<name>.md`. */
function componentIds(root: string, mapRoot: string): string[] {
  const ids: string[] = [];
  const walk = (rel: string) => {
    const dir = join(root, mapRoot, rel);
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name === "ports" || e.name.startsWith(".") || (!rel && e.name === CHANGES_DIR)) continue;
      const id = rel ? `${rel}/${e.name}` : e.name;
      if (existsSync(join(dir, e.name, `${e.name}.md`))) ids.push(id);
      walk(id);
    }
  };
  if (existsSync(join(root, mapRoot))) walk("");
  return ids.sort();
}

/** Load and validate the map under `mapRoot` (SPEC §4–5). */
export function loadMap(root: string, mapRoot: string): LoadedMap {
  const findings: Finding[] = [];
  const components: Component[] = [];
  const declaredCodebase = new Map<string, string>();
  for (const id of componentIds(root, mapRoot)) {
    const component = loadComponent(root, mapRoot, id, findings, declaredCodebase);
    if (component) components.push(component);
  }
  const byId = new Map(components.map((b) => [b.id, b]));
  for (const component of components) {
    for (let up = posix.dirname(component.id); up !== "."; up = posix.dirname(up)) {
      if (byId.has(up)) {
        component.parent = up;
        break;
      }
    }
  }

  let systemFile: string | undefined;
  let systemLabel = "System";
  let codebases: Codebase[] = [];
  const sys = posix.join(mapRoot, "system.md");
  if (existsSync(join(root, sys))) {
    systemFile = sys;
    try {
      const fm = splitFrontmatter(readFileSync(join(root, sys), "utf8")).frontmatter;
      if (typeof fm?.label === "string") systemLabel = fm.label;
      codebases = parseCodebases(root, fm?.codebases, sys, findings);
    } catch (e) {
      findings.push({ check: "parse", severity: "error", file: sys, message: (e as Error).message });
    }
  }
  resolveComponentCodebases(components, codebases, declaredCodebase, findings);
  containerRules(components, findings);
  const changes = loadChanges(root, mapRoot, findings);
  changeFindings(components, changes, findings);
  for (const c of changes)
    for (const r of c.repos ?? []) {
      const cb = codebases.find((x) => x.id === r.codebase);
      if (!cb) findings.push({ check: "map", severity: "error", file: c.file, message: `change ${c.id} spans unknown codebase ${r.codebase}; declare it under \`codebases\` in system.md` });
      else if (cb.home) findings.push({ check: "map", severity: "error", file: c.file, message: `change ${c.id}: ${r.codebase} is this repo; \`repos\` lists the other repos the change spans` });
    }

  const ports = components.flatMap((b) => b.ports);
  const portOwner = new Map<string, string>();
  for (const port of ports) {
    const prev = portOwner.get(port.name);
    if (prev) {
      findings.push({ check: "map", severity: "error", file: port.file, component: port.component, message: `port name ${port.name} is also used by component ${prev}` });
    } else portOwner.set(port.name, port.component);
  }

  const lines = components.flatMap((b) => b.lines);
  for (const line of lines) {
    const file = byId.get(line.from)?.file;
    const target = byId.get(line.to);
    const remote = remoteTarget(line.to);
    if (remote) {
      // A component in another repo's own map: checked against that map (cross-repo check), not here.
      const cb = codebases.find((c) => c.id === remote.codebase);
      if (!cb) findings.push({ check: "map", severity: "error", file, component: line.from, message: `line to ${line.to}: unknown codebase ${remote.codebase}; declare it under \`codebases\` in system.md` });
      else if (cb.home) findings.push({ check: "map", severity: "error", file, component: line.from, message: `line to ${line.to}: ${remote.codebase} is this repo; name the component without \`${remote.codebase}:\`` });
      if (!remote.id) findings.push({ check: "map", severity: "error", file, component: line.from, message: `line to ${line.to} names no component after \`${remote.codebase}:\`` });
      continue;
    }
    if (!target) {
      findings.push({ check: "map", severity: "error", file, component: line.from, message: `line to unknown component ${line.to}` });
      continue;
    }
    if (line.to === line.from) {
      findings.push({ check: "map", severity: "error", file, component: line.from, message: "line points at its own component" });
    }
    // `via` names the target's inbound port, or the source's outbound (driven) port.
    const source = byId.get(line.from)!;
    const viaKnown = target.ports.some((p) => p.name === line.via) || source.ports.some((p) => p.name === line.via && p.direction === "outbound");
    if (line.via !== undefined && !viaKnown) {
      findings.push({
        check: "map",
        severity: "error",
        file,
        component: line.from,
        target: line.to,
        message: `line ${line.from} → ${line.to} goes via ${line.via}, which is neither a port of ${line.to} nor an outbound port of ${line.from}`,
      });
    }
  }

  return { map: { mapRoot, systemFile, systemLabel, codebases, components, lines, ports, changes }, findings };
}
