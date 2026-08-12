#!/usr/bin/env node
// End-to-end test for the payroll module, against a live Ledger deployment.
//
// A separate script from `e2e.mjs` for the same reason payroll is a separate
// directory: deleting the module should delete its tests, not leave a hole in
// the middle of the main suite.
//
//   node scripts/payroll-e2e.mjs [base-url]
//
// It runs one real Swiss month for two employees through the Ason-shaped
// import, and asserts on the JOURNAL ENTRY rather than on the run that produced
// it. A run coming back with the right totals proves the arithmetic in the test
// data; only the entry proves that gross went to 5000, the employer's share to
// 5700, everything owed to institutions to 2206 and the net wages to 2000 —
// which is the whole of what this module claims to do.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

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

let apiKey = null;

async function api(method, path, body) {
  const headers = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, body: json };
}

async function expectOk(label, method, path, body) {
  const r = await api(method, path, body);
  if (r.status >= 400) {
    check(label, false, `${r.status} ${JSON.stringify(r.body.error ?? r.body)}`);
    return null;
  }
  passed++;
  process.stdout.write(`  \x1b[32m✓\x1b[0m ${label}\n`);
  return r.body;
}

async function expectError(label, code, method, path, body) {
  const r = await api(method, path, body);
  const got = r.body?.error?.code;
  check(
    `${label} → ${code}`,
    got === code,
    got === code ? undefined : `got ${r.status} ${got ?? JSON.stringify(r.body).slice(0, 200)}`,
  );
  return r.body?.error;
}

/** Journal lines as a map of account code → net signed base amount. */
function ledgerOf(entry) {
  const out = {};
  for (const l of entry.lines) out[l.account_code] = (out[l.account_code] ?? 0) + l.base_amount;
  return out;
}

function assertLedger(label, entry, expected) {
  if (!entry) return check(label, false, "no journal entry returned");
  const actual = ledgerOf(entry);
  const keys = new Set([...Object.keys(actual), ...Object.keys(expected)]);
  const diffs = [];
  for (const k of keys) {
    if ((actual[k] ?? 0) !== (expected[k] ?? 0)) {
      diffs.push(`${k}: expected ${expected[k] ?? 0}, got ${actual[k] ?? 0}`);
    }
  }
  const sum = Object.values(actual).reduce((a, b) => a + b, 0);
  if (sum !== 0) diffs.push(`entry does not balance: sums to ${sum}`);
  check(label, diffs.length === 0, diffs.join("; "));
}

// ================================================================= the month
//
// Two employees, July 2026, with REAL Swissdec wage type numbers — the ones
// Ason's Swiss regulation uses, so the ledger's pack recognises every one of
// them with nothing configured.
//
//   Ada    gross 8 500.00   withheld   894.00   net  7 606.00   employer 700.00
//   Bruno  gross 6 200.00   withheld   646.80   net  5 553.20   employer 510.00
//
// gross 14 700.00 = withheld 1 540.80 + net 13 159.20, which is the identity.
// The employer's 1 210.00 is expensed and owed from one figure and drops out of
// both sides.
//
// 5000 GrossWage is in here on purpose. It is a TOTAL, equal to the salary that
// produced it, and the pack knows not to book it — import it and gross doubles.

const PEOPLE = [
  { id: "ason-emp-0001", name: "Ada Bruggisser", gross: 850_000, ahv: 45_050, alv: 9_350, bvg: 35_000, net: 760_600, employer: 70_000 },
  { id: "ason-emp-0002", name: "Bruno Kälin", gross: 620_000, ahv: 32_860, alv: 6_820, bvg: 25_000, net: 555_320, employer: 51_000 },
];

