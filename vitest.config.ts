import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Raycast supplies this module at runtime. Let tests provide a mock.
    alias: { "@raycast/api": "virtual:raycast-api" },
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
