# Contributing to Ledger

Thanks for taking the time. Ledger is a double-entry bookkeeping engine, which
means a bug here is not a rendering glitch — it is someone's books being wrong.
The conventions below exist for that reason.

## Getting set up

You need Node 20+. No account, and nothing to provision.

```bash
git clone https://github.com/getmithril/ledger.git
cd ledger
npm install
npx convex dev          # "Start without an account", writes .env.local
```

(`npm run dev` from the root starts the engine, the UI and — in the accounts
shape — the web app's own backend, in one terminal. Use it when a change spans
both halves; the two commands below are enough for the API alone.)

That runs the Convex backend locally as a child of `npx convex dev` and writes
`CONVEX_DEPLOYMENT` (`anonymous:…`), `CONVEX_URL` and `CONVEX_SITE_URL` into
`.env.local` — loopback URLs on ports chosen from whatever is free. See
[`.env.example`](.env.example) for what those mean. Leave it running: it hot
pushes on save, and the backend stops when it does.

In a second terminal:

```bash
npm run typecheck       # tsc --noEmit
npm test                # unit tests over the pure layers, no deployment needed
npm run e2e             # full US + Swiss cycles against your dev deployment
```

`npm test` runs in an edge-runtime VM and needs no deployment, so it is what CI
runs. `npm run e2e` talks to real HTTP and needs `npx convex dev` to have pushed
at least once.

## Ground rules for this codebase

**Every report is computed from journal lines, never from documents.** If you
find yourself summing invoice totals to produce a number in a financial
statement, that is the bug. Post to the ledger and read the ledger back.

**Nothing country-specific outside `convex/jurisdictions/`.** No file elsewhere
in the tree should branch on a country code. If you need a country to behave
differently, the difference belongs in the pack interface
(`convex/jurisdictions/types.ts`), not in an `if (jurisdiction === "CH")`.

**Nothing is a float.** Amounts are integers in minor units, tax rates are basis
points, FX rates are integers scaled by 1e8. A decimal is rejected, not rounded.
If you introduce a `number` that could carry a fraction, it is wrong.

**Nothing is deleted.** Corrections post reversing entries; the original stays,
with an audit row naming the key that did it.

**Errors are the documentation.** A new failure path needs a stable `code`, a
plain-language `message`, a `hint` saying what to do instead, and the `field`
that was wrong. See `convex/lib/errors.ts`. An error that only says what went
wrong, and not what to do next, will get review comments.

**The route table is the source of truth.** `convex/api/routes.ts` drives both
routing and `GET /v1/discover`. Adding an endpoint means adding it there and
registering the implementation in `convex/api/registry.ts` — a unit test fails
if the two drift apart.

## Adding a jurisdiction

This is the most useful contribution and the most self-contained. A pack lives
in `convex/jurisdictions/<code>.ts` and supplies:

- a chart of accounts, each account tagged with an `AccountRole` so that
  `"role:accounts_receivable"` resolves correctly regardless of local numbering
- tax codes, with the country's treatment of input tax (a cost, as in the US, or
  a recoverable asset, as in CH)
- a function laying a `TaxAggregate` out as that country's return form
- report labels and booking guidance

Register it in the `PACKS` map in `convex/jurisdictions/index.ts`, add unit tests
covering the arithmetic and any identifier check digits, and extend
`scripts/e2e.mjs` with a full cycle for it. Use `convex/jurisdictions/ch.ts` as
the reference — US and CH were deliberately chosen to disagree on nearly
everything, so if your pack fits between them it fits.

**Please open an issue first for a new jurisdiction.** Getting the tax treatment
right matters more than getting it merged fast, and it helps to agree on the
form layout before you write it.

## Pull requests

- Branch off `main`, one concern per PR.
- `npm run typecheck && npm test` must pass. CI runs both.
- New behaviour needs a test. Accounting behaviour needs an assertion on the
  **journal entry produced**, not on the document that produced it.
- Match the surrounding style: no formatter is enforced, so read the neighbours.
- Describe the accounting reasoning in the PR body if the change touches
  posting, tax, or FX. "What debits what, and why" saves a review round trip.

## Reporting bugs

Open an issue with the request, the response, and what you expected. If it is a
posting bug, include the journal entry that came back — every write returns one.

For anything with a security impact, do **not** open a public issue. See
[SECURITY.md](SECURITY.md).

## Licence

By contributing, you agree that your contributions are licensed under the
[GNU Affero General Public License v3.0](LICENSE), the same licence that covers
the project.