const COMPONENTS = PEOPLE.flatMap((p) => [
  { code: "1000", description: "MonthlySalary", amount: p.gross, employee: p.id, employee_name: p.name },
  { code: "5000", description: "GrossWage", amount: p.gross, employee: p.id }, // a total; never booked
  { code: "5010", description: "AhvContribution", amount: p.ahv, employee: p.id },
  { code: "5020", description: "AlvContribution", amount: p.alv, employee: p.id },
  { code: "5050", description: "BvgContribution", amount: p.bvg, employee: p.id },
  { code: "9500", description: "EmployerAhvContribution", amount: p.employer, employee: p.id },
  { code: "6500", description: "NetWage", amount: p.net, employee: p.id },
]);

const GROSS = 1_470_000;
const EMPLOYER = 121_000;
const DEDUCTIONS = 154_080;
const NET = 1_315_920;
const TOTAL_COST = GROSS + EMPLOYER;

// ====================================================================== run

console.log(`\x1b[1mLedger payroll end-to-end\x1b[0m  →  ${BASE}\n`);

section("Setup");

const discover = await expectOk("GET /v1/discover", "GET", "/v1/discover");
check(
  "discovery documents the Payroll group",
  Object.keys(discover?.endpoints ?? {}).includes("Payroll"),
  Object.keys(discover?.endpoints ?? {}).join(", "),
);

const org = await expectOk("bootstrap an organization", "POST", "/v1/bootstrap", {
  name: `Payroll E2E ${Date.now()}`,
});
apiKey = org?.api_key;
check("bootstrap returns an API key", typeof apiKey === "string" && apiKey.startsWith("lk_"));

const entity = await expectOk("create a Swiss entity", "POST", "/v1/entities", {
  name: "Bergwerk Studio AG",
  jurisdiction: "CH",
  subdivision: "ZH",
  functional_currency: "CHF",
});
const CH = entity?.id;
eq("functional currency is CHF", entity?.functional_currency, "CHF");

// ------------------------------------------------------------- wage types

section("Wage type mapping");

const empty = await expectOk("wage types start empty", "GET", `/v1/entities/${CH}/payroll/wage-types`);
eq("nothing mapped yet", empty?.data?.length, 0);
check("the five kinds are described by the API", (empty?.kinds ?? []).length === 5, empty?.kinds);
check(
  // It used to say a run would be refused until every code was mapped. The
  // shipped Swissdec convention made that false, and the next check proves it.
  "the empty hint says nothing needs mapping",
  /without any setup/.test(empty?.hint ?? ""),
  empty?.hint,
);

// Swissdec's own numbers are understood with nothing configured, so this run
// posts against an EMPTY mapping table. That is the point of the pack.
const unconfigured = await expectOk(
  "a Swiss month posts with nothing mapped at all",
  "POST",
  `/v1/entities/${CH}/payroll/runs?dry_run=true`,
  { period: "2026-07", components: COMPONENTS },
);
// A dry run answers in an envelope; the run it WOULD have posted is inside.
eq("and it books the full gross", unconfigured?.result?.gross, GROSS);
eq("...with nothing in the mapping table", unconfigured?.result?.components?.length, COMPONENTS.length);

// A code OUTSIDE the convention is refused by name, because a wage type a
// company invented is a decision rather than a default.
const unmapped = await expectError(
  "a code the convention does not cover",
  "invalid_field",
  "POST",
  `/v1/entities/${CH}/payroll/runs`,
  { period: "2026-07", components: [...COMPONENTS, { code: "7777", amount: 100 }] },
);
eq("the error names it", (unmapped?.details?.unmapped ?? []).join(","), "7777");
check(
  "and says why nothing else needed mapping",
  /Swissdec/.test(unmapped?.hint ?? ""),
  unmapped?.hint,
);

// NOTHING has to be mapped for the run above to post. What the mapping table is
// for now is OVERRIDING an account: the pack sends every employer contribution
// to role:payroll_expense, which is 5000 Lohnaufwand, and a company that keeps
// 5700 Sozialversicherungsaufwand says so once, here.
const OVERRIDES = [
  { code: "9500", name: "AHV-Beitrag Arbeitgeber", kind: "employer_cost", account: "5700" },
  { code: "6500", name: "Nettolohn", kind: "net_pay", account: "2000" },
];

