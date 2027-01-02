import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // web/ imports the shared schemas under this name, as web/vite.config.ts sets up.
  resolve: { alias: { "@schema": fileURLToPath(new URL("./src/schema", import.meta.url)) } },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // Prompts draw plain ASCII symbols on a TERM=linux console; the tests expect the usual ones.
    env: { TERM: "xterm-256color" },
    setupFiles: ["tests/setup.ts"],
  },
});
