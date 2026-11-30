import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts", core: "src/core/index.ts", server: "src/server.ts" },
  format: ["esm", "cjs"],
  dts: true,
  clean: true,
  sourcemap: true,
  target: "es2020",
  platform: "neutral",
  treeshake: true,
  external: ["react", "react-dom", "sanity", "@sanity/ui", "@sanity/icons", "@sanity/studio-secrets", "@generic-translation/core"],
});
