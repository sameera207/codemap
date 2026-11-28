import { existsSync, readFileSync, statSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import type { Edge, EdgeKind } from "@portolan/contract";

export const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

export function isSource(file: string): boolean {
  return EXTENSIONS.some((e) => file.endsWith(e)) && !/\.d\.[cm]?ts$/.test(file);
}

function toPosix(p: string): string {
  return sep === "/" ? p : p.split(sep).join("/");
}

interface Resolver {
  options: ts.CompilerOptions;
  cache: ts.ModuleResolutionCache;
}

const DEFAULT_OPTIONS: ts.CompilerOptions = {
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  allowJs: true,
  resolveJsonModule: true,
};

/** One resolver per tsconfig, so each package resolves with its own settings. */
class Resolvers {
  private byConfig = new Map<string, Resolver>();
  private configForDir = new Map<string, string | undefined>();

  constructor(private readonly root: string) {}

  private configFor(dir: string): string | undefined {
    if (this.configForDir.has(dir)) return this.configForDir.get(dir);
    let found: string | undefined;
    if (existsSync(join(dir, "tsconfig.json"))) found = join(dir, "tsconfig.json");
    else if (existsSync(join(dir, "jsconfig.json"))) found = join(dir, "jsconfig.json");
    else {
      const up = dirname(dir);
      const insideRoot = !relative(this.root, up).startsWith("..");
      found = up !== dir && insideRoot ? this.configFor(up) : undefined;
    }
    this.configForDir.set(dir, found);
    return found;
  }

  forFile(file: string): Resolver {
    const config = this.configFor(dirname(file)) ?? "";
    let r = this.byConfig.get(config);
    if (!r) {
      let options = DEFAULT_OPTIONS;
      if (config) {
        const parsed = ts.getParsedCommandLineOfConfigFile(config, {}, {
          ...ts.sys,
          onUnRecoverableConfigFileDiagnostic: () => {},
        });
        if (parsed) options = { ...parsed.options, allowJs: true, resolveJsonModule: true };
      }
      r = { options, cache: ts.createModuleResolutionCache(dirname(config || file), (s) => s, options) };
      this.byConfig.set(config, r);
    }
    return r;
  }
}

/** `@scope/name/sub` → `@scope/name`; `lodash/fp` → `lodash`. */
function packageName(spec: string): string {
  if (spec.startsWith("node:")) return spec;
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/**
 * Map a resolved build output (`packages/core/dist/index.d.ts`) back to its source
 * (`packages/core/src/index.ts`) using the owning package's tsconfig outDir/rootDir.
 */
function toSourceFile(file: string, outDirs: Map<string, { outDir: string; rootDir: string } | null>): string {
  let dir = dirname(file);
  while (!existsSync(join(dir, "package.json"))) {
    const up = dirname(dir);
    if (up === dir) return file;
    dir = up;
  }
  let dirs = outDirs.get(dir);
  if (dirs === undefined) {
    dirs = null;
    const tsconfig = join(dir, "tsconfig.json");
    if (existsSync(tsconfig)) {
      const parsed = ts.getParsedCommandLineOfConfigFile(tsconfig, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} });
      if (parsed?.options.outDir) {
        dirs = { outDir: parsed.options.outDir, rootDir: parsed.options.rootDir ?? join(dir, "src") };
      }
    }
    if (!dirs && existsSync(join(dir, "src"))) dirs = { outDir: join(dir, "dist"), rootDir: join(dir, "src") };
    outDirs.set(dir, dirs);
  }
  if (!dirs || !file.startsWith(dirs.outDir + sep)) return file;
  const stem = join(dirs.rootDir, relative(dirs.outDir, file)).replace(/(\.d)?\.[cm]?[jt]sx?$/, "");
  for (const ext of EXTENSIONS) if (existsSync(stem + ext)) return stem + ext;
  return file;
}

interface WorkspacePackage {
  dir: string;
  entry?: string;
}

/** Packages defined in this repo, by name, so `@scope/pkg` resolves even without a dependency on it. */
function workspacePackages(root: string, files: string[]): Map<string, WorkspacePackage> {
  const out = new Map<string, WorkspacePackage>();
  for (const f of files) {
    if (!f.endsWith("package.json") || f.includes("node_modules/")) continue;
    try {
      const pkg = JSON.parse(readFileSync(join(root, f), "utf8"));
      if (typeof pkg.name !== "string") continue;
      const dot = typeof pkg.exports === "string" ? pkg.exports : pkg.exports?.["."];
      const entry = [pkg.types, typeof dot === "string" ? dot : dot?.types ?? dot?.default ?? dot?.import, pkg.module, pkg.main].find(
        (e) => typeof e === "string",
      );
      out.set(pkg.name, { dir: join(root, dirname(f)), entry });
    } catch {
      // Not a valid package.json; ignore.
    }
  }
  return out;
}