for (const wageType of OVERRIDES) {
  await expectOk(
    `override ${wageType.code} → ${wageType.account}`,
    "POST",
    `/v1/entities/${CH}/payroll/wage-types`,
    wageType,
  );
}

const mapped = await expectOk("list the mapping", "GET", `/v1/entities/${CH}/payroll/wage-types`);
const byCode = Object.fromEntries((mapped?.data ?? []).map((w) => [w.code, w]));
eq("only the overrides are stored", mapped?.data?.length, OVERRIDES.length);
eq("an employer cost posts BOTH sides", byCode["9500"]?.posts, "both");
eq("...expensed to the account named", byCode["9500"]?.account_code, "5700");
eq("...and owed to the payroll liability", byCode["9500"]?.contra_account_code, "2206");
eq("net pay took the account we named", byCode["6500"]?.account_code, "2000");

// The mapping is an upsert: syncing a wage type master must not have to know
// what it sent last month.
await expectOk("re-posting a code updates it", "POST", `/v1/entities/${CH}/payroll/wage-types`, {
  code: "9500",
  name: "AHV-Beitrag Arbeitgeber (AG)",
  kind: "employer_cost",
  account: "5700",
});
const afterUpsert = await expectOk("re-read the mapping", "GET", `/v1/entities/${CH}/payroll/wage-types`);
eq("no duplicate row was created", afterUpsert?.data?.length, OVERRIDES.length);
eq(
  "the name was updated in place",
  afterUpsert?.data?.find((w) => w.code === "9500")?.name,
  "AHV-Beitrag Arbeitgeber (AG)",
);

await expectError(
  "giving an ignored wage type an account",
  "invalid_field",
  "POST",
  `/v1/entities/${CH}/payroll/wage-types`,
  { code: "5000", name: "GrossWage", kind: "ignore", account: "5700" },
);
await expectError(
  "a contra account on a kind that books one side",
  "invalid_field",
  "POST",
  `/v1/entities/${CH}/payroll/wage-types`,
  { code: "1000", name: "Monatslohn", kind: "earning", contra_account: "2206" },
);

await expectError("mapping an unknown kind", "invalid_field", "POST", `/v1/entities/${CH}/payroll/wage-types`, {
  code: "7777",
  name: "Something",
  kind: "bonus",
});

// ------------------------------------------------------------------- a run

section("Recording the run");

// A dry run computes and posts nothing — the check before the one that matters.
const dry = await expectOk(
  "dry run",
  "POST",
  `/v1/entities/${CH}/payroll/runs?dry_run=true`,
  { period: "2026-07", pay_date: "2026-07-25", components: COMPONENTS },
);
eq("a dry run says so", dry?.dry_run, true);
const beforeAnything = await expectOk("runs are still empty", "GET", `/v1/entities/${CH}/payroll/runs`);
eq("the dry run posted nothing", beforeAnything?.data?.length, 0);

// Totals sent from the engine's own summary. This is the check the whole
// module exists to make: nothing here computed a wage, so the only proof the
// books match the payslips is that our figures and theirs agree to the rappen.
const run = await expectOk("post July 2026", "POST", `/v1/entities/${CH}/payroll/runs`, {
  period: "2026-07",
  pay_date: "2026-07-25",
  external_id: "ason-payrun-2026-07",
  provider: "ason",
  provider_reference: "pp-2026-07",
  components: COMPONENTS,
  totals: { gross: GROSS, net: NET, total_cost: TOTAL_COST },
});

eq("gross", run?.gross, GROSS);
eq("employer cost", run?.employer_cost, EMPLOYER);
eq("employee deductions", run?.deductions, DEDUCTIONS);

eq("net pay", run?.net, NET);
eq("total cost is gross plus the employer's share", run?.total_cost, TOTAL_COST);
eq("headcount", run?.headcount, 2);
eq("the provider is recorded", run?.provider, "ason");
eq("the engine's own run id is kept", run?.provider_reference, "pp-2026-07");
eq("the pay date is when it posts", run?.pay_date, "2026-07-25");
check("the run has an id of its own kind", /^prun_/.test(run?.id ?? ""), run?.id);

