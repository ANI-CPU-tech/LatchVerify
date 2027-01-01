import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // Prompts draw plain ASCII symbols on a TERM=linux console; the tests expect the usual ones.
    env: { TERM: "xterm-256color" },
    setupFiles: ["tests/setup.ts"],
  },
});
