import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["scripts/api.e2e.test.js"],
    testTimeout: 60000,
    hookTimeout: 30000,
    fileParallelism: false,
    sequence: { concurrent: false },
  },
});
