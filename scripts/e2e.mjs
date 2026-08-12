#!/usr/bin/env node
// End-to-end test against a live Ledger deployment.
//
// Runs two complete bookkeeping cycles — one US, one Swiss — over real HTTP,
// asserting on the journal entries produced rather than on the documents that
// produced them. Checking that an invoice came back with the right total proves
// very little; checking that it debited receivables and credited revenue and
// output tax by the exact amounts, and that the trial balance still nets to
// zero afterwards, is what proves the books are right.
//
//   node scripts/e2e.mjs [base-url]
//
// Defaults to the CONVEX_SITE_URL in .env.local.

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

async function api(method, path, body, opts = {}) {
  const headers = { "Content-Type": "application/json" };
  if (apiKey && !opts.anonymous) headers.Authorization = `Bearer ${apiKey}`;
  if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;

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
  return { status: res.status, body: json, headers: res.headers };
}

async function expectOk(label, method, path, body, opts) {
  const r = await api(method, path, body, opts);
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

// ================================================================== run

console.log(`\x1b[1mLedger end-to-end\x1b[0m  →  ${BASE}\n`);

// ------------------------------------------------------- discovery & auth

section("Discovery and authentication");

const health = await expectOk("GET /v1/health", "GET", "/v1/health");
// Asserts what the string is FOR rather than its first two characters: the
// engine must refuse to claim a region it cannot see, and must still say where
// the hosted deployment is. An earlier version of this checked for "EU" and
// went on passing when a self-hosted laptop was being told its books were in
// Ireland — the exact wrong it was meant to catch.
const residency = health?.data_residency ?? "";
check("declines to claim a region the engine cannot see", /cannot report/.test(residency), residency);
check("still says where the hosted deployment runs", /\bEU\b/.test(residency), residency);

const discover = await expectOk("GET /v1/discover is public", "GET", "/v1/discover");
check("discovery documents amount conventions", /minor units/.test(discover?.conventions?.amounts ?? ""));
check("discovery lists endpoint groups", Object.keys(discover?.endpoints ?? {}).length >= 10);

await expectError("unauthenticated entity list", "unauthorized", "GET", "/v1/entities");

const org = await expectOk("POST /v1/bootstrap", "POST", "/v1/bootstrap", {
  name: `E2E ${Date.now()}`,
});
apiKey = org?.api_key;
check("bootstrap returns an API key", typeof apiKey === "string" && apiKey.startsWith("lk_live_"));

{
  const saved = apiKey;
  apiKey = "lk_live_totallyinvalidkeyvalue000000000000000000";
  await expectError("bad API key", "invalid_api_key", "GET", "/v1/entities");
  apiKey = saved;
}

const jur = await expectOk("GET /v1/jurisdictions/CH", "GET", "/v1/jurisdictions/CH");
eq("CH is a VAT system", jur?.tax_system, "vat");
check("CH chart uses 3000s for revenue", jur?.chart_of_accounts?.some((a) => a.code === "3200" && a.type === "income"));
const usJur = await expectOk("GET /v1/jurisdictions/US", "GET", "/v1/jurisdictions/US");
check("US chart uses 4000s for revenue", usJur?.chart_of_accounts?.some((a) => a.code === "4000" && a.type === "income"));
await expectError("unknown jurisdiction", "unsupported_jurisdiction", "GET", "/v1/jurisdictions/ZZ");

// =================================================================== US

section("US entity — setup");

const us = await expectOk("create US entity (California)", "POST", "/v1/entities", {
  name: "Halcyon Robotics Inc.",
  jurisdiction: "US",
  subdivision: "CA",
  tax_id: "94-3217831",
  tax_filing_frequency: "quarterly",
  mandate_start_date: "2025-01-01",
  external_id: `us-${Date.now()}`,
});
const US = us?.id;
eq("functional currency defaults to USD", us?.functional_currency, "USD");
eq("mandate start date is kept", us?.mandate_start_date, "2025-01-01");
check("seeded a chart of accounts", (us?.seeded?.accounts ?? 0) > 30);

await expectError("invalid EIN rejected", "invalid_field", "POST", "/v1/entities", {
  name: "Bad EIN", jurisdiction: "US", tax_id: "not-an-ein",
});
await expectError("invalid state rejected", "invalid_field", "POST", "/v1/entities", {
  name: "Bad state", jurisdiction: "US", subdivision: "XX",
});
await expectError("invalid mandate start date rejected", "invalid_field", "POST", "/v1/entities", {
  name: "Bad handover", jurisdiction: "US", mandate_start_date: "01.01.2025",
});

// The handover date is the one fact on an entity that is renegotiated rather
// than fixed, so it patches — and clears.
const moved = await expectOk("move the mandate start date", "PATCH", `/v1/entities/${US}`, {
  mandate_start_date: "2025-04-01",
});
eq("the new date is on the entity", moved?.mandate_start_date, "2025-04-01");
const cleared = await expectOk("clear the mandate start date", "PATCH", `/v1/entities/${US}`, {
  mandate_start_date: null,
});
eq("clearing leaves no date", cleared?.mandate_start_date, undefined);
await expectOk("put the mandate start date back", "PATCH", `/v1/entities/${US}`, {
  mandate_start_date: "2025-01-01",
});

const usAccounts = await expectOk("list US chart of accounts", "GET", `/v1/entities/${US}/accounts?limit=200`);
const usByCode = Object.fromEntries((usAccounts?.data ?? []).map((a) => [a.code, a]));
eq("1200 is Accounts Receivable", usByCode["1200"]?.role, "accounts_receivable");
eq("2200 is Sales Tax Payable", usByCode["2200"]?.role, "tax_output");
check("US chart has no recoverable input-tax account", !(usAccounts?.data ?? []).some((a) => a.role === "tax_input"));

const usTaxCodes = await expectOk("list US tax codes", "GET", `/v1/entities/${US}/tax-codes`);
const caSales = (usTaxCodes?.data ?? []).find((t) => t.code === "CA-SALES");
eq("California state rate is 7.25%", caSales?.rate_ppm, 72_500);
const purchaseTax = (usTaxCodes?.data ?? []).find((t) => t.code === "PURCHASE-TAX");
eq("US purchase tax is not reclaimable", purchaseTax?.reclaimable, false);

// A real business would use its combined destination rate, not the state one.
// San Francisco is 8.625% — 862.5 basis points, which is why rates are ppm.
const combined = await expectOk("add a combined local rate", "POST", `/v1/entities/${US}/tax-codes`, {
  code: "CA-SF-SALES",
  name: "San Francisco combined sales tax",
  rate_ppm: 86_250,
  kind: "sales_tax",
  applies_to: "sales",
});
eq("combined rate is held exactly, not rounded", combined?.rate_ppm, 86_250);
eq("combined rate reads back as 8.625%", combined?.rate_percent, 8.625);
check(
  "a three-decimal rate reports no whole basis-point equivalent",
  combined?.rate_bp === undefined,
  combined?.rate_bp,
);

// Basis points still work for the rates they can express.
const bpCode = await expectOk("add a rate in basis points", "POST", `/v1/entities/${US}/tax-codes`, {
  code: "CA-BP-TEST", name: "Two-decimal rate via rate_bp",
  rate_bp: 810, kind: "sales_tax", applies_to: "sales",
});
eq("810 bp is stored as 81000 ppm", bpCode?.rate_ppm, 81_000);
const bothUnits = await expectError(
  "rate_bp and rate_ppm together", "invalid_field", "POST", `/v1/entities/${US}/tax-codes`,
  { code: "CA-BOTH", name: "Both", rate_bp: 810, rate_ppm: 81_000, kind: "sales_tax", applies_to: "sales" },
);
eq("refusing both names a field", bothUnits?.field, "rate_ppm");

section("US entity — sales cycle");

await expectOk("create customer", "POST", `/v1/entities/${US}/parties`, {
  name: "Northwind Traders LLC",
  kind: "customer",
  email: "ap@northwind.example",
  payment_terms_days: 30,
  external_id: "cust-northwind",
});

// Dry run first — the same call, but nothing may survive it.
const dry = await expectOk(
  "dry-run an invoice",
  "POST",
  `/v1/entities/${US}/invoices?dry_run=true`,
  {
    customer: "Northwind Traders LLC",
    issue_date: "2025-01-15",
    lines: [{ account: "4000", amount: 1_000_000, tax_code: "CA-SF-SALES", description: "Model X arm" }],
  },
);
eq("dry run reports applied:false", dry?.applied, false);
eq("dry run computed the tax", dry?.result?.tax_total, 86_250);
const afterDry = await api("GET", `/v1/entities/${US}/invoices`);
eq("dry run wrote nothing", afterDry.body?.data?.length, 0);

const inv1 = await expectOk("raise invoice INV-0001", "POST", `/v1/entities/${US}/invoices`, {
  customer: "Northwind Traders LLC",
  issue_date: "2025-01-15",
  due_date: "2025-02-14",
  memo: "January delivery",
  lines: [
    { account: "4000", amount: 1_000_000, tax_code: "CA-SF-SALES", description: "Model X arm" },
    { account: "4100", amount: 200_000, tax_code: "NON-TAXABLE", description: "Installation labour (exempt)" },
  ],
});
eq("invoice numbered automatically", inv1?.number, "INV-0001");
eq("subtotal", inv1?.subtotal, 1_200_000);
eq("tax charged only on the taxable line", inv1?.tax_total, 86_250);
eq("total", inv1?.total, 1_286_250);
assertLedger("invoice posts AR / revenue / sales tax payable", inv1?.journal_entry, {
  1200: 1_286_250,   // DR receivable, gross
  4000: -1_000_000,  // CR product revenue, net
  4100: -200_000,    // CR service revenue, exempt
  2200: -86_250,     // CR sales tax collected
});

// Ids that come back out must go back in. An internal document id that escapes
// the API looks usable and resolves nowhere, which is the worst of both.
const invCustomerId = inv1?.customer?.id;
check("invoice returns a public customer id", /^pty_/.test(invCustomerId ?? ""), invCustomerId);
const roundTrip = await expectOk(
  "that id resolves back to the customer",
  "GET",
  `/v1/entities/${US}/parties/${invCustomerId}`,
);
eq("and it is the right one", roundTrip?.name, "Northwind Traders LLC");
check(
  "journal lines expose no internal ids",
  (inv1?.journal_entry?.lines ?? []).every((l) => !("account_id" in l) && /^\d/.test(l.account_code)),
);

section("US entity — draft invoices");

const draft = await expectOk("create a draft invoice", "POST", `/v1/entities/${US}/invoices`, {
  customer: "Northwind Traders LLC",
  status: "draft",
  issue_date: "2025-01-25",
  lines: [{ account: "4000", amount: 250_000, tax_code: "CA-SF-SALES", description: "Prototype build" }],
});
eq("status is draft", draft?.status, "draft");
eq("a draft has no journal entry", draft?.journal_entry, null);
eq("tax is still computed on a draft", draft?.tax_total, 21_563);
eq("a draft owes nothing yet", draft?.amount_due, 0);

const tbDraft = await expectOk("trial balance while it is a draft", "GET", `/v1/entities/${US}/reports/trial-balance?as_of=2025-01-31`);
const arRow = (tbDraft?.rows ?? []).find((r) => r.account_code === "1200");
eq("a draft is not in receivables", arRow?.balance, 1_286_250); // invoice 1 only

const agingDraft = await expectOk("AR aging while it is a draft", "GET", `/v1/entities/${US}/reports/ar-aging?as_of=2025-01-31`);
check(
  "a draft does not appear on the aging report",
  !JSON.stringify(agingDraft?.parties ?? []).includes(draft?.id),
);

await expectError(
  "paying a draft",
  "document_not_open",
  "POST",
  `/v1/entities/${US}/payments`,
  {
    direction: "received", date: "2025-01-26", amount: 271_563, account: "1010",
    allocations: [{ invoice: draft?.id, amount: 271_563 }],
  },
);

const postedDraft = await expectOk("post the draft", "POST", `/v1/entities/${US}/invoices/${draft?.id}/post`, {});
eq("it is now open", postedDraft?.status, "open");
eq("and owes its full total", postedDraft?.amount_due, 271_563);
assertLedger("posting a draft hits the ledger with the same figures", postedDraft?.journal_entry, {
  1200: 271_563,
  4000: -250_000,
  2200: -21_563,
});
eq("the entry is dated from the invoice, not from today", postedDraft?.journal_entry?.date, "2025-01-25");

await expectError("posting it twice", "already_posted", "POST", `/v1/entities/${US}/invoices/${draft?.id}/post`, {});

const tbBeforeVoid = await api("GET", `/v1/entities/${US}/reports/trial-balance?as_of=2025-12-31`);
const arBeforeVoid = (tbBeforeVoid.body?.rows ?? []).find((r) => r.account_code === "1200")?.balance;

const voided = await expectOk("void it", "POST", `/v1/entities/${US}/invoices/${draft?.id}/void`, {
  reason: "Customer cancelled before delivery",
});
eq("invoice is void", voided?.status, "void");
assertLedger("voiding posts the mirror image", voided?.reversal_journal_entry, {
  1200: -271_563,
  4000: 250_000,
  2200: 21_563,
});

// A void must NET to zero, not to the negative of the original. Marking the
// original's lines void *and* posting a reversal would remove it twice.
const tbAfterVoid = await expectOk("trial balance after the void", "GET", `/v1/entities/${US}/reports/trial-balance?as_of=2025-12-31`);
const arAfterVoid = (tbAfterVoid?.rows ?? []).find((r) => r.account_code === "1200")?.balance;
eq("the void nets to zero rather than double-reversing", arAfterVoid, arBeforeVoid - 271_563);
eq("and the books still balance", tbAfterVoid?.totals?.balanced, true);

section("US entity — purchases (non-recoverable sales tax)");

const bill1 = await expectOk("record a vendor bill with sales tax", "POST", `/v1/entities/${US}/bills`, {
  vendor: "Bay Area Components",
  create_party_if_missing: true,
  issue_date: "2025-01-20",
  lines: [
    { account: "5000", net_amount: 400_000, tax_amount: 34_500, tax_code: "PURCHASE-TAX", description: "Servos" },
  ],
});
eq("bill total includes the tax", bill1?.total, 434_500);
assertLedger("US purchase tax is capitalized into the cost, not recovered", bill1?.journal_entry, {
  5000: 434_500,   // DR cost of goods sold — tax included, because it is a cost
  2000: -434_500,  // CR accounts payable
});

section("US entity — money");

const pay1 = await expectOk("receive payment against the invoice", "POST", `/v1/entities/${US}/payments`, {
  direction: "received",
  date: "2025-02-10",
  amount: 1_286_250,
  account: "1010",
  allocations: [{ invoice: "INV-0001", amount: 1_286_250 }],
  method: "ach",
});
eq("invoice marked paid", pay1?.settled?.[0]?.status, "paid");
eq("nothing left outstanding", pay1?.settled?.[0]?.amount_due, 0);
assertLedger("payment debits bank, credits receivable", pay1?.journal_entry, {
  1010: 1_286_250,
  1200: -1_286_250,
});

await expectError(
  "over-allocating a payment",
  "overallocated",
  "POST",
  `/v1/entities/${US}/payments`,
  {
    direction: "received", date: "2025-02-11", amount: 500_000, account: "1010",
    allocations: [{ invoice: "INV-0001", amount: 500_000 }],
  },
);

await expectOk("record a card expense", "POST", `/v1/entities/${US}/expenses`, {
  date: "2025-02-03",
  vendor: "Cloudscale Inc",
  create_party_if_missing: true,
  paid_from: "2100",
  lines: [{ account: "6300", amount: 45_000, description: "Compute for February" }],
});

section("US entity — bank feed");

const bank = await expectOk("register a bank account", "POST", `/v1/entities/${US}/bank-accounts`, {
  name: "Operating checking",
  account: "1010",
  institution: "Mercury",
});

const inv2 = await expectOk("raise a second invoice", "POST", `/v1/entities/${US}/invoices`, {
  customer: "Northwind Traders LLC",
  issue_date: "2025-02-01",
  due_date: "2025-03-03",
  lines: [{ account: "4000", amount: 500_000, tax_code: "CA-SF-SALES" }],
});

const imported = await expectOk("import statement lines", "POST", `/v1/entities/${US}/bank-transactions`, {
  bank_account: bank?.id,
  transactions: [
    { date: "2025-03-01", amount: 543_125, description: `ACH CREDIT NORTHWIND TRADERS ${inv2?.number}`, external_id: "btx-1" },
    { date: "2025-03-04", amount: -12_500, description: "MONTHLY SERVICE CHARGE", external_id: "btx-2" },
  ],
});
eq("two lines imported", imported?.imported, 2);

const reimport = await expectOk("re-import the same statement", "POST", `/v1/entities/${US}/bank-transactions`, {
  bank_account: bank?.id,
  transactions: [
    { date: "2025-03-01", amount: 543_125, description: `ACH CREDIT NORTHWIND TRADERS ${inv2?.number}`, external_id: "btx-1" },
  ],
});
eq("re-import deduplicates rather than double-counting", reimport?.skipped, 1);

const unmatched = await expectOk("list unmatched lines", "GET", `/v1/entities/${US}/bank-transactions?status=unmatched`);
const credit = (unmatched?.data ?? []).find((t) => t.amount > 0);
const debit = (unmatched?.data ?? []).find((t) => t.amount < 0);

const suggest = await expectOk(
  "ask what the credit settles",
  "GET",
  `/v1/entities/${US}/bank-transactions/${credit?.id}/suggest`,
);
eq("top suggestion is the second invoice", suggest?.suggestions?.[0]?.number, inv2?.number);
check(
  "suggestion explains itself",
  (suggest?.suggestions?.[0]?.reasons ?? []).some((r) => /invoice number/.test(r)),
  suggest?.suggestions?.[0]?.reasons,
);

const matched = await expectOk(
  "match it",
  "POST",
  `/v1/entities/${US}/bank-transactions/${credit?.id}/match`,
  { invoice: inv2?.id },
);
eq("second invoice now paid", matched?.settled?.status, "paid");

// A match is the write most likely to be aimed at the wrong document, so it
// has to be undoable. Re-matching is refused, and the refusal names the way out.
const reMatch = await expectError(
  "re-matching a matched line", "conflict", "POST",
  `/v1/entities/${US}/bank-transactions/${credit?.id}/match`, { invoice: inv1?.id },
);
check("the refusal points at unmatch", /unmatch/.test(reMatch?.hint ?? ""), reMatch?.hint);

const undone = await expectOk(
  "unmatch it", "POST", `/v1/entities/${US}/bank-transactions/${credit?.id}/unmatch`,
  { reason: "pointed at the wrong invoice" },
);
eq("the line is unmatched again", undone?.status, "unmatched");
eq("the invoice reopened", undone?.reopened?.status, "open");
eq("the invoice is owed again", undone?.reopened?.amount_due, inv2?.total);
check("the entry was reversed, not deleted", Boolean(undone?.reversal_journal_entry));
const afterUndo = await expectOk("read the invoice back", "GET", `/v1/entities/${US}/invoices/${inv2?.id}`);
eq("invoice shows nothing paid", afterUndo?.amount_paid, 0);
await expectError(
  "unmatching twice", "conflict", "POST",
  `/v1/entities/${US}/bank-transactions/${credit?.id}/unmatch`, {},
);

// And it can be matched again, which is the whole point.
const rematched = await expectOk(
  "match it to the right invoice", "POST",
  `/v1/entities/${US}/bank-transactions/${credit?.id}/match`, { invoice: inv2?.id },
);
eq("second invoice paid again", rematched?.settled?.status, "paid");

const categorized = await expectOk(
  "categorize the bank charge",
  "POST",
  `/v1/entities/${US}/bank-transactions/${debit?.id}/categorize`,
  { account: "role:bank_fees" },
);
assertLedger("bank charge books to fees", categorized?.journal_entry, {
  6050: 12_500,
  1010: -12_500,
});

// Equipment bought on a vendor bill and paid by wire. The cash entry debits
// payables, not the asset, so the cash flow statement below has to read through
// the settlement to the bill to know this was capital expenditure.
const capexBill = await expectOk("bill for equipment", "POST", `/v1/entities/${US}/bills`, {
  vendor: "Bay Area Components",
  issue_date: "2025-03-02",
  lines: [{ account: "1500", amount: 300_000, description: "Workstation" }],
});

await expectOk("import the wire that paid for it", "POST", `/v1/entities/${US}/bank-transactions`, {
  bank_account: bank?.id,
  transactions: [
    { date: "2025-03-05", amount: -300_000, description: "WIRE BAY AREA COMPONENTS", external_id: "btx-3" },
  ],
});
const capexLines = await expectOk("find the wire", "GET", `/v1/entities/${US}/bank-transactions?status=unmatched`);
const capexLine = (capexLines?.data ?? []).find((t) => t.external_id === "btx-3");
await expectOk(
  "match the wire to the equipment bill",
  "POST",
  `/v1/entities/${US}/bank-transactions/${capexLine?.id}/match`,
  { bill: capexBill?.id },
);

// A movement booked outside the feed still shows up on the statement. Payroll
// run as a manual journal is the ordinary case, and there was no way to clear
// the line it produced: `match` wanted a document and `categorize` would have
// posted the wages a second time. The line stayed unclassified for ever, and
// `close` counts an unclassified line as unfinished work — so a correctly
// booked month could not be closed.
const payrollJe = await expectOk("book payroll as a manual journal", "POST", `/v1/entities/${US}/journal-entries`, {
  date: "2025-03-28",
  memo: "March payroll",
  lines: [
    { account: "6450", debit: 400_000, description: "Gross wages" },
    { account: "2300", credit: 100_000, description: "Withheld" },
    { account: "1010", credit: 300_000, description: "Net pay" },
  ],
});
await expectOk("import the statement line it produced", "POST", `/v1/entities/${US}/bank-transactions`, {
  bank_account: bank?.id,
  transactions: [{ date: "2025-03-28", amount: -300_000, description: "GUSTO PAYROLL", external_id: "us-btx-payroll" }],
});
const payrollLine = ((await expectOk("find it", "GET", `/v1/entities/${US}/bank-transactions?status=unmatched`))?.data ?? [])
  .find((t) => t.external_id === "us-btx-payroll");
const linked = await expectOk(
  "match it to the entry that already booked it", "POST",
  `/v1/entities/${US}/bank-transactions/${payrollLine?.id}/match`, { journal_entry: payrollJe?.id },
);
eq("the line is classified", linked?.status, "matched");
eq("against the entry", linked?.matched?.type, "journal_entry");
eq("and nothing was posted a second time", linked?.posted, null);

// Undoing the link must not reverse an entry this line did not create: the
// payroll journal belongs to whoever posted it.
const unlinked = await expectOk(
  "undo the link", "POST",
  `/v1/entities/${US}/bank-transactions/${payrollLine?.id}/unmatch`, { reason: "checking it unwinds" },
);
eq("the line is unclassified again", unlinked?.status, "unmatched");
eq("and the entry was left alone, not reversed", unlinked?.reversal_journal_entry, null);
const payrollStill = await expectOk("the payroll entry is untouched", "GET", `/v1/entities/${US}/journal-entries/${payrollJe?.id}`);
eq("still posted", payrollStill?.status, "posted");

await expectError(
  "an entry that does not move this account by the line is refused",
  "invalid_field", "POST",
  `/v1/entities/${US}/bank-transactions/${payrollLine?.id}/match`, { journal_entry: inv2?.journal_entry?.id },
);
await expectOk(
  "link it again", "POST",
  `/v1/entities/${US}/bank-transactions/${payrollLine?.id}/match`, { journal_entry: payrollJe?.id },
);

const recon = await expectOk("reconcile the account", "POST", `/v1/entities/${US}/reconciliations`, {
  bank_account: bank?.id,
  statement_date: "2025-03-31",
  statement_balance: 1_286_250 + 543_125 - 12_500 - 300_000 - 300_000,
});
eq("bank reconciles exactly", recon?.status, "balanced");
eq("with nothing left unclassified", recon?.unmatched_transactions, 0);

section("US entity — a debt that will not be collected");

// Not a credit note and not a void. The sale happened and the sales tax on it
// was declared, so revenue and an already-filed return must not move; the
// invoice was genuinely raised, so it must not disappear either. Doing this as
// a manual journal — the only way before — posts the right trial balance and
// leaves the invoice open, so the control account and the ageing report
// disagree by the written-off amount, permanently and with no warning.
const doomed = await expectOk("invoice a customer who then fails", "POST", `/v1/entities/${US}/invoices`, {
  customer: "Permian Fabricators LLC",
  create_party_if_missing: true,
  issue_date: "2025-02-10",
  due_date: "2025-03-12",
  lines: [{ account: "4100", amount: 1_184_000, tax_code: "NON-TAXABLE" }],
});
await expectOk("they pay part of it", "POST", `/v1/entities/${US}/payments`, {
  direction: "received",
  date: "2025-03-14",
  amount: 700_000,
  account: "1010",
  party: "Permian Fabricators LLC",
  allocations: [{ invoice: doomed?.id, amount: 700_000 }],
});

const writtenOff = await expectOk(
  "write off the rest", "POST", `/v1/entities/${US}/invoices/${doomed?.id}/write-off`,
  { date: "2025-03-31", reason: "Chapter 7; counsel advises no recovery" },
);
assertLedger("bad debt expensed, receivable relieved", writtenOff?.journal_entry, {
  6700: 484_000,
  1200: -484_000,
});
eq("the invoice is closed", writtenOff?.amount_due, 0);
eq("as written off, not as paid", writtenOff?.status, "written_off");
eq("the money that did arrive is still stated separately", writtenOff?.amount_paid, 700_000);
eq("and so is the money that did not", writtenOff?.amount_written_off, 484_000);
check(
  "the write-off names the customer, so it lands in their ledger",
  (writtenOff?.journal_entry?.lines ?? []).every((l) => l.party?.name === "Permian Fabricators LLC"),
);

const aging = await expectOk("AR ageing", "GET", `/v1/entities/${US}/reports/ar-aging?as_of=2025-03-31`);
check(
  "the ageing no longer carries them",
  !(aging?.parties ?? []).some((p) => p.name === "Permian Fabricators LLC"),
);
const tbForAr = await expectOk("trial balance", "GET", `/v1/entities/${US}/reports/trial-balance?as_of=2025-03-31`);
const arControl = (tbForAr?.rows ?? []).find((r) => r.account_code === "1200")?.balance ?? 0;
const agedTotal = (aging?.parties ?? []).reduce((a, p) => a + p.total, 0);
eq("and the control account agrees with it to the cent", arControl, agedTotal);

await expectError(
  "there is nothing left to write off twice",
  "conflict", "POST", `/v1/entities/${US}/invoices/${doomed?.id}/write-off`, {},
);

section("US entity — reports and sales tax return");

const tb = await expectOk("trial balance", "GET", `/v1/entities/${US}/reports/trial-balance?as_of=2025-03-31`);
eq("trial balance balances", tb?.totals?.balanced, true);

const pnl = await expectOk("profit & loss for Q1", "GET", `/v1/entities/${US}/reports/income-statement?period=2025-Q1`);
const revenueSection = pnl?.sections?.find((s) => s.key === "revenue");
// The written-off invoice earned its revenue: a bad debt is an expense, not a
// reversal of the sale, so the quarter still carries all 11 840.00 of it.
eq("revenue for the quarter", revenueSection?.total, 1_700_000 + 1_184_000);

const bs = await expectOk("balance sheet", "GET", `/v1/entities/${US}/reports/balance-sheet?as_of=2025-03-31`);
eq("balance sheet balances", bs?.check?.balanced, true);

const cf = await expectOk("cash flow", "GET", `/v1/entities/${US}/reports/cash-flow?period=2025-Q1`);
const cfSection = (key) => cf?.sections?.find((s) => s.key === key);
eq("equipment paid through payables still counts as investing", cfSection("investing")?.total, -300_000);
check(
  "and it is named by the asset account, not by payables",
  /1500/.test(cfSection("investing")?.rows?.[0]?.label ?? ""),
  cfSection("investing")?.rows,
);
eq(
  "the three activities still add up to the movement in cash",
  cfSection("operating")?.total + cfSection("investing")?.total + cfSection("financing")?.total,
  cf?.net_change,
);
const arAging = await expectOk("AR aging", "GET", `/v1/entities/${US}/reports/ar-aging?as_of=2025-03-31`);
eq("nothing outstanding after both invoices paid", arAging?.totals?.total, 0);

const gl = await expectOk("general ledger for one account", "GET", `/v1/entities/${US}/reports/general-ledger?period=2025-Q1&account=1200`);
eq("receivables end the quarter at zero", gl?.closing_balance, 0);

// The P&L and the balance sheet compute the same result two different ways —
// one by sectioning the income and expense accounts, one by rolling them all
// up into equity. They are only equal if sectioning is a partition, so an
// account whose subtype the P&L has never heard of is the case that breaks it.
section("US entity — a hand-made account still reaches the P&L");

const oddball = await expectOk("add an account without saying what kind of expense it is", "POST", `/v1/entities/${US}/accounts`, {
  code: "6810",
  name: "Conferences & Events",
  type: "expense",
});
eq("it gets a real subtype, not a placeholder", oddball?.subtype, "operating_expense");
await expectError(
  "a subtype belonging to another account type is refused",
  "invalid_field",
  "POST",
  `/v1/entities/${US}/accounts`,
  { code: "6811", name: "Nonsense", type: "expense", subtype: "fixed_asset" },
);

await expectOk("spend on it", "POST", `/v1/entities/${US}/journal-entries`, {
  date: "2025-03-31",
  memo: "Conference passes — the kind of account a client actually asks for",
  lines: [
    { account: "6810", debit: 40_000 },
    { account: "role:bank", credit: 40_000 },
  ],
});

const pnl2 = await expectOk("P&L again", "GET", `/v1/entities/${US}/reports/income-statement?period=2025-Q1`);
const bs2 = await expectOk("balance sheet again", "GET", `/v1/entities/${US}/reports/balance-sheet?as_of=2025-03-31`);
const periodResult = bs2?.sections
  ?.find((s) => s.key === "equity")
  ?.groups?.find((g) => g.subtype === "current_period_result")?.total;
eq("net profit equals the balance sheet's result for the period", pnl2?.net_profit, periodResult);
check(
  "and the new account is on the face of the P&L",
  JSON.stringify(pnl2?.sections ?? []).includes('"6810"'),
  pnl2?.sections?.find((s) => s.key === "operating_expenses"),
);
eq("the balance sheet still balances", bs2?.check?.balanced, true);

section("US entity — the query string is checked like a body");

await expectError(
  "a mistyped date filter is refused rather than silently ignored",
  "invalid_field",
  "GET",
  `/v1/entities/${US}/reports/ap-aging?as_at=2025-03-31`,
);
const aged = await expectOk("the spelling it meant works", "GET", `/v1/entities/${US}/reports/ap-aging?as_of=2025-03-31`);
eq("and it is dated as asked, not today", aged?.as_of, "2025-03-31");

const usReturn = await expectOk("sales tax return for Q1", "GET", `/v1/entities/${US}/tax/returns/2025-Q1`);
const usBox = Object.fromEntries((usReturn?.boxes ?? []).map((b) => [b.code, b.amount]));
eq("gross sales", usBox.gross_sales, 1_700_000 + 1_184_000);
// Writing the balance off does not un-declare the sale, so the return is
// unchanged by it — which is exactly why this is not a credit note.
eq("exempt sales excluded from taxable", usBox.nontaxable_sales, 200_000 + 1_184_000);
eq("taxable sales", usBox.taxable_sales, 1_500_000);
eq("tax collected = 8.625% of taxable", usBox.tax_collected, 129_375);
eq("net due matches tax collected", usReturn?.net_payable, 129_375);

const filed = await expectOk("file it", "POST", `/v1/entities/${US}/tax/returns/2025-Q1/file`, {
  reference: "CDTFA-2025Q1-88213",
});
eq("filing recorded", filed?.status, "filed");

section("US entity — close and locking");

const closed = await expectOk("close January", "POST", `/v1/entities/${US}/periods/2025-01/close`, {
  note: "Reviewed and signed off.",
});
eq("period closed", closed?.status, "closed");

const lockErr = await expectError(
  "posting into a closed period",
  "period_closed",
  "POST",
  `/v1/entities/${US}/journal-entries`,
  {
    date: "2025-01-31",
    memo: "Late accrual",
    lines: [{ account: "6200", debit: 50_000 }, { account: "2400", credit: 50_000 }],
  },
);
check("the lock error says how to unlock it", /reopen/.test(lockErr?.hint ?? ""), lockErr?.hint);

await expectOk("reopen January", "POST", `/v1/entities/${US}/periods/2025-01/reopen`, { reason: "Missed accrual" });
await expectOk("the same entry now posts", "POST", `/v1/entities/${US}/journal-entries`, {
  date: "2025-01-31",
  memo: "Late accrual",
  lines: [{ account: "6200", debit: 50_000 }, { account: "2400", credit: 50_000 }],
});

// =================================================================== CH

section("Swiss entity — setup");

const ch = await expectOk("create Swiss entity (Zürich)", "POST", "/v1/entities", {
  name: "Alpenwerk GmbH",
  jurisdiction: "CH",
  subdivision: "ZH",
  tax_id: "CHE-123.456.788 MWST",
  tax_filing_frequency: "quarterly",
  tax_scheme: "effective",
});
const CH = ch?.id;
eq("functional currency defaults to CHF", ch?.functional_currency, "CHF");

await expectError("invalid UID check digit rejected", "invalid_field", "POST", "/v1/entities", {
  name: "Bad UID", jurisdiction: "CH", tax_id: "CHE-123.456.789",
});

const chAccounts = await expectOk("list Swiss chart", "GET", `/v1/entities/${CH}/accounts?limit=200`);
const chByCode = Object.fromEntries((chAccounts?.data ?? []).map((a) => [a.code, a]));
eq("1100 Debitoren is receivables", chByCode["1100"]?.role, "accounts_receivable");
eq("1170 Vorsteuer is recoverable input tax", chByCode["1170"]?.role, "tax_input");
eq("2200 is output MWST", chByCode["2200"]?.role, "tax_output");
eq("3200 Handelserlöse is the sales account", chByCode["3200"]?.role, "sales");
check("Swiss accounts are labelled in German", /Debitoren/.test(chByCode["1100"]?.name ?? ""));

section("Swiss entity — the same role, a different account number");

// The point of the whole jurisdiction abstraction: identical calls, no account
// numbers anywhere, correct on both charts of accounts.
const usRole = await expectOk("US: resolve role:accounts_receivable", "GET", `/v1/entities/${US}/accounts/role:accounts_receivable`);
const chRole = await expectOk("CH: resolve role:accounts_receivable", "GET", `/v1/entities/${CH}/accounts/role:accounts_receivable`);
eq("US receivables is account 1200", usRole?.code, "1200");
eq("CH receivables is account 1100", chRole?.code, "1100");

section("Swiss entity — VAT sales");

const chInv = await expectOk("raise a Swiss invoice at 8.1%", "POST", `/v1/entities/${CH}/invoices`, {
  customer: "Bergbahnen Davos AG",
  create_party_if_missing: true,
  issue_date: "2025-02-10",
  lines: [{ account: "role:sales", amount: 1_000_000, tax_code: "MWST-81", description: "Steuergerät" }],
});
eq("MWST at 8.1% of 10 000.00", chInv?.tax_total, 81_000);
assertLedger("Swiss invoice posts to the Swiss chart", chInv?.journal_entry, {
  1100: 1_081_000,
  3200: -1_000_000,
  2200: -81_000,
});

const chExport = await expectOk("raise an export invoice", "POST", `/v1/entities/${CH}/invoices`, {
  customer: "Bergbahnen Davos AG",
  issue_date: "2025-02-20",
  lines: [{ account: "3400", amount: 400_000, tax_code: "MWST-EXPORT", description: "Lieferung nach Deutschland" }],
});
eq("exports carry no MWST", chExport?.tax_total, 0);

const chIncl = await expectOk("tax-inclusive invoice", "POST", `/v1/entities/${CH}/invoices`, {
  customer: "Bergbahnen Davos AG",
  issue_date: "2025-03-05",
  tax_inclusive: true,
  lines: [{ account: "role:sales", amount: 108_100, tax_code: "MWST-81" }],
});
eq("tax extracted from a gross price", chIncl?.tax_total, 8_100);
eq("net backed out correctly", chIncl?.subtotal, 100_000);

section("Swiss entity — VAT purchases (recoverable, unlike the US)");

const chBill = await expectOk("vendor bill with input MWST on materials", "POST", `/v1/entities/${CH}/bills`, {
  vendor: "Zulieferer Meier AG",
  create_party_if_missing: true,
  issue_date: "2025-02-12",
  lines: [{ account: "4200", amount: 200_000, tax_code: "VST-81-MAT", description: "Rohmaterial" }],
});
assertLedger("input tax is an ASSET here — the exact opposite of the US bill above", chBill?.journal_entry, {
  4200: 200_000,   // DR expense, NET only
  1170: 16_200,    // DR recoverable Vorsteuer
  2000: -216_200,  // CR Kreditoren, gross
});

const chCapex = await expectOk("capital purchase uses the other input box", "POST", `/v1/entities/${CH}/bills`, {
  vendor: "Zulieferer Meier AG",
  issue_date: "2025-02-25",
  lines: [{ account: "1520", amount: 500_000, tax_code: "VST-81-INV", description: "Serverhardware" }],
});
assertLedger("capex input tax hits 1171, not 1170", chCapex?.journal_entry, {
  1520: 500_000,
  1171: 40_500,
  2000: -540_500,
});

const chBank = await expectOk("register a CHF bank account", "POST", `/v1/entities/${CH}/bank-accounts`, {
  name: "PostFinance", account: "role:bank", currency: "CHF", external_id: "ch-bank",
});

const chReverse = await expectOk("reverse-charge service from abroad", "POST", `/v1/entities/${CH}/bills`, {
  vendor: "Foreign SaaS Ltd",
  create_party_if_missing: true,
  issue_date: "2025-03-10",
  lines: [{ account: "6570", amount: 100_000, tax_code: "MWST-BEZUG", description: "Cloud-Dienstleistung" }],
});
assertLedger("Bezugsteuer is owed and reclaimed at once; the vendor is owed only the net", chReverse?.journal_entry, {
  6570: 100_000,   // DR expense, net
  2200: -8_100,    // CR tax owed to the ESTV
  1170: 8_100,     // DR tax reclaimed
  2000: -100_000,  // CR vendor, net only
});
// The document balance has to agree with the payable it created. Reverse-charge
// tax goes to the ESTV, not to the vendor, so a bill carrying it as part of its
// total would never be settled by paying the vendor what they actually invoiced.
eq("the balance owed is the net, not the grossed-up total", chReverse?.total, 100_000);
eq("and it is what remains outstanding", chReverse?.amount_due, 100_000);
eq("the tax is still reported on the document", chReverse?.tax_total, 8_100);

await expectOk("import the payment of exactly what the vendor invoiced", "POST", `/v1/entities/${CH}/bank-transactions`, {
  bank_account: chBank?.id,
  transactions: [{ date: "2025-03-11", amount: -100_000, description: "FOREIGN SAAS LTD RC", external_id: "ch-btx-rc" }],
});
const rcLine = ((await expectOk("find it", "GET", `/v1/entities/${CH}/bank-transactions?status=unmatched`))?.data ?? [])
  .find((t) => t.external_id === "ch-btx-rc");
const rcPaid = await expectOk(
  "settle the reverse-charge bill", "POST",
  `/v1/entities/${CH}/bank-transactions/${rcLine?.id}/match`, { bill: chReverse?.id },
);
eq("it closes exactly, with no exchange difference invented", rcPaid?.settled?.status, "paid");
assertLedger("cash out, payable gone, nothing else", rcPaid?.journal_entry, {
  1020: -100_000,
  2000: 100_000,
});

section("Swiss entity — reverse charge and import VAT off the bank feed");

// The same tax code, the other way in. `categorize` derived its own tax
// postings and had no reverse-charge branch, so a card payment for the same
// foreign service produced only the input leg: box 382 read zero, the expense
// was booked net of a tax the vendor never charged, and the return was wrong in
// two places at once. Both paths run through `buildPostings` now, so there is
// one implementation of the rule and this asserts they agree.
await expectOk("import a card payment for a foreign service", "POST", `/v1/entities/${CH}/bank-transactions`, {
  bank_account: chBank?.id,
  transactions: [{ date: "2025-03-20", amount: -100_000, description: "FOREIGN SAAS LTD CARD", external_id: "ch-btx-rc2" }],
});
const rcCard = ((await expectOk("find it", "GET", `/v1/entities/${CH}/bank-transactions?status=unmatched`))?.data ?? [])
  .find((t) => t.external_id === "ch-btx-rc2");
const rcCat = await expectOk(
  "categorize it with the reverse-charge code", "POST",
  `/v1/entities/${CH}/bank-transactions/${rcCard?.id}/categorize`,
  { account: "6570", tax_code: "MWST-BEZUG" },
);
assertLedger("categorizing produces the same entry the bill did", rcCat?.journal_entry, {
  6570: 100_000,
  2200: -8_100,
  1170: 8_100,
  1020: -100_000,
});

// A customs assessment is tax with no net behind it: the goods are already
// capitalised from the supplier's invoice. Booked straight to 1170 it never
// reaches the return, which is how a quarter came out CHF 1 401.10 short.
const importVat = await expectOk("a customs import-VAT assessment", "POST", `/v1/entities/${CH}/bills`, {
  vendor: "Bundesamt für Zoll und Grenzsicherheit",
  create_party_if_missing: true,
  issue_date: "2025-03-25",
  lines: [{ account: "1200", amount: 0, tax_amount: 40_500, tax_code: "VST-81-MAT", description: "Einfuhrsteuer" }],
});
assertLedger("tax with no net: input tax debited, the authority credited", importVat?.journal_entry, {
  1170: 40_500,
  2000: -40_500,
});
eq("the document is the tax and nothing else", importVat?.subtotal, 0);
eq("and it is what is owed", importVat?.amount_due, 40_500);

section("Swiss entity — multi-currency");

await expectOk("post a EUR/CHF rate", "POST", `/v1/entities/${CH}/fx-rates`, {
  date: "2025-03-01",
  base: "EUR",
  quote: "CHF",
  rate: 95_500_000, // 0.955 CHF per EUR
  source: "ECB",
});

const eurInv = await expectOk("invoice in EUR on CHF books", "POST", `/v1/entities/${CH}/invoices`, {
  customer: "Bergbahnen Davos AG",
  issue_date: "2025-03-15",
  currency: "EUR",
  lines: [{ account: "3400", amount: 100_000, tax_code: "MWST-EXPORT", description: "Export invoiced in EUR" }],
});
eq("document keeps its own currency", eurInv?.currency, "EUR");
assertLedger("but the ledger is kept in CHF at the posted rate", eurInv?.journal_entry, {
  1100: 95_500,
  3400: -95_500,
});

const missingRate = await expectError(
  "an unknown currency pair",
  "missing_fx_rate",
  "POST",
  `/v1/entities/${CH}/invoices`,
  {
    customer: "Bergbahnen Davos AG",
    issue_date: "2025-03-15",
    currency: "JPY",
    lines: [{ account: "3400", amount: 100_000 }],
  },
);
check("the FX error tells you how to fix it", /fx-rates/.test(missingRate?.hint ?? ""), missingRate?.hint);

// A hotel folio in a foreign currency: 397.00 + 39.00 EUR. Each line translates
// to a half-Rappen and rounds up (379.135 → 379.14, 37.245 → 37.25) while the
// 436.00 payable translates to 416.38 — so the lines add up to one Rappen more
// than the vendor is owed. The payable is the number that must not move.
const fxRounding = await expectOk("multi-line foreign bill whose lines round past its total", "POST", `/v1/entities/${CH}/bills`, {
  vendor: "Foreign SaaS Ltd",
  issue_date: "2025-03-16",
  currency: "EUR",
  lines: [
    { account: "6500", amount: 39_700, description: "Übernachtung" },
    { account: "6700", amount: 3_900, description: "Frühstück" },
  ],
});
eq("the bill still owes the vendor its own currency amount", fxRounding?.amount_due, 43_600);
assertLedger("the remainder lands on the largest line, not on the payable", fxRounding?.journal_entry, {
  6500: 37_913, // 379.135 → 379.14, less the one-Rappen remainder
  6700: 3_725,  // 37.245 → 37.25
  2000: -41_638, // 436.00 EUR translated once, as a whole
});

// The statement is in the entity's own currency and the bill is not, which is
// the ordinary case for a card. Ranking has to translate before it compares —
// 436.00 EUR and 416.38 CHF are the same debt.
await expectOk("import the CHF settlement of a EUR bill", "POST", `/v1/entities/${CH}/bank-transactions`, {
  bank_account: chBank?.id,
  transactions: [
    { date: "2025-03-16", amount: -41_638, description: "FOREIGN SAAS LTD", external_id: "ch-btx-fx" },
  ],
});
const chLines = await expectOk("find it", "GET", `/v1/entities/${CH}/bank-transactions?status=unmatched`);
const fxLine = (chLines?.data ?? []).find((t) => t.external_id === "ch-btx-fx");
const fxSuggest = await expectOk(
  "ask what the CHF line settles", "GET",
  `/v1/entities/${CH}/bank-transactions/${fxLine?.id}/suggest`,
);
const top = fxSuggest?.suggestions?.[0];
eq("the EUR bill is the top suggestion", top?.number, fxRounding?.number);
check(
  "the amount matched across currencies",
  (top?.reasons ?? []).some((r) => /amount matches exactly/.test(r)),
  top?.reasons,
);
eq("and the translation is shown", top?.amount_due_base, 41_638);
check("confidence reflects the amount match", (top?.confidence ?? 0) >= 60, top?.confidence);
await expectOk(
  "settle it", "POST", `/v1/entities/${CH}/bank-transactions/${fxLine?.id}/match`,
  { bill: fxRounding?.id },
);

// The case that was broken in both directions for three releases: a foreign
// document settled once the rate has moved. The document must close, the cash
// leg must be the cash that actually moved, and the difference must be FX.
section("Swiss entity — settling a foreign document after the rate moves");

await expectOk("post a later, different EUR/CHF rate", "POST", `/v1/entities/${CH}/fx-rates`, {
  date: "2025-04-01", base: "EUR", quote: "CHF", rate: 98_000_000, // 0.955 → 0.98
});
const fxBill = await expectOk("a EUR bill booked at the March rate", "POST", `/v1/entities/${CH}/bills`, {
  vendor: "Foreign SaaS Ltd", issue_date: "2025-03-16", currency: "EUR",
  lines: [{ account: "6500", amount: 100_000, description: "EUR 1000.00 at 0.955" }],
});
eq("carried at the issue rate", fxBill?.journal_entry?.total, 95_500);

// Rate rose: CHF 980.00 leaves the bank against a CHF 955.00 carrying value.
await expectOk("import the CHF payment, made at the higher rate", "POST", `/v1/entities/${CH}/bank-transactions`, {
  bank_account: chBank?.id,
  transactions: [{ date: "2025-04-02", amount: -98_000, description: "FOREIGN SAAS LTD", external_id: "ch-btx-fxloss" }],
});
const fxLossLine = ((await expectOk("find it", "GET", `/v1/entities/${CH}/bank-transactions?status=unmatched`))?.data ?? [])
  .find((t) => t.external_id === "ch-btx-fxloss");
const fxLoss = await expectOk(
  "settle it — the rate moved against us", "POST",
  `/v1/entities/${CH}/bank-transactions/${fxLossLine?.id}/match`, { bill: fxBill?.id },
);
eq("the bill closes in full", fxLoss?.settled?.status, "paid");
eq("nothing left outstanding", fxLoss?.settled?.amount_due, 0);
assertLedger("cash is what the bank moved; the difference is an exchange loss", fxLoss?.journal_entry, {
  1020: -98_000,  // the actual CHF that left the account, not the carrying value
  2000: 95_500,   // the payable relieved at what it was booked at
  6942: 2_500,    // Kursverluste
});

// And the other direction: a EUR sale collected once the rate has risen.
const fxInv = await expectOk("a EUR invoice booked at the March rate", "POST", `/v1/entities/${CH}/invoices`, {
  customer: "Bergbahnen Davos AG", issue_date: "2025-03-17", currency: "EUR",
  lines: [{ account: "3400", amount: 100_000, tax_code: "MWST-EXPORT", description: "EUR 1000.00 at 0.955" }],
});
await expectOk("import the CHF receipt", "POST", `/v1/entities/${CH}/bank-transactions`, {
  bank_account: chBank?.id,
  transactions: [{ date: "2025-04-03", amount: 98_000, description: "BERGBAHNEN DAVOS AG", external_id: "ch-btx-fxgain" }],
});
const fxGainLine = ((await expectOk("find it", "GET", `/v1/entities/${CH}/bank-transactions?status=unmatched`))?.data ?? [])
  .find((t) => t.external_id === "ch-btx-fxgain");
const fxGain = await expectOk(
  "settle it — the rate moved in our favour", "POST",
  `/v1/entities/${CH}/bank-transactions/${fxGainLine?.id}/match`, { invoice: fxInv?.id },
);
eq("the invoice closes in full", fxGain?.settled?.status, "paid");
assertLedger("cash is what arrived; the difference is an exchange gain", fxGain?.journal_entry, {
  1020: 98_000,
  1100: -95_500,
  6952: -2_500,   // Kursgewinne
});

// A gap too large to be a rate movement is refused rather than silently closed.
await expectOk("import a part payment", "POST", `/v1/entities/${CH}/bank-transactions`, {
  bank_account: chBank?.id,
  transactions: [{ date: "2025-04-04", amount: -20_000, description: "FOREIGN SAAS LTD PART", external_id: "ch-btx-part" }],
});
const partBill = await expectOk("another EUR bill", "POST", `/v1/entities/${CH}/bills`, {
  vendor: "Foreign SaaS Ltd", issue_date: "2025-03-18", currency: "EUR",
  lines: [{ account: "6500", amount: 100_000 }],
});
const partLine = ((await expectOk("find it", "GET", `/v1/entities/${CH}/bank-transactions?status=unmatched`))?.data ?? [])
  .find((t) => t.external_id === "ch-btx-part");
const implausible = await expectError(
  "settling a fifth of the balance with no stated amount", "implausible_settlement", "POST",
  `/v1/entities/${CH}/bank-transactions/${partLine?.id}/match`, { bill: partBill?.id },
);
check("it says to state the amount instead", /`amount`/.test(implausible?.hint ?? ""), implausible?.hint);

const partial = await expectOk(
  "stating it explicitly works", "POST",
  `/v1/entities/${CH}/bank-transactions/${partLine?.id}/match`,
  { bill: partBill?.id, amount: 20_408 },
);
eq("and leaves the rest outstanding", partial?.settled?.status, "partially_paid");
assertLedger("with cash still equal to what the bank moved", partial?.journal_entry, {
  1020: -20_000,
  2000: 19_490,
  6942: 510,
});

// A total labelled in the functional currency has to be in it.
const mixed = await expectOk("list the unpaid bills", "GET", `/v1/entities/${CH}/bills?unpaid=true`);
const mixedExpected = (mixed?.data ?? [])
  .filter((b) => b.amount_due > 0)
  .reduce((a, b) => a + Math.round((b.amount_due * (b.fx_rate ?? 100_000_000)) / 100_000_000), 0);
eq("outstanding total is translated, not summed raw", mixed?.summary?.total_outstanding, mixedExpected);
eq("and it says which currency that is", mixed?.summary?.currency, "CHF");

// Applying a credit note across a currency boundary would have to invent a rate.
const xcCredit = await expectError(
  "a CHF credit note against a EUR bill", "currency_mismatch", "POST", `/v1/entities/${CH}/credit-notes`,
  {
    direction: "vendor", party: "Foreign SaaS Ltd", date: "2025-04-05", currency: "CHF",
    lines: [{ account: "6500", amount: 5_000 }],
    apply_to: [{ bill: partBill?.id }],
  },
);
check("and it says what to do instead", /raise the credit note in eur/i.test(xcCredit?.hint ?? ""), xcCredit?.hint);

section("Swiss entity — credit note");

const cn = await expectOk("credit part of the first invoice", "POST", `/v1/entities/${CH}/credit-notes`, {
  direction: "customer",
  party: "Bergbahnen Davos AG",
  date: "2025-03-20",
  reason: "Teilrückgabe",
  lines: [{ account: "role:sales", amount: 200_000, tax_code: "MWST-81" }],
  apply_to: [{ invoice: chInv?.id }],
});
assertLedger("credit note reverses revenue and output tax", cn?.journal_entry, {
  3200: 200_000,
  2200: 16_200,
  1100: -216_200,
});
eq("applied against the invoice", cn?.applied?.[0]?.amount_applied, 216_200);

section("Swiss entity — MWST-Abrechnung");

const chReturn = await expectOk("MWST return for Q1 2025", "GET", `/v1/entities/${CH}/tax/returns/2025-Q1`);
const box = Object.fromEntries((chReturn?.boxes ?? []).map((b) => [b.code, b.amount]));

check("form is the Swiss one", /MWST-Abrechnung/.test(chReturn?.form ?? ""), chReturn?.form);
// Turnover: 10 000 + 4 000 export + 1 000 inclusive + two 955 EUR exports − 2 000 credit
eq("200 total turnover", box["200"], 1_000_000 + 400_000 + 100_000 + 95_500 + 95_500 - 200_000);
eq("220 exempt exports", box["220"], 400_000 + 95_500 + 95_500);
eq("299 taxable turnover", box["299"], 1_000_000 + 100_000 - 200_000);
eq("301 normal-rate turnover", box["301"], 1_000_000 + 100_000 - 200_000);
eq("302 normal-rate tax", box["302"], 81_000 + 8_100 - 16_200);
// Two reverse charges: one billed, one categorized off the bank feed. They have
// to contribute identically, and the second one is the regression — it used to
// add nothing to 382 at all.
const reverseChargeTax = 8_100 + 8_100;
// Materials input tax: the credit note, both reverse-charge reclaims, and the
// customs import assessment, which reaches the return only because it carries a
// tax code rather than being posted straight to 1170.
const inputTaxMaterials = 16_200 + reverseChargeTax + 40_500;
eq("382 reverse-charge tax", box["382"], reverseChargeTax);
eq("399 total tax due", box["399"], 81_000 + 8_100 - 16_200 + reverseChargeTax);
eq("400 input tax on materials and services", box["400"], inputTaxMaterials);
eq("405 input tax on investments", box["405"], 40_500);
eq("479 total input tax", box["479"], inputTaxMaterials + 40_500);
// Input tax now exceeds output tax, so the quarter is a refund (Ziffer 500 is
// still the net box; it goes negative).
eq(
  "net payable",
  chReturn?.net_payable,
  81_000 + 8_100 - 16_200 + reverseChargeTax - (inputTaxMaterials + 40_500),
);
// The ESTV form has two net boxes, not one signed box, and which one appears is
// the answer to "do we pay or do we reclaim?" — the quarter tipped to a refund
// when the import assessment stopped being lost, so it must be 510, not 500.
const netBox = (chReturn?.boxes ?? []).find((b) => b.code === "500" || b.code === "510");
eq("a refund quarter files under Ziffer 510, not 500", netBox?.code, "510");
eq("and states it positive, the way the form does", netBox?.amount, -(chReturn?.net_payable ?? 0));

const chTb = await expectOk("Swiss trial balance", "GET", `/v1/entities/${CH}/reports/trial-balance?as_of=2025-03-31`);
eq("Swiss ledger balances", chTb?.totals?.balanced, true);
const chBs = await expectOk("Swiss balance sheet", "GET", `/v1/entities/${CH}/reports/balance-sheet?as_of=2025-03-31`);
eq("Swiss balance sheet balances", chBs?.check?.balanced, true);
const chPnl = await expectOk("Erfolgsrechnung", "GET", `/v1/entities/${CH}/reports/income-statement?period=2025-Q1`);
eq("report title is localized", chPnl?.title, "Erfolgsrechnung");

// ------------------------------------------------------- agent context

section("Agent context — the carry-over summary");

const status0 = await expectOk("read the seeded status", "GET", `/v1/entities/${CH}/status`);
check("a fresh entity already has a briefing", (status0?.summary ?? "").length > 0);

await expectError("`todos` is no longer a status field", "invalid_field", "PUT", `/v1/entities/${CH}/status`, {
  summary: "…",
  todos: [{ description: "this field is gone" }],
});

const status1b = await expectOk("write the carry-over summary", "PUT", `/v1/entities/${CH}/status`, {
  summary:
    "Q1 booked through 2025-03-31. MWST return computed but not filed — waiting on the March bank statement " +
    "to confirm two unmatched card charges. Next session: file Q1, then start April.",
});
eq("summary stored", status1b?.summary?.startsWith("Q1 booked"), true);

await expectError("status with nothing in it", "missing_field", "PUT", `/v1/entities/${CH}/status`, {});

section("Talking to the client — threads");

const thread1 = await expectOk("open a thread with two asks in one message", "POST", `/v1/entities/${CH}/threads`, {
  subject: "März 2025 — Kontoauszug und eine Rückfrage",
  body:
    "Zwei Dinge für den Abschluss März:\n1. Den Kontoauszug März 2025.\n" +
    "2. Was war die Zahlung von CHF 1'250 am 14.03.?",
  category: "document",
  priority: "high",
  due_date: "2025-04-15",
});
const threadId = thread1?.id;
check("thread id is prefixed", /^thr_/.test(threadId ?? ""));
eq("opens waiting on the client", thread1?.waiting_on, "client");
eq("the body is the first message", thread1?.messages?.length, 1);
eq("and the firm wrote it", thread1?.messages?.[0]?.author, "firm");

const statusWithThread = await expectOk("status carries open threads", "GET", `/v1/entities/${CH}/status`);
eq("one open thread", statusWithThread?.counts?.open, 1);
eq("and it is the client's move", statusWithThread?.counts?.waiting_on_client, 1);
eq("nothing on our desk", statusWithThread?.counts?.waiting_on_firm, 0);
check("the thread is returned whole, not as an id", Boolean(statusWithThread?.threads?.[0]?.subject));

const replied = await expectOk("the client answers both asks at once", "POST", `/v1/entities/${CH}/threads/${threadId}/messages`, {
  author: "client",
  author_name: "Muster Handels AG",
  body: "Auszug ist im Anhang. Die CHF 1'250 waren die Jahresprämie Helvetia.",
});
eq("two messages now", replied?.message_count, 2);
eq("the ball is back with us", replied?.waiting_on, "firm");
eq("still open", replied?.status, "open");

const queue = await expectOk("our own queue", "GET", `/v1/entities/${CH}/threads?waiting_on=firm`);
eq("one thread waiting on the firm", queue?.data?.length, 1);

const held = await expectOk("a reply that keeps the ball", "POST", `/v1/entities/${CH}/threads/${threadId}/messages`, {
  body: "Danke — ich buche das und melde mich, falls noch etwas fehlt.",
  waiting_on: "firm",
});
eq("waiting_on can be overridden", held?.waiting_on, "firm");

const threadClosed = await expectOk("close it with the message that ends it", "POST", `/v1/entities/${CH}/threads/${threadId}/messages`, {
  body: "Alles gebucht, März ist abgeschlossen.",
  resolve: true,
});
eq("resolved", threadClosed?.status, "resolved");
check("resolved date recorded", Boolean(threadClosed?.resolved_date));

const openOnly = await expectOk("open threads by default", "GET", `/v1/entities/${CH}/threads`);
eq("nothing open", openOnly?.data?.length, 0);
const allThreads = await expectOk("resolved ones on request", "GET", `/v1/entities/${CH}/threads?status=all`);
eq("still there", allThreads?.data?.length, 1);

// Few threads, big messages: while one is waiting on the client, a second
// firm-opened thread is refused and told where to post instead.
const guard = await expectOk("open a thread that will be left waiting", "POST", `/v1/entities/${CH}/threads`, {
  subject: "Payroll for the new hire",
  body: "Which Ausgleichskasse are you with, and from when is she on the payroll?",
});
const blocked = await expectError(
  "a second thread while one waits on the client",
  "conflict",
  "POST",
  `/v1/entities/${CH}/threads`,
  { subject: "One more thing", body: "And the BVG scheme?" },
);
eq("the error names the thread to post into", blocked?.details?.thread_id, guard?.id);
const ownTrack = await expectOk("unless it is genuinely its own track", "POST", `/v1/entities/${CH}/threads`, {
  subject: "Year-end close 2026",
  body: "Separate track, runs for months.",
  separate_topic: true,
});
await expectOk("and the client is never blocked", "POST", `/v1/entities/${CH}/threads`, {
  author: "client",
  subject: "Unrelated question from us",
  body: "Can we change the invoice template?",
});
// Leave nothing waiting on the client, so the overview assertions further down
// still describe what they say they do.
for (const id of [guard?.id, ownTrack?.id]) {
  await expectOk(`close ${id}`, "PATCH", `/v1/entities/${CH}/threads/${id}`, { status: "resolved" });
}

const clientStarted = await expectOk("the client can start one too", "POST", `/v1/entities/${CH}/threads`, {
  author: "client",
  author_name: "Muster Handels AG",
  subject: "Neue Bankverbindung",
  body: "Wir haben ein zweites Konto bei der ZKB eröffnet. Was braucht ihr von uns?",
});
eq("a client thread waits on the firm", clientStarted?.waiting_on, "firm");

await expectError("posting to a thread that does not exist", "not_found", "POST", `/v1/entities/${CH}/threads/thr_nope000000000000000/messages`, {
  body: "hello",
});
await expectError("a thread with no subject", "missing_field", "POST", `/v1/entities/${CH}/threads`, {
  body: "just a body",
});
await expectError("attaching a document that does not exist", "not_found", "POST", `/v1/entities/${CH}/threads`, {
  subject: "x", body: "y", documents: ["doc_nope000000000000000"],
});

section("Agent context — sessions");

// The two-part write, which is the whole shape of this resource: Ledger records
// that a question was asked, somebody else does the work, Ledger records how it
// went. Nothing here reaches an agent, because nothing in Ledger ever does.
const session0 = await expectOk("open a session", "POST", `/v1/entities/${CH}/sessions`, {
  prompt:
    "Reconcile the January bank statement against the invoices already booked, and tell me what " +
    "is left unmatched and why.",
});
const sessionId = session0?.id;
eq("starts as running", session0?.status, "running");
check("titled from the prompt", /^Reconcile the January/.test(session0?.title ?? ""));
check("the prompt is kept verbatim", /left unmatched and why\.$/.test(session0?.prompt ?? ""));

await expectOk("record the run id as soon as there is one", "PATCH", `/v1/entities/${CH}/sessions/${sessionId}`, {
  agent_run_id: "run_e2e_0001",
  agent_chat_id: "chat_e2e_0001",
});

const answered = await expectOk("record the answer", "PATCH", `/v1/entities/${CH}/sessions/${sessionId}`, {
  status: "completed",
  answer: "Two lines are unmatched: a CHF 480 debit with no invoice, and a duplicate of INV-0007.",
  transcript: [
    { role: "user", text: "Reconcile January.", at: "2026-02-02T09:00:00.000Z" },
    { role: "assistant", text: "Two lines are unmatched.", at: "2026-02-02T09:04:12.000Z" },
  ],
  cost_usd: 0.084,
});
eq("terminal", answered?.status, "completed");
eq("transcript kept whole", answered?.transcript?.length, 2);
check("finished_at stamped", Boolean(answered?.finished_at));

// A late poll must not walk a finished session back — the caller was already
// told how it came out, and a terminal state that changes its mind is worse
// than a late answer.
await expectError(
  "a finished session does not reopen",
  "conflict",
  "PATCH",
  `/v1/entities/${CH}/sessions/${sessionId}`,
  { status: "running" },
);

const sessionList = await expectOk("list them", "GET", `/v1/entities/${CH}/sessions`);
check("the session is in the list", sessionList?.data?.some((s) => s.id === sessionId));
check(
  "a list row carries a preview, not the whole answer",
  typeof sessionList?.data?.[0]?.answer_preview === "string" &&
    sessionList?.data?.[0]?.answer === undefined,
);

const completedOnly = await expectOk("filter by status", "GET", `/v1/entities/${CH}/sessions?status=completed`);
check("filtered", completedOnly?.data?.every((s) => s.status === "completed"));

await expectError("a session with no prompt", "missing_field", "POST", `/v1/entities/${CH}/sessions`, {
  title: "Nothing to ask",
});
await expectError(
  "a transcript turn missing its instant",
  "missing_field",
  "PATCH",
  `/v1/entities/${CH}/sessions/${sessionId}`,
  { transcript: [{ role: "assistant", text: "no timestamp" }] },
);
await expectError(
  "a session that does not exist",
  "not_found",
  "GET",
  `/v1/entities/${CH}/sessions/ses_nope000000000000000`,
);

// The follow-up. A session is a conversation: the next question goes onto the
// end of it and the same agent answers it, which is why this is an append here
// and not a new session with a note saying "about the last one".
const asked = await expectOk(
  "ask the same session something else",
  "POST",
  `/v1/entities/${CH}/sessions/${sessionId}/messages`,
  { prompt: "Write off the CHF 480 debit to sundry expenses and tell me the entry." },
);
eq("running again", asked?.status, "running");
eq("the question is outstanding", asked?.pending_prompt?.slice(0, 14), "Write off the ");
eq("appended to the transcript", asked?.transcript?.length, 3);
eq("the original question is untouched", asked?.prompt, session0?.prompt);
check("finished_at cleared", asked?.finished_at === undefined);

// One at a time, at both ends: the answer being written is what the next
// question is about.
await expectError(
  "a second question while the first is working",
  "conflict",
  "POST",
  `/v1/entities/${CH}/sessions/${sessionId}/messages`,
  { prompt: "And the one after that?" },
);

const delivered = await expectOk(
  "clear it once it has been put to the agent host",
  "PATCH",
  `/v1/entities/${CH}/sessions/${sessionId}`,
  { pending_prompt: null, agent_run_id: "run_e2e_0002" },
);
check("nothing outstanding", delivered?.pending_prompt === undefined);

await expectOk("record the second answer", "PATCH", `/v1/entities/${CH}/sessions/${sessionId}`, {
  status: "completed",
  answer: "Booked: debit 6800 Sundry expenses, credit 1020 Bank, CHF 480.",
});

await expectError(
  "a follow-up with no prompt",
  "missing_field",
  "POST",
  `/v1/entities/${CH}/sessions/${sessionId}/messages`,
  {},
);

section("Agent context — entity.md");

const doc0 = await expectOk("read the seeded entity.md", "GET", `/v1/entities/${CH}/entity-doc`);
eq("starts at version 1", doc0?.version, 1);
check("seeded with a skeleton", /## Booking conventions/.test(doc0?.content ?? ""));

const doc1 = await expectOk("append under a heading", "PUT", `/v1/entities/${CH}/entity-doc`, {
  section: "Learnings",
  append:
    "- Zulieferer Meier AG invoices are always tax-inclusive; book with `tax_inclusive: true`.\n" +
    "- Foreign SaaS Ltd is a reverse-charge supplier (MWST-BEZUG), not a normal Vorsteuer one.",
  change_note: "Vendor quirks found while booking Q1.",
});
eq("version incremented", doc1?.version, 2);
check("appended under the right heading", /## Learnings[\s\S]*Zulieferer Meier/.test(doc1?.content ?? ""));
check("existing sections untouched", /## Booking conventions/.test(doc1?.content ?? ""));

const doc2 = await expectOk("append to a heading that does not exist yet", "PUT", `/v1/entities/${CH}/entity-doc`, {
  section: "Payroll",
  append: "- No employees yet; the two founders take dividends.",
});
check("new heading created at the end", /## Payroll\n\n- No employees/.test(doc2?.content ?? ""));
check("earlier learnings survived", /Zulieferer Meier/.test(doc2?.content ?? ""));

await expectError("stale optimistic lock", "conflict", "PUT", `/v1/entities/${CH}/entity-doc`, {
  content: "clobbered",
  expected_version: 1,
});

const versions = await expectOk("version history", "GET", `/v1/entities/${CH}/entity-doc/versions`);
eq("two prior versions kept", versions?.data?.length, 2);

// ------------------------------------------------------- agent ergonomics

section("Agent ergonomics");

const overview = await expectOk("overview", "GET", `/v1/entities/${CH}/overview`);
check("overview surfaces the carry-over status", /Q1 booked through/.test(overview?.status_summary ?? ""));
// The CH entity is left with one thread the client started and nobody has
// answered, so the overview must surface the FIRM's side of the queue — the
// half a to-do list could never express.
check("overview flags open threads", (overview?.attention ?? []).some((a) => /thread/.test(a)));
eq("and counts them by whose move it is", overview?.books_health?.waiting_on_firm, 2);
eq("nothing left with the client", overview?.books_health?.waiting_on_client, 0);
check(
  "next_steps points at the firm's own queue",
  (overview?.next_steps ?? []).some((s) => /waiting_on=firm/.test(s)),
);

const idem = `e2e-${Date.now()}`;
const first = await api("POST", `/v1/entities/${US}/parties`, { name: "Idempotent Co", kind: "customer" }, { idempotencyKey: idem });
const second = await api("POST", `/v1/entities/${US}/parties`, { name: "Idempotent Co", kind: "customer" }, { idempotencyKey: idem });
eq("retry returns the original resource", second.body?.id, first.body?.id);
eq("retry is flagged as a replay", second.headers.get("Idempotency-Replayed"), "true");

const conflict = await api(
  "POST",
  `/v1/entities/${US}/parties`,
  { name: "Different Co", kind: "customer" },
  { idempotencyKey: idem },
);
eq("same key, different body is rejected", conflict.body?.error?.code, "idempotency_conflict");

const unbalanced = await expectError(
  "an unbalanced journal entry",
  "unbalanced_entry",
  "POST",
  `/v1/entities/${US}/journal-entries`,
  {
    date: "2025-04-01",
    lines: [{ account: "6200", debit: 100_000 }, { account: "2400", credit: 90_000 }],
  },
);
eq("the error states the difference", unbalanced?.details?.difference, 10_000);

const typo = await expectError(
  "a misspelled field",
  "invalid_field",
  "POST",
  `/v1/entities/${US}/invoices`,
  { custmer: "Northwind Traders LLC", lines: [{ account: "4000", amount: 1000 }] },
);
check("it suggests the right field name", /customer/.test(typo?.hint ?? ""), typo?.hint);

// A misspelling one level down used to reach storage and come back as a 500
// with the table's validator in the message.
const nestedTypo = await expectError(
  "a misspelled field inside a nested object",
  "invalid_field",
  "PATCH",
  `/v1/entities/${US}`,
  { address: { line1: "500 Terry Francois Blvd", zip: "94158" } },
);
check("it names the nested field", /zip/.test(nestedTypo?.message ?? ""), nestedTypo?.message);
check(
  "it does not leak the storage validator",
  !/validator|does not match the schema/i.test(JSON.stringify(nestedTypo)),
  nestedTypo,
);

const addressed = await expectOk("set an address in snake_case", "PATCH", `/v1/entities/${US}`, {
  address: { line1: "500 Terry Francois Blvd", city: "San Francisco", region: "CA", postal_code: "94158", country: "US" },
});
eq("postal_code round-trips", addressed?.address?.postal_code, "94158");
check(
  "and no camelCase key comes back",
  addressed?.address?.postalCode === undefined,
  addressed?.address,
);

const badAccount = await expectError(
  "an account that does not exist",
  "account_not_found",
  "POST",
  `/v1/entities/${US}/journal-entries`,
  {
    date: "2025-04-01",
    lines: [{ account: "9999", debit: 1000 }, { account: "1010", credit: 1000 }],
  },
);
check("it points at the account list", /accounts/.test(badAccount?.hint ?? ""), badAccount?.hint);

const floatAmount = await expectError(
  "a decimal amount",
  "invalid_field",
  "POST",
  `/v1/entities/${US}/invoices`,
  { customer: "Northwind Traders LLC", lines: [{ account: "4000", amount: 19.99 }] },
);
check("it explains minor units with an example", /19\.99 USD is 1999/.test(floatAmount?.hint ?? ""), floatAmount?.hint);

const wrongSide = await expectError(
  "a purchase tax code on a sales invoice",
  "invalid_field",
  "POST",
  `/v1/entities/${CH}/invoices`,
  {
    customer: "Bergbahnen Davos AG",
    lines: [{ account: "role:sales", amount: 100_000, tax_code: "VST-81-MAT" }],
  },
);
check("it names the right filter to find a valid code", /applies_to=sales/.test(wrongSide?.hint ?? ""), wrongSide?.hint);

const methodErr = await api("DELETE", `/v1/entities/${US}/invoices`);
eq("wrong method returns 405", methodErr.status, 405);
check("405 lists what is allowed", (methodErr.body?.error?.details?.allowed ?? []).includes("POST"));

const notFound = await api("GET", `/v1/entities/${US}/invoces`);
eq("unknown path returns 404", notFound.status, 404);
check(
  "404 suggests real routes",
  (notFound.body?.error?.details?.did_you_mean ?? []).some((s) => /invoices/.test(s)),
);

const crossTenant = await api("GET", `/v1/entities/${US}/invoices`, undefined, { anonymous: false });
check("own entity is readable", crossTenant.status === 200);

// A second organization must not see the first one's books.
const org2 = await api("POST", "/v1/bootstrap", { name: `E2E other ${Date.now()}` }, { anonymous: true });
{
  const saved = apiKey;
  apiKey = org2.body?.api_key;
  const leak = await api("GET", `/v1/entities/${US}`);
  eq("another organization gets 404, not 403", leak.status, 404);
  eq("and cannot tell the entity exists", leak.body?.error?.code, "entity_not_found");
  apiKey = saved;
}

// ------------------------------------------------------------- dimensions

section("Dimensions");

await expectError(
  "tagging a line before any axis exists",
  "not_found",
  "POST",
  `/v1/entities/${US}/journal-entries`,
  {
    date: "2025-04-02",
    lines: [
      { account: "6200", debit: 10_000, dimensions: { cost_center: "eng" } },
      { account: "2400", credit: 10_000 },
    ],
  },
);

const axis = await expectOk("define a cost-centre axis with its values", "POST", `/v1/entities/${US}/dimensions`, {
  key: "cost_center",
  name: "Cost centre",
  values: [
    { code: "eng", name: "Engineering", owner: "Dana" },
    { code: "sales", name: "Sales", owner: "Ravi" },
  ],
});
eq("axis created", axis?.key, "cost_center");
eq("two values created alongside it", axis?.values?.length, 2);
eq("values are closed by default", axis?.allow_ad_hoc_values, false);

const badValue = await expectError(
  "a mistyped cost centre",
  "not_found",
  "POST",
  `/v1/entities/${US}/journal-entries`,
  {
    date: "2025-04-02",
    lines: [
      { account: "6200", debit: 10_000, dimensions: { cost_center: "enginering" } },
      { account: "2400", credit: 10_000 },
    ],
  },
);
check("it lists the values that do exist", (badValue?.details?.valid_values ?? []).includes("eng"), badValue?.hint);

await expectError("an axis that does not exist", "not_found", "POST", `/v1/entities/${US}/journal-entries`, {
  date: "2025-04-02",
  lines: [
    { account: "6200", debit: 10_000, dimensions: { department: "eng" } },
    { account: "2400", credit: 10_000 },
  ],
});

await expectOk("tag a journal entry", "POST", `/v1/entities/${US}/journal-entries`, {
  date: "2025-04-02",
  memo: "Engineering contractor",
  lines: [
    { account: "6100", debit: 300_000, dimensions: { cost_center: "eng" } },
    { account: "2400", credit: 300_000 },
  ],
});
await expectOk("tag another, to a different centre", "POST", `/v1/entities/${US}/journal-entries`, {
  date: "2025-04-03",
  memo: "Conference stand",
  lines: [
    { account: "6000", debit: 100_000, dimensions: { cost_center: "sales" } },
    { account: "2400", credit: 100_000 },
  ],
});
await expectOk("tag an invoice line", "POST", `/v1/entities/${US}/invoices`, {
  customer: "Northwind Traders LLC",
  issue_date: "2025-04-05",
  lines: [{ account: "4100", amount: 800_000, tax_code: "NON-TAXABLE", dimensions: { cost_center: "eng" } }],
});
// Left deliberately untagged, so the Unallocated column has something in it.
await expectOk("leave one entry untagged", "POST", `/v1/entities/${US}/journal-entries`, {
  date: "2025-04-06",
  memo: "Office rent — not allocated",
  lines: [
    { account: "6350", debit: 50_000 },
    { account: "2400", credit: 50_000 },
  ],
});

const dims = await expectOk("list dimensions with coverage", "GET", `/v1/entities/${US}/dimensions?period=2025-Q2`);
const cc = (dims?.data ?? []).find((a) => a.key === "cost_center");
eq("coverage is measured", typeof cc?.coverage?.percent_of_movement, "number");
check("coverage is short of 100% because one entry is untagged", cc.coverage.percent_of_movement < 100, cc?.coverage);

const dimPnl = await expectOk(
  "dimensional P&L",
  "GET",
  `/v1/entities/${US}/reports/dimension-pnl?axis=cost_center&period=2025-Q2`,
);
const cols = (dimPnl?.columns ?? []).map((c) => c.code);
check("has a column per value", cols.includes("eng") && cols.includes("sales"), cols);
check("and an Unallocated column", cols.includes("__unallocated"), cols);
eq("owner carried through", dimPnl?.columns?.find((c) => c.code === "eng")?.owner, "Dana");
eq("engineering revenue", dimPnl?.totals?.revenue?.eng, 800_000);
eq("engineering expenses", dimPnl?.totals?.expenses?.eng, 300_000);
eq("sales expenses", dimPnl?.totals?.expenses?.sales, 100_000);
eq("unallocated expenses", dimPnl?.totals?.expenses?.__unallocated, 50_000);
eq("engineering net", dimPnl?.totals?.net?.eng, 500_000);

// The property that makes the report trustworthy: it ties back to the P&L.
const q2Pnl = await expectOk("plain P&L for the same period", "GET", `/v1/entities/${US}/reports/income-statement?period=2025-Q2`);
const q2Net = q2Pnl?.net_profit;
eq("dimensional columns sum to the entity result", dimPnl?.totals?.entity_net, q2Net);
check(
  "and it says where the untagged movement is",
  /__unallocated/.test(dimPnl?.allocation?.hint ?? ""),
  dimPnl?.allocation?.hint,
);

const sliced = await expectOk(
  "slice the P&L to one cost centre",
  "GET",
  `/v1/entities/${US}/reports/income-statement?period=2025-Q2&dimension=cost_center:eng`,
);
eq("sliced revenue", sliced?.sections?.find((s) => s.key === "revenue")?.total, 800_000);

const unalloc = await expectOk(
  "find the untagged lines",
  "GET",
  `/v1/entities/${US}/reports/general-ledger?period=2025-Q2&dimension=cost_center:__unallocated`,
);
check("the untagged rent shows up", (unalloc?.rows ?? []).some((r) => r.account_code === "6350"));
check("the tagged contractor does not", !(unalloc?.rows ?? []).some((r) => r.account_code === "6100"));

await expectError("a malformed dimension filter", "invalid_field", "GET", `/v1/entities/${US}/reports/general-ledger?dimension=cost_center`);

const adHoc = await expectOk("an open-ended axis", "POST", `/v1/entities/${US}/dimensions`, {
  key: "project",
  name: "Project",
  allow_ad_hoc_values: true,
});
eq("declared open-ended", adHoc?.allow_ad_hoc_values, true);
await expectOk("which accepts an unregistered value", "POST", `/v1/entities/${US}/journal-entries`, {
  date: "2025-04-08",
  lines: [
    { account: "6100", debit: 20_000, dimensions: { project: "atlas" } },
    { account: "2400", credit: 20_000 },
  ],
});
await expectError("but the closed axis still rejects one", "not_found", "POST", `/v1/entities/${US}/journal-entries`, {
  date: "2025-04-08",
  lines: [
    { account: "6100", debit: 20_000, dimensions: { cost_center: "atlas" } },
    { account: "2400", credit: 20_000 },
  ],
});

await expectError("reserving __unallocated", "invalid_field", "POST", `/v1/entities/${US}/dimensions/cost_center/values`, {
  code: "__unallocated",
  name: "Nope",
});

// Coverage is measured over the year the books are in, not the year the clock
// is in. These books are 2025 and the wall clock is not, so defaulting to
// "this year" reported every axis at zero tagged lines out of zero — which
// reads as "nobody tagged anything", the exact failure this number exists to
// surface, and there was nothing in the response to tell the two apart.
const axes = await expectOk("dimensions with no period", "GET", `/v1/entities/${US}/dimensions`);
eq("the window is the year with the postings", axes?.coverage_period?.label, "2025");
check("and it says it chose that itself", axes?.coverage_period?.defaulted === true);
const ccCoverage = (axes?.data ?? []).find((a) => a.key === "cost_center")?.coverage;
check("so coverage is measured against real lines", (ccCoverage?.total_pnl_lines ?? 0) > 0, ccCoverage);
check("and a real percentage comes back", typeof ccCoverage?.percent_of_movement === "number", ccCoverage);

const axesExplicit = await expectOk("an explicit period is honoured as given", "GET", `/v1/entities/${US}/dimensions?period=2026`);
eq("even when it is empty", axesExplicit?.coverage_period?.label, "2026");
check("and says the caller chose it", axesExplicit?.coverage_period?.defaulted === false);

// --------------------------------------------------------------- documents

section("Documents — real files");

// A tiny but genuine PDF, so the round-trip is over real bytes.
const PDF = Buffer.from(
  "JVBERi0xLjQKMSAwIG9iago8PC9UeXBlL0NhdGFsb2cvUGFnZXMgMiAwIFI+PgplbmRvYmoKMiAwIG9iago8" +
    "PC9UeXBlL1BhZ2VzL0tpZHNbMyAwIFJdL0NvdW50IDE+PgplbmRvYmoKMyAwIG9iago8PC9UeXBlL1BhZ2Uv" +
    "UGFyZW50IDIgMCBSL01lZGlhQm94WzAgMCA5OSA5OV0+PgplbmRvYmoKdHJhaWxlcgo8PC9Sb290IDEgMCBS" +
    "Pj4K",
  "base64",
);

// 1. raw bytes with metadata in the query string — what curl does
const rawUpload = await fetch(
  `${BASE}/v1/entities/${US}/documents/upload?name=vendor-2291.pdf&kind=bill&external_id=vendor-2291`,
  {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/pdf" },
    body: PDF,
  },
);
const rawDoc = await rawUpload.json();
check("upload raw bytes", rawUpload.status < 400, rawDoc?.error);
eq("stores the content", rawDoc?.has_content, true);
eq("records the size", rawDoc?.size, PDF.length);
eq("infers the mime type from the header", rawDoc?.mime_type, "application/pdf");

const fetched = await fetch(`${BASE}/v1/entities/${US}/documents/${rawDoc?.id}/content`, {
  headers: { Authorization: `Bearer ${apiKey}` },
});
const roundTripped = Buffer.from(await fetched.arrayBuffer());
eq("download returns the file", fetched.status, 200);
eq("content type preserved", fetched.headers.get("Content-Type"), "application/pdf");
check("filename offered for download", /vendor-2291\.pdf/.test(fetched.headers.get("Content-Disposition") ?? ""));
check("bytes survive the round trip exactly", roundTripped.equals(PDF), `${roundTripped.length} vs ${PDF.length}`);

// 2. base64 in JSON — what a tool-calling agent can actually produce
const b64Doc = await expectOk("upload as base64 JSON", "POST", `/v1/entities/${US}/documents/upload`, {
  name: "receipt-april.pdf",
  mime_type: "application/pdf",
  kind: "receipt",
  content_base64: PDF.toString("base64"),
});
eq("same size either way", b64Doc?.size, PDF.length);

await expectError("an upload with no content field", "missing_field", "POST", `/v1/entities/${US}/documents/upload`, {
  name: "empty.pdf",
  content_base64: "",
});
{
  const empty = await fetch(`${BASE}/v1/entities/${US}/documents/upload?name=empty.pdf`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/pdf" },
    body: Buffer.alloc(0),
  });
  eq("a zero-byte upload is rejected", (await empty.json())?.error?.code, "invalid_request");
}
{
  const noName = await fetch(`${BASE}/v1/entities/${US}/documents/upload`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/pdf" },
    body: PDF,
  });
  const err = (await noName.json())?.error;
  eq("an upload with no filename is rejected", err?.code, "missing_field");
  check("and it says where to put the name", /query string/.test(err?.hint ?? ""), err?.hint);
}

// 3. attach on create — evidence and entry in one call
const billWithDoc = await expectOk("record a bill with its PDF attached", "POST", `/v1/entities/${US}/bills`, {
  vendor: "Bay Area Components",
  issue_date: "2025-04-10",
  lines: [{ account: "5000", amount: 250_000 }],
  documents: [rawDoc?.id],
});
eq("document attached", billWithDoc?.documents?.length, 1);
eq("and it points at the bill", billWithDoc?.documents?.[0]?.linked?.id, billWithDoc?.id);

const reread = await expectOk("re-read the bill", "GET", `/v1/entities/${US}/bills/${billWithDoc?.id}`);
eq("attachment comes back with it", reread?.documents?.[0]?.id, rawDoc?.id);

const byLink = await expectOk(
  "find documents by what they evidence",
  "GET",
  `/v1/entities/${US}/documents?linked_type=bill&linked_id=${billWithDoc?.id}`,
);
eq("one document on that bill", byLink?.data?.length, 1);

await expectError("attaching to a transaction that does not exist", "not_found", "POST", `/v1/entities/${US}/documents`, {
  name: "orphan.pdf",
  linked_type: "bill",
  linked_id: "bill_doesnotexist0000",
});
await expectError("attaching to a type that cannot hold documents", "invalid_field", "POST", `/v1/entities/${US}/documents`, {
  name: "orphan.pdf",
  linked_type: "unicorn",
  linked_id: "x",
});

// 4. pointer-only registration still works
const pointer = await expectOk("register a document held elsewhere", "POST", `/v1/entities/${US}/documents`, {
  name: "statement-march.csv",
  external_id: "s3://bank-exports/march.csv",
  kind: "statement",
});
eq("no content stored", pointer?.has_content, false);
await expectError(
  "downloading one that has no content",
  "not_found",
  "GET",
  `/v1/entities/${US}/documents/${pointer?.id}/content`,
);
await expectError("re-registering the same external id", "conflict", "POST", `/v1/entities/${US}/documents`, {
  name: "statement-march.csv",
  external_id: "s3://bank-exports/march.csv",
});

// 5. metadata edits and deletion
const patched = await expectOk("rename and annotate", "PATCH", `/v1/entities/${US}/documents/${b64Doc?.id}`, {
  name: "receipt-april-2025.pdf",
  notes: "Client confirmed this was the team offsite, not travel.",
});
eq("renamed", patched?.name, "receipt-april-2025.pdf");

const softDeleted = await expectOk("soft-delete it", "DELETE", `/v1/entities/${US}/documents/${b64Doc?.id}`);
eq("marked deleted", softDeleted?.deleted, true);
eq("but not purged", softDeleted?.purged, false);
const afterDelete = await expectOk("it leaves the listing", "GET", `/v1/entities/${US}/documents`);
check("gone from the default list", !(afterDelete?.data ?? []).some((d) => d.id === b64Doc?.id));
const stillDownloadable = await fetch(`${BASE}/v1/entities/${US}/documents/${b64Doc?.id}/content`, {
  headers: { Authorization: `Bearer ${apiKey}` },
});
eq("the file itself is retained", stillDownloadable.status, 200);

const purged = await expectOk("purge it for real", "DELETE", `/v1/entities/${US}/documents/${b64Doc?.id}?purge=true`);
eq("purged", purged?.purged, true);
check("the storage id never reaches the client", !("__storageToDelete" in (purged ?? {})));
const afterPurge = await fetch(`${BASE}/v1/entities/${US}/documents/${b64Doc?.id}/content`, {
  headers: { Authorization: `Bearer ${apiKey}` },
});
eq("the content is gone", afterPurge.status, 404);
const auditAfterPurge = await expectOk("audit trail survives the purge", "GET", `/v1/entities/${US}/audit-log?action=document.purge`);
check("the purge itself is recorded", (auditAfterPurge?.data?.length ?? 0) > 0);

// 6. a caller must not be able to point a document at someone else's file
const forged = await expectOk("forged storage_id is ignored", "POST", `/v1/entities/${US}/documents`, {
  name: "forged.pdf",
  storage_id: "kg2abcdefghijklmnopqrstuvwxyz",
});
eq("no content attached", forged?.has_content, false);


section("Audit trail");
const audit = await expectOk("audit log", "GET", `/v1/entities/${CH}/audit-log?limit=200`);
check("every change was recorded", (audit?.data?.length ?? 0) > 10);
check("entries name the API key that made them", /\(key_/.test(audit?.data?.[0]?.actor ?? ""));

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