// Every wage type is kept on the run, including the ones that book nothing.
const ada = (run?.components ?? []).filter((c) => c.employee === "ason-emp-0001");
eq("Ada's gross is on the run", ada.find((c) => c.code === "1000")?.amount, 850_000);
eq("her AHV deduction kept its rappen", ada.find((c) => c.code === "5010")?.amount, 45_050);
eq("GrossWage is recorded but not booked", ada.find((c) => c.code === "5000")?.kind, "ignore");
eq("her name came along", ada[0]?.employee_name, "Ada Bruggisser");

// THE ENTRY. Positive is a debit, negative a credit.
assertLedger("the journal entry books the month", run?.journal_entry, {
  5000: GROSS, //             Lohnaufwand
  5700: EMPLOYER, //          Sozialversicherungsaufwand
  2206: -(DEDUCTIONS + EMPLOYER), // owed to AHV, ALV, BVG — employee and employer share
  2000: -NET, //              net wages payable
});
eq("posted, not drafted", run?.journal_entry?.status, "posted");
eq("the entry names payroll as its source", run?.journal_entry?.source?.type, "payroll_run");
eq("the source points back at the run", run?.journal_entry?.source?.id, run?.id);
eq("dated on the pay date", run?.journal_entry?.date, "2026-07-25");
check(
  // 1000, 5010, 5020, 5050, 9500, 9500-contra, 6500 — 5000 books nothing.
  "lines are one per wage type per side, not one per employee",
  (run?.journal_entry?.lines ?? []).length === 7,
  `${run?.journal_entry?.lines?.length} lines for 2 employees × 7 wage types`,
);
eq("nothing needed rounding", run?.rounding, 0);

// ------------------------------------------------------------- what it refuses

section("What it refuses");

await expectError(
  "the same external id twice",
  "conflict",
  "POST",
  `/v1/entities/${CH}/payroll/runs`,
  {
    period: "2026-07",
    external_id: "ason-payrun-2026-07",
    components: COMPONENTS,
  },
);

const wrongTotals = await expectError(
  "totals that disagree with the components",
  "invalid_field",
  "POST",
  `/v1/entities/${CH}/payroll/runs`,
  {
    period: "2026-08",
    components: COMPONENTS,
    totals: { gross: GROSS + 100 },
  },
);
eq("the error is on the total that was wrong", wrongTotals?.field, "totals.gross");
eq("it says by how much", wrongTotals?.details?.difference, 100);

// Drop one employee's net pay: the month no longer adds up, and the message has
// to be about payroll rather than about debits and credits.
// Drop one employee's net pay: the month no longer adds up.
const broken = COMPONENTS.filter((c) => !(c.code === "6500" && c.employee === "ason-emp-0002"));
const unbalanced = await expectError(
  "a month that does not add up",
  "unbalanced_entry",
  "POST",
  `/v1/entities/${CH}/payroll/runs`,
  { period: "2026-08", components: broken },
);
eq("the difference is the missing net pay", unbalanced?.details?.difference, -555_320);
check(
  "the hint explains it in terms of rounding it cannot be",
  /more than the .* of rounding/.test(unbalanced?.hint ?? ""),
  unbalanced?.hint,
);
check(
  "the hint is written in payroll's vocabulary",
  /wage type is mapped to the wrong kind/.test(unbalanced?.hint ?? ""),
  unbalanced?.hint,
);

await expectError("no components at all", "invalid_field", "POST", `/v1/entities/${CH}/payroll/runs`, {
  period: "2026-08",
});
await expectError("a decimal amount", "invalid_field", "POST", `/v1/entities/${CH}/payroll/runs`, {
  period: "2026-08",
  components: [{ code: "1000", amount: 8500.5 }],
});
await expectError("a period that is a date", "invalid_field", "POST", `/v1/entities/${CH}/payroll/runs`, {
  period: "2026-08-01",
  components: [{ code: "1000", amount: 1000 }],
});
await expectError("an unknown field", "invalid_field", "POST", `/v1/entities/${CH}/payroll/runs`, {
  period: "2026-08",
  paid_from: "1020",
  components: [{ code: "1000", amount: 1000 }],
});

