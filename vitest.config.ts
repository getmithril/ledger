import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Unit tests over the pure modules — money arithmetic, period parsing, tax
    // return layout. Integration is covered end to end over real HTTP by
    // scripts/e2e.mjs; this suite is the fast net for the maths underneath it.
    environment: "node",
    // `connectors/` is here for one reason: the payroll screens call the Ason
    // connector's `sync()` directly, so its control flow is now product
    // behaviour rather than a script's, and it deserves the fast net too. It
    // runs against the recorded Ason fixtures and a stub ledger — the version
    // that posts into a real deployment is `scripts/ason-connector-e2e.mjs`.
    include: ["convex/tests/**/*.test.ts", "connectors/tests/**/*.test.mjs"],
  },
});
