import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // Each probe starts a Node process that compiles a NestJS app.
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
