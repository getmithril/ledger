# Ledger

Double-entry bookkeeping as an API, built to be driven by an agent rather than
clicked through by a person. QuickBooks' surface area — chart of accounts,
invoices, bills, payments, credit notes, expenses, bank reconciliation,
financial statements, tax returns — with the conventions chosen for a caller
that reads the error message instead of the docs site.

Runs on [Convex](https://convex.dev). Apache-2.0 — run it yourself, or use the
hosted deployment in the EU (`eu-west-1`, Ireland).

[![CI](https://github.com/OWNER/ledger/actions/workflows/ci.yml/badge.svg)](https://github.com/OWNER/ledger/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

## Run it yourself

You need Node 20+ and a free Convex account. Nothing else — no database to
provision, no container to run.

```bash
git clone https://github.com/OWNER/ledger.git
cd ledger
npm install
npx convex dev            # provisions a deployment, writes .env.local
```

`npx convex dev` prints your deployment's HTTP endpoint and leaves a watcher
running that pushes on save. That endpoint is your API base URL:

```bash
export LEDGER=$(grep CONVEX_SITE_URL .env.local | cut -d= -f2)
curl $LEDGER/v1/discover
```

`/v1/discover` needs no key and describes the entire API — that is the intended
first call, for you and for an agent.

To deploy to production, `npx convex deploy`. Pick your region when you create
the Convex project; the hosted Ledger runs in Ireland, but nothing in the code
assumes that. See [`.env.example`](.env.example) for what the environment
variables mean.

```bash
npm test                  # unit tests over the pure layers, no deployment needed
npm run e2e               # full US + Swiss bookkeeping cycles over real HTTP
npm run typecheck
```

## Getting an API key

```bash
curl -X POST $LEDGER/v1/bootstrap -H 'Content-Type: application/json' \
  -d '{"name":"My accounting firm"}'
```

Returns an organization and its first key. Send it as
`Authorization: Bearer lk_live_…` on everything else. `GET /v1/discover` needs
no key and describes the entire API — that is the intended first call.

## The shape of it

An **organization** owns many **entities**. An entity is one set of books: one
jurisdiction, one functional currency, one chart of accounts, one fiscal
calendar. Creating one seeds the jurisdiction's chart of accounts and tax
codes, so the very next call can be `POST /invoices`.

```bash
curl -X POST $LEDGER/v1/entities -H "Authorization: Bearer $KEY" \
  -H 'Content-Type: application/json' \
  -d '{"name":"Alpenwerk GmbH","jurisdiction":"CH","subdivision":"ZH","tax_id":"CHE-123.456.788 MWST"}'
```

Underneath every document is one ledger. Invoices, bills, payments, expenses,
bank categorizations and manual journals all post through a single function,
and **every report is computed from journal lines only** — never from the
documents that produced them. That is what makes the trial balance provably tie
out regardless of which endpoint wrote the entry.

## What makes it agent-friendly

**Errors are the documentation.** Every failure carries a stable `code`, a
plain-language `message`, a `hint` saying what to do instead, and the exact
`field` that was wrong. An unbalanced entry returns the debit total, the credit
total and the difference. A misspelled field name returns the field you
probably meant.

**Accounts are addressable by role.** `"role:accounts_receivable"` resolves to
1200 on a US chart and 1100 on a Swiss one, so the same posting code works in
both. Codes, ids and exact names work too. Ambiguity is an error, never a guess.

**Dry runs are real.** `?dry_run=true` on any write runs the entire operation —
resolution, tax computation, posting, balance validation — then rolls the
transaction back and returns exactly what would have been created.

**Retries are safe.** `Idempotency-Key` is evaluated inside the same
transaction as the write, so a timed-out request that gets retried returns the
original response instead of booking twice. Most creates also accept an
`external_id` for the same purpose.

**Nothing is a float.** Amounts are integers in minor units (`123456` is
1 234.56), tax rates are basis points (`810` is 8.1%), FX rates are integers
scaled by 1e8. A decimal amount is rejected, not rounded.

**Periods are natural.** `2025-03`, `2025-Q1`, `2025`, `this_month`,
`last_quarter`, `ytd`, or explicit `from`/`to`.

**Every write shows its accounting effect.** Creating an invoice returns the
journal entry it posted, so there is no second call to find out what happened.

**Nothing is deleted.** Voiding posts a reversing entry and leaves the original
in place, with an audit row naming the key that did it.

## Jurisdictions

Everything country-specific lives in `convex/jurisdictions/`. Nothing else in
the codebase branches on a country code.

|                     | United States                        | Switzerland                              |
| ------------------- | ------------------------------------ | ---------------------------------------- |
| Indirect tax        | Sales tax (single-stage)             | MWST / VAT                               |
| Tax paid on inputs  | **A cost** — folded into the expense | **An asset** — recoverable (1170 / 1171) |
| Chart of accounts   | US SMB, revenue in the 4000s         | KMU-Kontenrahmen, revenue in the 3000s   |
| Return              | Sales & use tax summary              | MWST-Abrechnung, numbered ESTV boxes     |
| Tax id              | EIN                                  | UID, with check digit validated          |
| Reverse charge      | —                                    | Bezugsteuer, owed and reclaimed at once  |

Those two disagree on nearly everything a bookkeeping engine could accidentally
hard-code, which is why Switzerland is the second pack: if both work off one set
of code paths, a third country is a data exercise. A pack supplies a chart of
accounts, tax codes, and a function that lays an aggregate out as that country's
form. `GET /v1/jurisdictions/CH` returns the whole pack, including booking
guidance.

## Agent working memory

Three endpoints hold no accounting data and are what make the rest usable by
something that forgets everything between runs.

`GET|PUT /v1/entities/{entity}/status` — the carry-over briefing and the list of
what the client still owes you, written together in one call. They are always
written together because the reason a to-do opened is the reason the work
stopped, and splitting them produces sessions that update one and not the other.
To-dos are **client-facing only**; your own next steps belong in the summary.

```json
PUT /v1/entities/ent_x/status
{
  "summary": "Q1 booked through 2025-03-31. MWST return computed but not filed — waiting on the March statement.",
  "todos": [{ "description": "Bitte den Kontoauszug März 2025 senden.", "category": "document", "priority": "high" }],
  "resolve": ["todo_abc"]
}
```

A to-do without an `id` is created; one with an `id` is patched. Nothing is
removed implicitly — dropping a client's outstanding request by accident is the
failure mode that matters, so `replace_todos: true` has to be asked for.

`GET|PUT /v1/entities/{entity}/entity-doc` — `entity.md`, the durable narrative
context and accumulated learnings about the company. Replace it, append to it,
or append under a named heading (`{"section": "Learnings", "append": "- …"}`),
which is how it grows without a whole-file rewrite erasing what was there.
Every prior version is kept.

`GET /v1/entities/{entity}/overview` — where the books stand, what needs
attention, and the carry-over summary. The cheapest first call of a session.

## Testing

`npm test` — 37 unit tests over the arithmetic and the jurisdiction packs:
rounding conventions, tax extraction round-trips, period parsing across year
boundaries, UID check digits, MWST box layout, route matching, and a check that
the route table and the op registry cannot drift apart.

`npm run e2e` — 197 assertions against a live deployment, running a complete US
cycle and a complete Swiss cycle. It asserts on **the journal entries produced**,
not on the documents that produced them: that a Swiss bill debits recoverable
input tax to 1170 while the equivalent US bill capitalizes it into cost of
goods sold is checked line by line, as is the fact that both trial balances
still net to zero afterwards.

## Layout

```
convex/
  schema.ts            all tables; every index leads with entityId
  http.ts              one catch-all handler under /v1
  dispatch.ts          idempotency, dry runs, structured errors across the boundary
  api/routes.ts        the route table — drives routing AND /v1/discover
  api/registry.ts      op name → implementation
  jurisdictions/       US and CH packs behind one interface
  lib/                 money, dates, errors, ids, request parsing
  model/               posting engine, reference resolution, serializers
  ops/                 the operations themselves
scripts/e2e.mjs        live end-to-end suite
```

## Not built yet

- **MCP server.** The route table already carries the summaries, parameters and
  hints an MCP tool list needs, so it will be generated from `/v1/discover`
  rather than written a second time.
- **Binary attachments.** `POST /documents` records evidence metadata and its
  link to a transaction; the file bytes are not stored.
- **Inventory, payroll, fixed-asset schedules.** The accounts and roles exist;
  the automation does not.
- **FX revaluation at period end.** Rates are applied at transaction date;
  open-balance revaluation is not yet posted.

## Contributing

Adding a jurisdiction is the most useful and most self-contained contribution —
everything country-specific lives in one directory behind one interface. See
[CONTRIBUTING.md](CONTRIBUTING.md) for the setup, the conventions this codebase
holds to, and what a jurisdiction pack has to supply. Please open an issue before
writing one, so the tax treatment can be agreed before the code is.

Security issues go to [SECURITY.md](SECURITY.md), not the public tracker.
Everyone participating is expected to follow the
[Code of Conduct](CODE_OF_CONDUCT.md).

## Licence

[Apache License 2.0](LICENSE). You may use, modify, self-host and redistribute
Ledger, including commercially. The licence includes an express patent grant.

Ledger is bookkeeping software, not accounting advice. The jurisdiction packs
encode our reading of each country's rules and are provided **as is, without
warranty** — verify your filings before you file them.