function probe(stem: string): string | undefined {
  if (existsSync(stem) && !statSync(stem).isDirectory()) return stem;
  const base = stem.replace(/(\.d)?\.[cm]?[jt]sx?$/, "");
  for (const ext of EXTENSIONS) if (existsSync(base + ext)) return base + ext;
  for (const ext of EXTENSIONS) if (existsSync(join(stem, "index" + ext))) return join(stem, "index" + ext);
  return undefined;
}

function resolveWorkspace(spec: string, workspace: Map<string, WorkspacePackage>): string | undefined {
  const name = packageName(spec);
  const pkg = workspace.get(name);
  if (!pkg) return undefined;
  const sub = spec.slice(name.length).replace(/^\//, "");
  if (sub) return probe(join(pkg.dir, sub));
  return pkg.entry ? probe(join(pkg.dir, pkg.entry)) : probe(join(pkg.dir, "index"));
}

interface Reference {
  spec: string;
  kind: EdgeKind;
  pos: number;
}

function references(sf: ts.SourceFile): Reference[] {
  const refs: Reference[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const typeOnly = node.importClause?.isTypeOnly ?? false;
      refs.push({ spec: node.moduleSpecifier.text, kind: typeOnly ? "type-import" : "import", pos: node.getStart(sf) });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      refs.push({ spec: node.moduleSpecifier.text, kind: node.isTypeOnly ? "type-import" : "export", pos: node.getStart(sf) });
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      refs.push({ spec: node.moduleReference.expression.text, kind: "require", pos: node.getStart(sf) });
    } else if (ts.isCallExpression(node)) {
      const [arg] = node.arguments;
      const literal = arg && ts.isStringLiteralLike(arg);
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword && literal) {
        refs.push({ spec: arg.text, kind: "dynamic-import", pos: node.getStart(sf) });
      } else if (ts.isIdentifier(node.expression) && node.expression.text === "require" && literal) {
        refs.push({ spec: arg.text, kind: "require", pos: node.getStart(sf) });
      }
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      refs.push({ spec: node.argument.literal.text, kind: "type-import", pos: node.getStart(sf) });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return refs;
}

function asResolved(file: string | undefined): ts.ResolvedModuleFull | undefined {
  return file ? { resolvedFileName: file, extension: ts.Extension.Ts } : undefined;
}

function scriptKind(file: string): ts.ScriptKind {
  if (file.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (file.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/.test(file)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

/** Every file-to-file and file-to-package reference in `files` (repo-relative). */
export function extractEdges(
  rootDir: string,
  files: string[],
  repoFiles: string[] = files,
): { edges: Edge[]; unresolved: string[] } {
  const root = resolve(rootDir);
  const resolvers = new Resolvers(root);
  const outDirs = new Map<string, { outDir: string; rootDir: string } | null>();
  const workspace = workspacePackages(root, repoFiles);
  const edges: Edge[] = [];
  const unresolved: string[] = [];

  for (const from of files) {
    const abs = join(root, from);
    if (!existsSync(abs)) continue;
    const sf = ts.createSourceFile(abs, readFileSync(abs, "utf8"), ts.ScriptTarget.Latest, true, scriptKind(abs));
    const { options, cache } = resolvers.forFile(abs);
    for (const ref of references(sf)) {
      const line = sf.getLineAndCharacterOfPosition(ref.pos).line + 1;
      if (isBuiltin(ref.spec)) {
        edges.push({ from, package: ref.spec.startsWith("node:") ? ref.spec : `node:${ref.spec}`, kind: "package", line });
        continue;
      }
      const bare = !ref.spec.startsWith(".") && !ref.spec.startsWith("/");
      const resolved =
        ts.resolveModuleName(ref.spec, abs, options, ts.sys, cache).resolvedModule ??
        (bare ? asResolved(resolveWorkspace(ref.spec, workspace)) : undefined);
      if (!resolved) {
        if (bare) edges.push({ from, package: packageName(ref.spec), kind: "package", line });
        else unresolved.push(`${from}:${line} ${ref.spec}`);
        continue;
      }
      const target = toSourceFile(resolved.resolvedFileName, outDirs);
      const rel = toPosix(relative(root, target));
      if (rel.startsWith("..") || rel.includes("node_modules/")) {
        if (bare) edges.push({ from, package: packageName(ref.spec), kind: "package", line });
        continue;
      }
      edges.push({ from, to: rel, kind: ref.kind, line });
    }
  }
  return { edges, unresolved };
}
