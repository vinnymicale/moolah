import { defineConfig } from "vitest/config";
import path from "node:path";

// Runs against a real Postgres. See src/test/db-global-setup.ts.
export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "./src") } },
  test: {
    environment: "node",
    include: ["src/**/*.db.test.ts"],
    globalSetup: ["./src/test/db-global-setup.ts"],
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
