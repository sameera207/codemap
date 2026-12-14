import { defineConfig } from "vitest/config";

// Tests run from the package root; vite.config.ts roots the renderer build in src/renderer.
export default defineConfig({ test: { root: ".", include: ["test/**/*.test.ts"] } });
