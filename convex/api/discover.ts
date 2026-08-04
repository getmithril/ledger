// GET /v1/discover — the API describing itself.
//
// Written for a caller with no documentation and no prior knowledge: the
// conventions that apply everywhere, then every endpoint grouped by what it is
// for. An agent that fetches this once has enough to drive the whole surface,
// and it is the same structure an MCP tool list needs, so the MCP server will
// be generated from it rather than written twice.

import { ROUTES } from "./routes";
import type { ReadCtx } from "../model/context";
import type { OpInput } from "../ops/types";

export async function discover(_ctx: ReadCtx, _input: OpInput) {
  const groups = new Map<string, unknown[]>();
  for (const r of ROUTES) {
    const list = groups.get(r.group) ?? [];
    list.push({
      method: r.method,
      path: r.path,
      summary: r.summary,
      scope: r.scope,
      query_params: r.params,
      body: r.body,
      hint: r.hint,
    });
    groups.set(r.group, list);
  }

  return {
    object: "discovery",
    name: "Ledger",
    description:
      "Double-entry bookkeeping as an API, built to be driven by an agent. Full general ledger, " +
      "invoicing, bills, payments, bank reconciliation, reports and jurisdiction-aware tax returns.",
    version: "0.1.0",
    base_url: "/v1",
    authentication: {
      scheme: "Bearer",
      header: "Authorization: Bearer lk_live_…",
      obtain: "POST /v1/bootstrap creates an organization and returns a key.",
      scopes: {
        read: "Every GET.",
        write: "Create and modify. Implies read.",
        admin: "Key management and reopening closed periods.",
      },
    },
    conventions: {
      amounts:
        "Integers in the currency's minor units, always. 1 234.56 USD is 123456; 10.00 CHF is 1000. " +
        "Never send decimals — a float amount is rejected rather than rounded.",
      tax_rates:
        "Parts per million. 8.1% is 81000, 8.625% is 86250, 0% is 0. Basis points are still accepted " +
        "as `rate_bp` for the rates they can express, but US combined sales tax carries three decimals " +
        "and they cannot hold it.",
      tax_only_lines:
        "A line with `amount: 0` and an explicit `tax_amount` books tax with no net behind it — the " +
        "shape a customs import-VAT assessment takes, where the goods are already on the books from " +
        "the supplier invoice and the authority is charging the tax separately. The tax code decides " +
        "which box of the return it lands in, so the amount reaches the return instead of only the " +
        "balance sheet.",
      fx_rates: "Integers scaled by 100000000. A rate of 0.9312 is 93120000.",
      dates: "Calendar dates as YYYY-MM-DD. Not timestamps, not locale formats.",
      periods:
        'Period expressions are accepted wherever a range is: "2025-03", "2025-Q1", "2025", or ' +
        "today, this_month, last_month, this_quarter, last_quarter, this_year, last_year, ytd, all_time. " +
        "Explicit `from`/`to` also work.",
      account_references:
        'Accounts can be addressed four ways: by id ("acc_…"), by code ("1100"), by exact name, or by ' +
        'neutral role ("role:accounts_receivable"). The role form is portable across jurisdictions — ' +
        "the same call works on a US and a Swiss chart of accounts.",
      signed_amounts:
        "Journal lines use one signed `amount`: positive is a debit, negative is a credit. " +
        "`debit`/`credit` are accepted on input and always returned alongside.",
      idempotency:
        "Send `Idempotency-Key: <your-id>` on any write. A retry with the same key returns the original " +
        "response instead of acting twice. Most creates also accept `external_id` for the same purpose.",
      dry_run:
        "Add `?dry_run=true` to any write. It runs the full operation — validation, tax computation, " +
        "posting, balance checks — and returns exactly what would have been created, then rolls back.",
      pagination: "`limit` and `cursor`; the response carries `page.next_cursor` and `page.has_more`.",
      errors:
        "Failures return { error: { code, message, hint, field, details } }. `code` is stable and " +
        "machine-matchable; `hint` says what to do instead.",
    },
    principles: [
      "Reports are computed from journal lines only, so a trial balance can never disagree with the ledger.",
      "Nothing is deleted. Voiding posts a reversing entry and leaves the original in place.",
      "Every write that touches the ledger returns the journal entry it produced, so you can see the accounting effect without a second call.",
      "Jurisdiction rules live in packs. The engine has no country-specific branches.",
    ],
    endpoints: Object.fromEntries(groups),
    jurisdictions: {
      supported: ["US", "CH"],
      detail: "GET /v1/jurisdictions/{code}",
    },
    start_here: [
      "POST /v1/bootstrap — get an API key",
      "GET /v1/jurisdictions/CH — see what a country pack contains",
      "POST /v1/entities — open a set of books",
      "GET /v1/entities/{entity}/overview — where things stand",
      "GET /v1/entities/{entity}/status — the carry-over briefing from the last session",
    ],
  };
}

export async function health(_ctx: ReadCtx, _input: OpInput) {
  return {
    object: "health",
    status: "ok",
    service: "ledger",
    version: "0.1.0",
    data_residency: "EU (Convex eu-west-1, Ireland)",
  };
}
