import { defineConfig } from "tsup";

export default defineConfig([
  {
    // Library entry: Fetch + WebCrypto only, so it runs on Node 20+ and Workers.
    entry: ["src/index.ts"],
    format: ["esm", "cjs"],
    dts: true,
    clean: true,
    sourcemap: true,
    target: "es2022",
    platform: "neutral",
    external: ["@generic-translation/core"],
  },
  {
    // CLI: Node only.
    entry: ["src/cli.ts"],
    format: ["esm"],
    dts: false,
    clean: false,
    sourcemap: false,
    target: "node20",
    platform: "node",
    banner: { js: "#!/usr/bin/env node" },
    external: ["@generic-translation/core"],
  },
]);
