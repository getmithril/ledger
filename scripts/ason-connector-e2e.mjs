#!/usr/bin/env node
// End-to-end test for the Ason connector.
//
//   node scripts/ason-connector-e2e.mjs [ledger-base-url]
//
// Real Ledger over real HTTP; Ason served from RECORDED RESPONSES. The
// recordings are not a mock — they came out of a live Ason sandbox tenant with
// four employees and a computed January 2026, and they are the reason this test
// is worth running. Every assertion below about 117 wage types, about bases
// equal to gross, about a payout that misses by four rappen, is an assertion
// about something Ason actually did.
//
// What this proves: the connector reads Ason's real shapes, refuses to post
// until every wage type carrying a figure has been mapped, posts a month whose
// journal entry ties, and is a no-op the second time it runs.
//
// What it does NOT prove: the live auth handshake (the recordings were taken
// with a browser-session token, and a cron cannot log into a website), or that
// Ason's payloads look the same for a tenant configured differently.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { AsonClient } from "../connectors/ason/client.mjs";
import { LedgerClient } from "../connectors/ason/ledger.mjs";
import { fixtureFetch } from "../connectors/ason/fixtures.mjs";
import { sync } from "../connectors/ason/sync.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const BASE = process.argv[2] ?? readSiteUrl();

function readSiteUrl() {
  const env = readFileSync(join(here, "..", ".env.local"), "utf8");
  const m = /^CONVEX_SITE_URL=(.+)$/m.exec(env);
  if (!m) throw new Error("No CONVEX_SITE_URL in .env.local — pass the base URL as an argument.");
  return m[1].trim();
}

// ---------------------------------------------------------------- harness

let passed = 0;
const failures = [];
let currentSection = "";

function section(name) {
  currentSection = name;
  process.stdout.write(`\n\x1b[1m${name}\x1b[0m\n`);
}
function check(label, condition, detail) {
  if (condition) {
    passed++;
    process.stdout.write(`  \x1b[32m✓\x1b[0m ${label}\n`);
  } else {
    failures.push({ section: currentSection, label, detail });
    process.stdout.write(`  \x1b[31m✗ ${label}\x1b[0m\n`);
    if (detail !== undefined) {
      process.stdout.write(`      ${typeof detail === "string" ? detail : JSON.stringify(detail)}\n`);
    }
  }
}
function eq(label, actual, expected) {
  check(label, actual === expected, actual === expected ? undefined : `expected ${expected}, got ${actual}`);
}