// ------------------------------------------------------------ Rappenrundung

section("Rappenrundung");

// These are the REAL figures from an Ason sandbox January, not invented ones:
// 8 000.00 gross, 800.22 withheld, and a payout of 7 199.80 — because Swiss
// payroll rounds what actually leaves the bank to five rappen. Gross minus
// deductions is 7 199.78, so the month misses by two rappen and every correct
// Swiss payroll does.
const ROUND_GROSS = 800_000;
const ROUND_DEDUCTIONS = 80_022;
const ROUND_NET = 719_980;

const rounded = await expectOk("post a month that rounds", "POST", `/v1/entities/${CH}/payroll/runs`, {
  period: "2026-01",
  pay_date: "2026-01-25",
  components: [
    { code: "1000", amount: ROUND_GROSS, employee: "ason-emp-0001", employee_name: "Ada Bruggisser" },
    { code: "5010", amount: ROUND_DEDUCTIONS, employee: "ason-emp-0001" },
    { code: "6500", amount: ROUND_NET, employee: "ason-emp-0001" },
  ],
});
eq("the two rappen are named, not absorbed", rounded?.rounding, 2);
eq("and booked to the rounding account", rounded?.rounding_account_code, "6960");
assertLedger("the entry carries a rounding line of its own", rounded?.journal_entry, {
  5000: ROUND_GROSS,
  2206: -ROUND_DEDUCTIONS,
  2000: -ROUND_NET,
  6960: 2,
});
check(
  "the rounding line says what it is",
  (rounded?.journal_entry?.lines ?? []).some((l) => /Rappenrundung/.test(l.description ?? "")),
  (rounded?.journal_entry?.lines ?? []).map((l) => l.description),
);

// One franc is not rounding. The bound is what stops this being a plug that
// can quietly absorb a wage type somebody forgot to map.
const tooMuch = await expectError(
  "a franc of \"rounding\" for one employee",
  "unbalanced_entry",
  "POST",
  `/v1/entities/${CH}/payroll/runs`,
  {
    period: "2026-02",
    components: [
      { code: "1000", amount: ROUND_GROSS, employee: "e1" },
      { code: "5010", amount: ROUND_DEDUCTIONS, employee: "e1" },
      { code: "6500", amount: ROUND_NET + 100, employee: "e1" },
    ],
  },
);
eq("the tolerance is five rappen for one employee", tooMuch?.details?.tolerance, 5);
eq("and it was exceeded by more than that", tooMuch?.details?.difference, 102);

// Reversed so the July assertions below read a clean set of books.
await expectOk("void the rounding run", "POST", `/v1/entities/${CH}/payroll/runs/${rounded?.id}/void`, {
  reason: "Only here to prove the rounding line",
});

// ---------------------------------------------------------------- the books

section("The books");

const tb = await expectOk(
  "trial balance",
  "GET",
  `/v1/entities/${CH}/reports/trial-balance?as_of=2026-07-31`,
);
eq("the trial balance balances", tb?.totals?.balanced, true);
const rows = Object.fromEntries((tb?.rows ?? []).map((r) => [r.account_code, r.balance]));
eq("5000 Lohnaufwand carries the gross", rows["5000"], GROSS);
eq("5700 carries the employer's share", rows["5700"], EMPLOYER);
eq("2206 owes the institutions", rows["2206"], -(DEDUCTIONS + EMPLOYER));
eq("2000 owes the employees their net", rows["2000"], -NET);

const pnl = await expectOk(
  "income statement",
  "GET",
  `/v1/entities/${CH}/reports/income-statement?period=2026-07`,
);
const opex = (pnl?.sections ?? []).find((s) => s.key === "operating_expenses");
eq("the P&L carries the full cost of employment", opex?.total, TOTAL_COST);

