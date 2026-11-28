#!/usr/bin/env node
// Package the editor as a self-contained macOS app: `node scripts/package-app.mjs [--out <dir>]`.
// Run after `pnpm build`. The main process is bundled with esbuild (so @codemap/core and its
// dependencies need no node_modules), the renderer is the Vite build, and @electron/packager wraps
// them in Codemap.app. The result is ad-hoc signed so it runs on Apple Silicon without a Developer ID.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { packager } from "@electron/packager";
import { build } from "esbuild";

const editor = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const outArg = args.indexOf("--out");
const out = resolve(outArg >= 0 ? args[outArg + 1] : join(editor, "out"));
const arch = process.env.CODEMAP_ARCH ?? process.arch;
const pkg = JSON.parse(readFileSync(join(editor, "package.json"), "utf8"));
const electronVersion = JSON.parse(readFileSync(join(editor, "node_modules/electron/package.json"), "utf8")).version;

for (const f of ["dist/main/preload.cjs", "dist/renderer/index.html"]) {
  if (!existsSync(join(editor, f))) throw new Error(`missing ${f}: run \`pnpm build\` first`);
}

// The app's source tree keeps dist's layout (main/ next to renderer/), which main.ts relies on.
const src = join(out, "app-src");
rmSync(src, { recursive: true, force: true });
mkdirSync(join(src, "main"), { recursive: true });
await build({
  entryPoints: [join(editor, "src/main/main.ts")],
  outfile: join(src, "main/main.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  external: ["electron"],
  logLevel: "warning",
  banner: {
    js: [
      'import { createRequire as __createRequire } from "node:module";',
      "const require = __createRequire(import.meta.url);",
    ].join("\n"),
  },
});
cpSync(join(editor, "dist/main/preload.cjs"), join(src, "main/preload.cjs"));
cpSync(join(editor, "dist/renderer"), join(src, "renderer"), { recursive: true });
writeFileSync(
  join(src, "package.json"),
  JSON.stringify({ name: "codemap-editor", productName: "Codemap", version: pkg.version, type: "module", main: "main/main.js" }, null, 2),
);

const [appDir] = await packager({
  dir: src,
  out,
  name: "Codemap",
  platform: "darwin",
  arch,
  electronVersion,
  appVersion: pkg.version,
  appBundleId: "dev.codemap.editor",
  overwrite: true,
  asar: true,
  prune: false,
  quiet: true,
});
const app = join(appDir, "Codemap.app");
// Packager edits Info.plist, which breaks Electron's own signature; re-sign ad hoc.
execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], { stdio: "inherit" });
console.log(app);
