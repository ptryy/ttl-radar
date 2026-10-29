import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts"],
    environment: "node",
    testTimeout: 20000,
  },
  resolve: {
    alias: { "@ttl-radar/core": new URL("./packages/core/src/index.ts", import.meta.url).pathname },
  },
});
