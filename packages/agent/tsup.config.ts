import { defineConfig } from "tsup";

// Two entries: the CLI, and the small kill-file helper the dashboard imports (browsewalker/killfile).
// Runtime dependencies stay external and are installed from package.json.
export default defineConfig({
  entry: { cli: "src/cli.ts", killfile: "src/runner/killfile.ts" },
  format: ["esm"],
  target: "node22",
  platform: "node",
  outDir: "dist",
  clean: true,
  sourcemap: true,
  dts: { entry: { killfile: "src/runner/killfile.ts" } },
  splitting: false,
});
