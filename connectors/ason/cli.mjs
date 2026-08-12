#!/usr/bin/env node
// Run one sync.
//
//   node connectors/ason/cli.mjs --entity ent_… [--dry-run] [--fixtures]
//                                [--period 2026-01] [--employees-only]
//
// Config comes from `.env.local` or the environment:
//
//   ASON_BASE_URL     defaults to https://sandbox-api.asonpayroll.com
//   ASON_TOKEN        bearer token, with or without the word "Bearer"
//   ASON_TENANT_ID    optional; the first visible tenant is used otherwise
//   ASON_PAYROLL_ID   optional; the first payroll on that tenant otherwise
//   CONVEX_SITE_URL   the Ledger deployment — its /v1 host
//   LEDGER_API_KEY    a Ledger key with the write scope
//
// A cron would run this with `--dry-run` off and read the exit code: non-zero
// if any period was refused. `--fixtures` runs the same code against recorded
// responses and never touches the network on Ason's side.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { AsonClient } from "./client.mjs";
import { LedgerClient } from "./ledger.mjs";
import { fixtureFetch } from "./fixtures.mjs";
import { sync } from "./sync.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

// `.env.local` is where `npm run setup` already puts the Ledger URL and key, so
// the connector reads the same file rather than inventing a second place for
// configuration to be wrong in.
function env(name, fallback) {
  if (process.env[name]) return process.env[name];
  for (const file of [".env.local", "web/.env.local"]) {
    try {
      const found = new RegExp(`^${name}=(.+)$`, "m").exec(readFileSync(join(root, file), "utf8"));
      if (found) return found[1].trim();
    } catch {
      // No such file is ordinary — one of the two is usually absent.
    }
  }
  return fallback;
}

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name) => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};

const useFixtures = flag("fixtures");
const dryRun = flag("dry-run");
const entityId = value("entity") ?? env("LEDGER_ENTITY_ID");

if (!entityId) {
  console.error("Which books? Pass --entity ent_… (or set LEDGER_ENTITY_ID).");
  process.exit(2);
}

const token = useFixtures ? "test-token" : env("ASON_TOKEN");
if (!token) {
  console.error(
    "No ASON_TOKEN. Put it in .env.local, or run with --fixtures to sync from the recorded responses.",
  );
  process.exit(2);
}

const ason = new AsonClient({
  token,
  baseUrl: env("ASON_BASE_URL", "https://sandbox-api.asonpayroll.com"),
  fetch: useFixtures ? fixtureFetch({ token: "test-token" }) : undefined,
});

const ledger = new LedgerClient({
  baseUrl: env("CONVEX_SITE_URL"),
  apiKey: env("LEDGER_API_KEY"),
  entityId,
});

const log = (line) => console.log(`  ${line}`);

console.log(`\nAson → Ledger${useFixtures ? " (recorded responses)" : ""}${dryRun ? " (dry run)" : ""}\n`);

try {
  const report = await sync({
    ason,
    ledger,
    tenantId: value("tenant") ?? env("ASON_TENANT_ID"),
    payrollId: value("payroll") ?? env("ASON_PAYROLL_ID"),
    dryRun,
    // One month rather than everything unposted. The same option the Payroll
    // screens use when somebody imports the month they are looking at.
    only: value("period") ? [value("period")] : undefined,
    employeesOnly: flag("employees-only"),
    log,
  });

  if (report.wageTypes.unmapped.length > 0) {
    console.log(`\n  Wage types carrying a figure that nothing recognises:\n`);
    for (const { code, name } of report.wageTypes.unmapped) {
      console.log(`    ${code.padEnd(8)} ${name}`);
    }
    console.log(
      `\n  Swissdec's own numbers need no setup, so these are codes your payroll` +
        `\n  invented. Map each on the Payroll → Wage types screen, or POST to` +
        `\n  /v1/entities/${entityId}/payroll/wage-types.\n`,
    );
    process.exit(1);
  }

  console.log(
    `\n  ${report.posted.length} posted, ${report.skipped.length} skipped, ${report.failed.length} refused\n`,
  );
  process.exit(report.failed.length > 0 ? 1 : 0);
} catch (thrown) {
  console.error(`\n  ${thrown.message}\n`);
  process.exit(1);
}
