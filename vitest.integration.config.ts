import { defineConfig } from "vitest/config";

// Run it with `npm run test:integration`, which brings the database up. One file at a time: one of them switches it off.
export default defineConfig({
  test: {
    name: "integration",
    include: ["test/integration/*.test.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