const detail = await expectOk("read the run back", "GET", `/v1/entities/${CH}/payroll/runs/${run?.id}`);
eq("it still ties", detail?.total_cost, TOTAL_COST);
eq("the entry comes with it", detail?.journal_entry?.id, run?.journal_entry?.id);
eq("every component was kept", detail?.components?.length, 14); // Ada 8 less the zero, Bruno 7

const list = await expectOk("list runs", "GET", `/v1/entities/${CH}/payroll/runs`);
eq("both runs are listed, the voided one included", list?.data?.length, 2);
const filtered = await expectOk(
  "filter by period",
  "GET",
  `/v1/entities/${CH}/payroll/runs?period=2025-03`,
);
eq("a period with no payroll is empty", filtered?.data?.length, 0);
const januarys = await expectOk(
  "filter to the rounding month",
  "GET",
  `/v1/entities/${CH}/payroll/runs?period=2026-01`,
);
eq("which has the one voided run in it", januarys?.data?.length, 1);

const audit = await expectOk("audit log", "GET", `/v1/entities/${CH}/audit-log?limit=100`);
check(
  "the run was recorded in the audit log",
  (audit?.data ?? []).some((a) => a.action === "payroll.run.create"),
);
check(
  "so was every mapping",
  (audit?.data ?? []).filter((a) => a.action === "payroll.wage_type.create").length === OVERRIDES.length,
);

// ------------------------------------------------------------------- void

section("Voiding");

const voided = await expectOk(
  "void the run",
  "POST",
  `/v1/entities/${CH}/payroll/runs/${run?.id}/void`,
  { reason: "Wrong BVG rate — rerun from Ason" },
);
eq("the run is void", voided?.status, "void");
assertLedger("the reversal is the mirror image", voided?.reversal_journal_entry, {
  5000: -GROSS,
  5700: -EMPLOYER,
  2206: DEDUCTIONS + EMPLOYER,
  2000: NET,
});

await expectError(
  "voiding twice",
  "already_void",
  "POST",
  `/v1/entities/${CH}/payroll/runs/${run?.id}/void`,
  {},
);

const tbAfter = await expectOk(
  "trial balance after the void",
  "GET",
  `/v1/entities/${CH}/reports/trial-balance?as_of=2026-07-31`,
);
const after = Object.fromEntries((tbAfter?.rows ?? []).map((r) => [r.account_code, r.balance]));
eq("payroll expense is back to nothing", after["5000"] ?? 0, 0);
eq("nothing is owed to the institutions", after["2206"] ?? 0, 0);
eq("nothing is owed to the employees", after["2000"] ?? 0, 0);
eq("and it still balances", tbAfter?.totals?.balanced, true);

// The external id is spent even after a void — a reversed run is history, not
// an undo, and re-importing the same payroll under the same id would be a
// second month of salary in the books.
await expectError(
  "re-importing a voided run under the same id",
  "conflict",
  "POST",
  `/v1/entities/${CH}/payroll/runs`,
  { period: "2026-07", external_id: "ason-payrun-2026-07", components: COMPONENTS },
);

// -------------------------------------------------------------- housekeeping

section("Removing a mapping");

await expectOk("remove an override", "DELETE", `/v1/entities/${CH}/payroll/wage-types/6500`);
await expectError(
  "removing it twice",
  "not_found",
  "DELETE",
  `/v1/entities/${CH}/payroll/wage-types/6500`,
);
const stillThere = await expectOk("the posted run is untouched", "GET", `/v1/entities/${CH}/payroll/runs/${run?.id}`);
eq(
  "it still names the account it used",
  stillThere?.components?.find((c) => c.code === "6500")?.account_code,
  "2000",
);

// =================================================================== done

console.log("");
if (failures.length === 0) {
  console.log(`\x1b[32m\x1b[1mAll ${passed} checks passed.\x1b[0m\n`);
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
