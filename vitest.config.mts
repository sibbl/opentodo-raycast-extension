import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    {
      // Raycast supplies the API at runtime. Let tests define it with vi.mock.
      name: "raycast-api",
      enforce: "pre",
      resolveId(id) {
        if (id === "@raycast/api") return id;
      },
    },
  ],
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
