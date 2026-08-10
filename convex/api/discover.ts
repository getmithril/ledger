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
      // Whether this reads or writes, which is NOT the same question as whether
      // the method is GET. `GET .../credentials/{id}/secret` is a mutation: it
      // stamps `last_used_at` and writes an audit row. A client deciding what is
      // safe to run without asking, from the method alone, would mark the one
      // call that reveals a client's token as a harmless read.
      kind: r.kind,
      query_params: r.params,
      body: r.body,
      hint: r.hint,
      // Bytes rather than JSON, in one direction or the other. A caller needs to
      // know before it tries to parse the response.
      binary: r.binary,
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
      "Start the UI — see `human_interface` below. Setting Ledger up for someone is not finished without it.",
    ],
    // Setup instructions, in the API, because this endpoint is the one thing
    // every caller reads. A README can be stale in a search index, and a
    // convention file is only read by some harnesses; a caller holding this
    // response has already fetched it. Agents asked to "set Ledger up" have
    // stopped at a working API more than once, which is two thirds of an
    // install that looks like all of it.
    human_interface: {
      what:
        "A web UI ships with Ledger, in `web/`. It reads this same public API and nothing else — no " +
        "shared database, no private endpoints — so everything on screen is a call you could make here.",
      why:
        "Whoever these books belong to does not read HTTP. If you are an agent setting Ledger up for " +
        "someone, or keeping books on their behalf, they need this running to see what you did — and " +
        "the address it is served on belongs in whatever you hand back.",
      from_a_checkout:
        "`npm run setup` in a Ledger checkout does the whole install: starts the backend, creates an " +
        "organization, writes the key where the UI reads it, and starts the UI. It has finished when it " +
        "prints an API address and a Books address.",
      against_this_deployment:
        "For a deployment already running — this one — the UI needs two variables and no database of its " +
        "own: `LEDGER_URL` is the base URL you are calling now without the `/v1`, and `LEDGER_API_KEY` is " +
        "your key. Put both in `web/.env.local`, then `npm run dev` in `web/`.",
      get_the_url_right:
        "LEDGER_URL is the deployment's CONVEX_SITE_URL and not its CONVEX_URL. Both are written to the " +
        "Ledger's .env.local and both are printed when it starts, they differ by one port locally (3211 " +
        "rather than 3210) and by .convex.site rather than .convex.cloud on Convex's hosting, and only " +
        "one of them serves /v1. The other answers every request with an empty 404. The URL that returned " +
        "this document is the right one.",
      caution:
        "That mode has no authentication and cannot have any — there are no accounts, so anyone who can " +
        "open the page can read the books. Keep it on loopback or a private network. For a team, `web/` " +
        "runs a second shape with accounts; see web/README.md.",
      docs: "https://github.com/getmithril/ledger#run-it-yourself",
    },
  };
}

export async function health(_ctx: ReadCtx, _input: OpInput) {
  return {
    object: "health",
    status: "ok",
    service: "ledger",
    version: "0.1.0",
    // Not a constant, however much it looks like one. Ledger is built to be run
    // by whoever owns the books — on a laptop, on a host they picked, or on the
    // deployment we operate — and the engine cannot see which of those it is.
    // Naming one region here told every self-hosted deployment's caller that
    // its data sat in Ireland, which for a local one is both wrong and the kind
    // of wrong somebody repeats to an auditor.
    data_residency:
      "Wherever this deployment runs — Ledger is self-hosted by design and the engine cannot report " +
      "its own region. A local deployment keeps its data in `.convex/` in the checkout. The deployment " +
      "operated by getmithril runs in the EU (Convex eu-west-1, Ireland).",
  };
}
