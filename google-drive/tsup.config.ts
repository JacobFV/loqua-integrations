import { defineConfig } from "tsup";

export default defineConfig([
  {
    entry: { index: "src/index.ts" },
    format: ["esm", "cjs"],
    dts: true,
    clean: false,
    sourcemap: true,
    target: "es2022",
    platform: "neutral",
    treeshake: true,
    external: ["@generic-translation/core"],
  },
  {
    entry: { cli: "src/cli.ts" },
    format: ["esm"],
    clean: false,
    sourcemap: false,
    target: "es2022",
    platform: "node",
    banner: { js: "#!/usr/bin/env node" },
    external: ["@generic-translation/core"],
  },
]);
