import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    passWithNoTests: true,
    include: [
      "test/react/**/*.test.ts",
      "test/react/**/*.test.tsx",
      "test/automation/**/*.test.ts",
    ],
  },
});
