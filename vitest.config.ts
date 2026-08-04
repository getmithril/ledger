import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Unit tests over the pure modules — money arithmetic, period parsing, tax
    // return layout. Integration is covered end to end over real HTTP by
    // scripts/e2e.mjs; this suite is the fast net for the maths underneath it.
    environment: "node",
    include: ["convex/tests/**/*.test.ts"],
  },
});