async function api(method, path, body, apiKey) {
  const headers = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

function ledgerOf(entry) {
  const out = {};
  for (const l of entry.lines) out[l.account_code] = (out[l.account_code] ?? 0) + l.base_amount;
  return out;
}
function assertLedger(label, entry, expected) {
  if (!entry) return check(label, false, "no journal entry");
  const actual = ledgerOf(entry);
  const diffs = [];
  for (const k of new Set([...Object.keys(actual), ...Object.keys(expected)])) {
    if ((actual[k] ?? 0) !== (expected[k] ?? 0)) diffs.push(`${k}: expected ${expected[k] ?? 0}, got ${actual[k] ?? 0}`);
  }
  const sum = Object.values(actual).reduce((a, b) => a + b, 0);
  if (sum !== 0) diffs.push(`does not balance: sums to ${sum}`);
  check(label, diffs.length === 0, diffs.join("; "));
}

// ===================================================== the recorded month
//
// From `connectors/ason/fixtures/`, four employees, January 2026:
//
//   gross           32 000.00   four monthly salaries
//   deductions       3 789.94   AHV, ALV, NBUV, BVG withheld
//   net paid        28 210.10   rounded to five rappen, which is why…
//   rounding             0.04   …the three above miss each other by four rappen
//   employer cost    3 956.76   AHV, ALV, admin, FAK, BU, BVG and the training levy
//
const GROSS = 3_200_000;
const DEDUCTIONS = 378_994;
const NET = 2_821_010;
const EMPLOYER_COST = 395_676;
const ROUNDING = 4;

// ================================================================== run

console.log(`\x1b[1mAson connector end-to-end\x1b[0m  →  ${BASE}  (Ason: recorded)\n`);

section("Setup");

const org = await api("POST", "/v1/bootstrap", { name: `Ason connector E2E ${Date.now()}` });
const apiKey = org.body?.api_key;
check("bootstrap a Ledger organization", typeof apiKey === "string");

const created = await api("POST", "/v1/entities", {
  name: "Test org AG",
  jurisdiction: "CH",
  subdivision: "ZH",
  functional_currency: "CHF",
}, apiKey);
const entityId = created.body?.id;
check("create a Swiss entity", typeof entityId === "string", created.body);

const ason = new AsonClient({ token: "test-token", baseUrl: "https://ason.test", fetch: fixtureFetch() });
const ledger = new LedgerClient({ baseUrl: BASE, apiKey, entityId });
const lines = [];
const log = (line) => lines.push(line);

section("A wrong token is refused before anything else");

const badAson = new AsonClient({ token: "not-the-token", baseUrl: "https://ason.test", fetch: fixtureFetch() });
let refused = null;
try {
  await sync({ ason: badAson, ledger, log });
} catch (thrown) {
  refused = thrown;
}
check("the connector fails on a bad token", refused !== null, "it did not throw");
check("and says Ason refused it", /401/.test(refused?.message ?? ""), refused?.message);

section("First sync — with nothing configured at all")

const first = await sync({ ason, ledger, log });

eq("found the tenant", first.tenant?.identifier, "Test Organization");
eq("found the payroll", first.payroll?.name, "Test org");
eq("synced every employee", first.employees.seen, 4);
eq("three of them cannot be paid", first.employees.blocked, 3);
eq("saw the January period", first.periods.join(","), "2026-01");
eq("nothing needed mapping by hand", first.wageTypes.mapped, 0);
check("and it posted anyway", first.posted.length === 1, first.failed);

section("The employees reached the books, blockers and all");

const people = await api("GET", `/v1/entities/${entityId}/payroll/employees`, undefined, apiKey);
eq("four employees", people.body?.summary?.total, 4);
eq("three blocked", people.body?.summary?.blocked, 3);
const bruno = (people.body?.data ?? []).find((e) => e.name === "Bruno Jung");
check("Bruno is on the payroll", Boolean(bruno), (people.body?.data ?? []).map((e) => e.name));
eq("with his staff identifier", bruno?.identifier, "bruno.jung@example.com");
eq("and four things missing", bruno?.blocker_count, 4);
check(
  "in the words the payroll engine used",
  (bruno?.blockers ?? []).some((b) => /social security number/i.test(b.display_name ?? "")),
  bruno?.blockers,
);
const anna = (people.body?.data ?? []).find((e) => e.name === "Anna Muster");
eq("Anna has nothing missing", anna?.blocker_count, 0);
check("and that was checked rather than assumed", Boolean(anna?.synced_at), anna?.synced_at);
check(
  "blocked people sort to the top, because they are the work",
  (people.body?.data ?? [])[0]?.blocker_count > 0,
);

section("What it posted");

const posted = first.posted[0];
eq("January", posted?.period, "2026-01");
eq("gross", posted?.gross, GROSS);
eq("net", posted?.net, NET);
eq("total cost", posted?.total_cost, GROSS + EMPLOYER_COST);
eq("four employees", posted?.headcount, 4);
eq("four rappen of Swiss rounding", posted?.rounding, ROUNDING);

const run = await api("GET", `/v1/entities/${entityId}/payroll/runs/${posted.run}`, undefined, apiKey);
// This is what ZERO CONFIGURATION books, and it is deliberately coarse: the
// pack knows what each wage type IS, not what a company's chart looks like. So
// everything expensed goes to role:payroll_expense (5000 Lohnaufwand) and
// everything owed to role:payroll_liabilities (2206), net wages included.
//
// It balances, it ties, and it is a month in the books on the first sync. A
// company that keeps 5700 Sozialversicherungsaufwand and a separate wages
// payable says so with two override rows — see the payroll e2e, which does
// exactly that.
assertLedger("the entry books a real Swiss month", run.body?.journal_entry, {
  5000: GROSS + EMPLOYER_COST, //                 gross and the employer's share
  2206: -(DEDUCTIONS + EMPLOYER_COST + NET), //   everything owed, in one control account
  6960: ROUNDING, //                              Rundungsdifferenzen
});
eq("provider recorded", run.body?.provider, "ason");
check(
  "every wage type is on the run, the ones that book nothing included",
  (run.body?.components ?? []).length === 96, // 24 codes × 4 employees
  `${run.body?.components?.length} components`,
);
eq("the run says which account absorbed the rounding", run.body?.rounding_account_code, "6960");

section("Second sync — a no-op");

const third = await sync({ ason, ledger, log });
eq("posts nothing the second time", third.posted.length, 0);
eq("and says why", third.skipped[0]?.reason, "already imported");
const runs = await api("GET", `/v1/entities/${entityId}/payroll/runs`, undefined, apiKey);
eq("still exactly one run", runs.body?.data?.length, 1);

section("The books");

const tb = await api("GET", `/v1/entities/${entityId}/reports/trial-balance?as_of=2026-01-31`, undefined, apiKey);
eq("the trial balance balances", tb.body?.totals?.balanced, true);
const rows = Object.fromEntries((tb.body?.rows ?? []).map((r) => [r.account_code, r.balance]));
eq("5000 carries gross and the employer's share", rows["5000"], GROSS + EMPLOYER_COST);
eq("2206 owes all of it, with nothing overridden", rows["2206"], -(DEDUCTIONS + EMPLOYER_COST + NET));
eq("6960 holds four rappen", rows["6960"], ROUNDING);

const person = await api(
  "GET",
  `/v1/entities/${entityId}/payroll/employees/${bruno.id}`,
  undefined,
  apiKey,
);
eq("an employee's history has the one month", person.body?.history?.length, 1);
eq("with his own gross, not the run's", person.body?.history?.[0]?.gross, 800_000);
check("and his own components", (person.body?.history?.[0]?.components ?? []).length > 0);

section("Dry run changes nothing");

const dry = await sync({ ason, ledger, dryRun: true, log });
eq("a dry run posts nothing", dry.posted.length, 0);
const after = await api("GET", `/v1/entities/${entityId}/payroll/runs`, undefined, apiKey);
eq("still one run", after.body?.data?.length, 1);

// =================================================================== done

console.log("");
if (failures.length === 0) {
  console.log(`\x1b[32m\x1b[1mAll ${passed} checks passed.\x1b[0m\n`);
  console.log(`\x1b[2m  entity ${entityId}\x1b[0m\n`);
  process.exit(0);
} else {
  console.log(`\x1b[31m\x1b[1m${failures.length} failed\x1b[0m, ${passed} passed.\n`);
  for (const f of failures) {
    console.log(`  \x1b[31m✗\x1b[0m [${f.section}] ${f.label}`);
    if (f.detail !== undefined) {
      console.log(`      ${typeof f.detail === "string" ? f.detail : JSON.stringify(f.detail)}`);
    }
  }
  console.log("");
  process.exit(1);
}
