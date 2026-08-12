# Ledger

[![Watch the video](docs/media/mithril-video-poster.jpg)](https://5ty7euqoni.ufs.sh/f/sASPXfIHzDIbJDi1pIGrlBzgO3cSNAYnKTj7de1fUpvxk5ao)

**[Watch the video](https://5ty7euqoni.ufs.sh/f/sASPXfIHzDIbJDi1pIGrlBzgO3cSNAYnKTj7de1fUpvxk5ao)** —
27 seconds, with sound. It is about the paperwork rather than the API, and
nothing in it is required reading before the rest of this page.

Double-entry bookkeeping as an API, built to be driven by an agent rather than
clicked through by a person. QuickBooks' surface area — chart of accounts,
invoices, bills, payments, credit notes, expenses, bank reconciliation,
financial statements, tax returns — with the conventions chosen for a caller
that reads the error message instead of the docs site.

Runs on [Convex](https://convex.dev). AGPL-3.0 — run it yourself, on your own
machine, with no account anywhere and nothing leaving the laptop. That is the
path documented below and it takes about a minute. If you would rather not run
it at all, the deployment we operate is in the EU (`eu-west-1`, Ireland) and is
not open to the public yet — write to us.

[![CI](https://github.com/getmithril/ledger/actions/workflows/ci.yml/badge.svg)](https://github.com/getmithril/ledger/actions/workflows/ci.yml)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)

## Run it yourself

You need Node 20+. Nothing else — no account, no signup, no database to
provision, no container to run.

Three steps — **start the engine, get a key, open the UI** — and one command that
does all three:

```bash
git clone https://github.com/getmithril/ledger.git
cd ledger
npm run setup
```

It runs the backend on your machine, creates an organization, writes the key
into `web/.env.local`, starts the UI, and prints both addresses once they
answer. Ctrl-C stops them together. It refuses rather than overwrites: a
checkout that already has a deployment, or a `web/` already pointed somewhere,
keeps what it has.

The install is not finished until that third step. An engine with no screen is
something only an agent can read, and if you are an agent setting this up for
somebody, they are the one who will need to look.

The rest of this section is those same three steps by hand — what `npm run
setup` is doing, and what to follow if you want only the API.

### 1. Start the engine

```bash
git clone https://github.com/getmithril/ledger.git
cd ledger
npm install
npx convex dev            # pick "Start without an account (run Convex locally)"
```

That runs the Convex backend as a process on your machine, keeps its data in
`.convex/` next to the checkout, and writes the two URLs it chose into
`.env.local`. An agent installing this without a TTY gets the local backend by
default; `CONVEX_AGENT_MODE=anonymous` makes it explicit. Both only decide the
**first** run — once `.env.local` names a deployment, that deployment is used.

The HTTP endpoint is your API base URL. Its port is picked at startup from
whatever is free, so read it rather than assuming it:

```bash
export LEDGER=$(grep CONVEX_SITE_URL .env.local | cut -d= -f2)
curl $LEDGER/v1/discover
```

`/v1/discover` needs no key and describes the entire API — that is the intended
first call, for you and for an agent. It also carries this setup, under
`human_interface`, and `POST /v1/bootstrap` repeats it in `next_steps`. A README
goes stale in a search index and a conventions file is only read by some
harnesses; the API is the one thing every caller has definitely fetched, so the
install instructions live there too.

Leave `npx convex dev` running. The backend is a child of that process, so the
API is up only while it is, and it pushes your edits on save. See
[`.env.example`](.env.example) for what the variables mean.

### 2. Get a key

```bash
curl -X POST $LEDGER/v1/bootstrap -H 'Content-Type: application/json' \
  -d '{"name":"My accounting firm"}'
```

Returns an organization and its first key. Send it as
`Authorization: Bearer lk_live_…` on everything else, and keep it — it is shown
once, and only a hash of it is stored:

```bash
export KEY=lk_live_…
```

### 3. Open the books in a browser

The step that finishes the install. A local Ledger and the UI in `web/` are the
two halves of self-hosting: the API is what an agent drives, and this is where a
person reads what it did. In a second terminal, with `npx convex dev` still
running in the first:

```bash
cd web && npm install
cat > .env.local <<EOF
LEDGER_URL=$(grep CONVEX_SITE_URL ../.env.local | cut -d= -f2)
LEDGER_API_KEY=lk_live_…
EOF
npm run dev                     # http://localhost:3000
```

Put the real key where `lk_live_…` is: a fresh shell has neither `$LEDGER` nor
`$KEY` in it, while the URL can be read straight back out of the Ledger's own
`.env.local`.

That is it: no database of its own, no accounts, no sign-in. The key stays on
the server — `app/api/ledger/route.ts` proxies every call and the browser never
sees it — and the UI reads the same public API you just called with `curl`.

> **This mode has no authentication, and cannot have any.** Its premise is that
> there are no accounts, so anyone who can open the page can read these books.
> That is fine when both it and the Ledger are on loopback, which is what the
> setup above gives you. On a public hostname the app says so in a banner; it
> does not stop you. For a team, use the accounts shape —
> [`web/README.md`](web/README.md).

`LEDGER_API_KEY` is read when the server starts and is what decides the mode —
the key and not the URL, because a Ledger key *is* an organization: a deployment
holding one is serving one person's books, and a deployment holding none opens
one per person as they sign up. `npm run dev` restarts itself when you edit
`.env.local`; a production build bakes it in.

That is the installation. To check it end to end, back in the Ledger checkout
rather than `web/`:

```bash
cd ..
npm test                  # unit tests over the pure layers, no deployment needed
npm run e2e               # full US + Swiss bookkeeping cycles over real HTTP
npm run typecheck
```

### Every day after that

`npm run setup` is the first run — it bootstraps an organization and writes the
env. Afterwards, from the Ledger checkout:

```bash
npm run dev
```

One terminal for the whole stack: the engine, the UI, and — if `web/` is running
the accounts shape — that app's own Convex deployment as well. Which processes
those are is derived from `web/.env.local` rather than asked. Ctrl-C stops them
together, and if one dies the others follow, because a half-running stack fails
somewhere that has nothing to do with what broke.

`npm run dev:engine` is the API on its own, for when the UI is not what you are
working on.

## Past your own machine

A local deployment has no public URL. For books driven by an agent on the same
machine that is the right default, and it is the whole of what most people
need. When it isn't:

- **Run the backend yourself.** Convex's backend is open source and the same
  binary the local path already runs — put it behind Postgres and a host you
  pick, still with no account. Their [self-hosting
  guide](https://github.com/get-convex/convex-backend/blob/main/self-hosted/README.md)
  is the reference; the operations are yours.
- **Have us run it.** EU, `eu-west-1`. Not open to the public yet — write to us.

`npx convex deploy` also works if you happen to have a Convex account, but
nothing here needs one.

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
probably meant — in the query string as well as the body, because
`?as_at=2025-12-31` on a report that reads `as_of` would otherwise return a
clean 200 describing today.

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
1 234.56), tax rates are parts per million (`81000` is 8.1%), FX rates are
integers scaled by 1e8. A decimal amount is rejected, not rounded. Rates are
parts per million rather than basis points because US combined sales tax rates
carry three decimals — San Francisco's 8.625% is 862.5 bp, which is not an
integer. `rate_bp` is still accepted for the rates it can express.

**Periods are natural.** `2025-03`, `2025-Q1`, `2025`, `this_month`,
`last_quarter`, `ytd`, or explicit `from`/`to`.

**Every write shows its accounting effect.** Creating an invoice returns the
journal entry it posted, so there is no second call to find out what happened.

**Tax with nothing behind it is still tax.** A line with `amount: 0` and an
explicit `tax_amount` books tax with no net — which is exactly what a customs
import-VAT assessment is, since the goods are already on the books from the
supplier's invoice and the authority is charging the tax separately. It matters
that this goes through a tax code rather than straight to the input-tax
account: only the coded line reaches the return. Booking Alpenwerk's CHF
1 401.10 assessment to 1170 by hand left the balance sheet right and the
quarter's MWST-Abrechnung understated by the same amount.

**A foreign document settles at its own rate, and the difference is real.**
Matching a bank line to a document in another currency with no `amount` settles
that document in full: the cash leg is what the bank actually moved, the
receivable or payable is relieved at the rate it was booked at, and the gap
between them posts to exchange gain or loss. A part payment is something you
say, with `amount`, in the document's currency — the engine will not infer one
from a rate movement, and it refuses rather than guesses when the gap is too
large to be a rate movement at all.

**Money knows what currency it is in.** Internally, amounts are typed by which
currency they are counted in — the document's, the entity's functional one, or
the settling instrument's — so mixing them is a compile error rather than a
wrong number. Every currency defect this engine has had was one of those three
being used where another belonged.

**A bank line can say "already booked".** `match` settles a document and
`categorize` posts a new entry; both assume the movement is not in the ledger
yet. Payroll run as a manual journal, an expense recorded with `paid_from`, an
opening balance — those already moved the bank account, so
`match {"journal_entry": "je_…"}` posts nothing and records that the line and
the entry are the same event. It refuses unless the entry moves that account by
exactly the line, which is what stops it being a way to wave lines through.
Without it a correctly booked month could not be closed, because
`POST /periods/{key}/close` counts an unclassified line as unfinished work.

**A debt given up on is neither a credit note nor a void.**
`POST /invoices/{id}/write-off` debits bad debt, relieves the receivable and
closes the invoice in the ageing report. Crediting it would reverse revenue
that belongs in the period and reopen a filed return; voiding it would erase an
invoice that was genuinely raised. Doing it as a manual journal — the only
option before — posts the right trial balance and leaves the invoice open, so
the control account and the ageing disagree by the written-off amount for ever.
The document says `written_off`, not `paid`, and `amount_written_off` is
separate from `amount_paid`, because the money never arrived.

**Nothing is deleted, and nothing is one-way.** Voiding posts a reversing entry
and leaves the original in place, with an audit row naming the key that did it.
A bank line matched to the wrong document is put back with `/unmatch`, which
reverses the settlement and reopens what it paid — the correction is a posting,
not an erasure.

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

These endpoints hold no accounting data and are what make the rest usable by
something that forgets everything between runs.

`GET /v1/entities/{entity}/status` — the first call of a session. One read
answers both halves of "where does this stand": the carry-over briefing somebody
wrote, and every open **thread**, with `counts.waiting_on_firm` telling you how
many the client has already answered and nobody has picked up.

`PUT /v1/entities/{entity}/status` writes the summary, and only the summary —
prose for the next session, not for the client.

```json
PUT /v1/entities/ent_x/status
{ "summary": "Q1 booked through 2025-03-31. MWST computed but not filed — waiting on the March statement." }
```

## Talking to the client

A **thread** is a conversation, and it is where anything you need FROM somebody
lives. Write it like an email: one message with everything in it, and the client
answers once.

```json
POST /v1/entities/ent_x/threads
{
  "subject": "März 2025 — Kontoauszug und eine Rückfrage",
  "body": "Zwei Dinge für den Abschluss März:\n1. Den Kontoauszug März 2025.\n2. Was war die Zahlung von CHF 1'250 am 14.03.?",
  "category": "document",
  "priority": "high",
  "due_date": "2025-04-15"
}
```

The client replies in the same thread, with documents attached to the message,
and closes it when it is done:

```json
POST /v1/entities/ent_x/threads/thr_abc/messages
{ "author": "client", "body": "Auszug im Anhang. Die 1'250 waren die Jahresprämie Helvetia.",
  "documents": ["doc_9f3"], "resolve": true }
```

This replaced a flat list of to-dos, one row per ask. That model was too **fine**
— a fiduciary asks two things in one breath, and splitting them made the client
answer twice something they thought of once — and one-**directional**, with no
shape at all for a client who has a question. What it got right, and what the
thread keeps, is that something has to carry outstanding-ness: a thread opens,
is waited on by one side or the other, and resolves.

`waiting_on` is the field to build a queue from, and it says more than to-dos
could: `client` is a chase, `firm` is work on your own desk. Posting a message
hands the thread to the other side unless you say otherwise — set
`waiting_on: "client"` on your own reply for "let me check and come back."

**Few threads, big messages.** Four asks belong in one message, not four
threads — four threads is four things for the client to track and four places to
reply. Opening a second thread while one is still waiting on them is refused,
and the error carries the id of the one to post into; `separate_topic: true`
overrides it for something that genuinely runs on its own track. The client is
never blocked from starting a thread.

Messages are append-only — no edit, no delete — because this is the record of
what was actually asked and actually answered.

`author` is a claim by the caller rather than an identity this API verifies:
Ledger has no user model, a key belongs to an organization, and the app in front
of it is what knows whether a person is the fiduciary or the company. The audit
log records which key wrote each message.

`GET|PUT /v1/entities/{entity}/entity-doc` — `entity.md`, the durable narrative
context and accumulated learnings about the company. Replace it, append to it,
or append under a named heading (`{"section": "Learnings", "append": "- …"}`),
which is how it grows without a whole-file rewrite erasing what was there.
Every prior version is kept.

`GET /v1/entities/{entity}/overview` — where the books stand, what needs
attention, and the carry-over summary. The cheapest first call of a session.

## Dimensions

Cost centres, projects, departments — whatever the business steers by. Register
an axis and its values once, then tag journal lines with `{"cost_center":"eng"}`.

```bash
curl -X POST $LEDGER/v1/entities/$E/dimensions -H "Authorization: Bearer $KEY" \
  -d '{"key":"cost_center","name":"Cost centre",
       "values":[{"code":"eng","name":"Engineering","owner":"Dana"}]}'
```

Values are **closed by default**, and that is the whole point. Free-text tags
turn one typo into a fourth cost centre that splits the numbers and that no
report can distinguish from a real one; here `"enginering"` is rejected with the
valid values listed. An axis whose values genuinely are open-ended can opt out
with `allow_ad_hoc_values`, but that is decided once per axis, not per line.

Slice any report with `?dimension=cost_center:eng`, and find what nobody tagged
with `?dimension=cost_center:__unallocated`.

`GET /reports/dimension-pnl?axis=cost_center` gives a P&L with a column per
value **plus an Unallocated column**, so the columns always sum to the entity
result. A dimensional report that silently drops untagged lines looks tidier and
is a lie — the untagged lines are exactly the ones someone needs to go and fix.
`GET /dimensions` reports coverage per axis for the same reason.

All of it is on screen too: **Records → Cost centres & projects** keeps the axes
and their values, **Reports → P&L by dimension** draws the columnar statement
with its allocated share, and the income statement and general ledger take a
dimension filter. Tagging itself happens where a line is booked, which is the
API — the UI reads the tags and reports on them.

## Payroll

An optional module, in `convex/payroll/` — see the header of its `index.ts` for
the five lines that wire it in and the same five that take it back out.

Nothing here computes a wage. Swiss payroll is a Swissdec-certified domain —
AHV/IV/EO/ALV, UVG, KTG, BVG, Quellensteuer across 26 cantons, ELM declarations,
recertified every version — and an engine that holds that certification does
that work. [Ason](https://www.asonpayroll.com) is the one this was written
against; anything that can report a wage type and a figure fits the same shape.

What is left over is the part no payroll engine has, because it is a fact about
these books rather than about Swiss law: **which account each figure lands in.**
Ason's API carries wage type numbers, names, collectors and clusters and no
general ledger account anywhere in it.

So post the figures, in minor units, positive as the payslip states them:

```bash
curl -X POST $LEDGER/v1/entities/$E/payroll/runs -H "Authorization: Bearer $KEY" \
  -d '{"period":"2026-01","totals":{"gross":3200000},
       "components":[{"code":"1000","amount":800000,"employee":"e1"},
                     {"code":"5010","amount":42400,"employee":"e1"},
                     {"code":"6500","amount":757600,"employee":"e1"}]}'
```

**That works with nothing configured.** Swissdec numbers its wage types to a
convention — 5010 is the employee's AHV contribution for every Swiss company on
Ason — so the module ships the convention and each code's `kind` comes from its
number. What a code cannot supply is the account, and that falls back to the
roles both charts already carry: `payroll_expense` and `payroll_liabilities`.

That default is deliberately coarse. Everything expensed goes to 5000
Lohnaufwand and everything owed to 2206, net wages included. It balances and it
ties on the first sync; a company that keeps 5700 Sozialversicherungsaufwand and
a separate wages payable says so with two rows:

```bash
curl -X POST $LEDGER/v1/entities/$E/payroll/wage-types -H "Authorization: Bearer $KEY" \
  -d '{"code":"9500","name":"AHV Arbeitgeber","kind":"employer_cost","account":"5700"}'
```

A code **outside** the convention refuses the whole run and is named, because a
wage type a company invented is a decision rather than a default.

### The five kinds

`kind` is the field that matters and the one that looks strange until you have
booked a payroll: every engine reports every figure as a positive number, so a
salary of 8 500 and an AHV deduction of 450 are indistinguishable on the wire.
The kind is the only thing that says which side each lands on.

Three of the five came out of running this against a real Ason tenant rather
than out of thinking about it:

- **`employer_cost` is two-sided** — expensed *and* owed, from one figure. Ason
  reports `EmployerAhvContribution` once; there is no second wage type saying
  the same money is now due, because in payroll's own model it is both facts at
  once.
- **`ignore`** is the majority kind. Ason sends 117 wage types per employee of
  which about eight are amounts; the rest are bases (`AhvWage`, `AlvWage` and
  `UvgWage` are gross three times over), totals, and day counts typed as money.
  Booking them multiplies a month of salary by five.
- **`net_pay`** is credited to a liability, not to the bank. The bank debit that
  clears it is matched against the entry from the banking screen, like any other
  already-booked movement.

The identity they enforce is `earning = deduction + net_pay` — what a person
earned is what was withheld plus what they were paid. The employer's share is a
cost and a liability of equal size, so it drops out of both sides.

**Rappenrundung** is handled and named. Swiss payroll rounds the payout to five
rappen, so 8 000.00 gross less 800.22 withheld is paid as 7 199.80 and the month
misses itself by two rappen. That books to 6960 Rundungsdifferenzen as its own
line, and a difference larger than five rappen per employee is **refused** —
which is what keeps it a rounding line rather than a plug that can quietly
absorb a wage type nobody mapped.

`totals` is optional and worth sending. It is the engine's own summary — Ason's
`GrossSalary` collector is computed by a different part of its engine than the
wage types — so agreeing with it is evidence rather than us agreeing with
ourselves. The run is refused if the two differ by a rappen.

### The connector

`connectors/ason/` reads a tenant's computed results and posts them. Read-only
against Ason — every call is a GET — so the unattended path cannot alter a
payroll, whatever else the token is allowed to do.

```bash
npm run sync:ason -- --entity ent_… --dry-run
```

One command against a fresh entity produces a balanced Swiss January. It also
syncs employees and, more usefully, **what each of them is missing** before they
can be paid — `missingdata/employees` is the best endpoint in Ason's API, and it
answers in plain language: *Enter social security number. Upload
passport/identity card (ID). Enter payment details.*

Every vendor-specific thing lives here rather than in the ledger: the decimal →
minor-unit conversion, the result-set shape, the OData filters. The ledger takes
one shape from everybody, which is the same boundary it draws for bank feeds.

### On screen

**Payroll** lists the runs with what each cost the company — gross plus the
employer's own share, the figure that is on no payslip and in no bank statement.
A run opens to the identity, the per-employee breakdown and the entry it posted.
That page is the *books'* record, and it is the only part that is only a record.

The rest of the section **operates the engine**. Paste a token once under
**Connect Ason** — it is checked against their API before it is stored, and it
is stored where every other third-party token goes, in this entity's
credentials, so reading it needs an admin key and every read is audited.

- **Periods** is the month while it is still moving: what it currently adds up
  to, per employee, with *recalculate*, *close* and *register payout* — each a
  call to Ason's own API — and *import into the books*, which runs the same
  connector a cron would and posts the journal entry. Payslips download from
  the row they belong to; they stay the engine's record and are not copied in.
- **Employees** hires somebody (four fields: Ason's `Employee` has no more), and
  each person's page turns their blockers into buttons. Pressing one opens the
  engine's own form for exactly the case it says is missing — Ason builds the
  form, including its value types and date rules, so a salary, an AHV number or
  an absence is entered here without this app knowing what any of them are.
- **Wage types** is the override screen, which used to be a gap.

Nothing in that list computes a wage. The writes go to `ason.ch`; the only thing
that lands in these books is a journal entry made of figures that arrived
already computed. The proxy that holds the token is `web/app/api/ason` — it
cannot live in the API itself, since a Convex query may not make an outbound
call, and it should not: the ledger holds credentials and never uses them.

One consequence, stated plainly: driving those screens needs
`credentials.manage`, because it needs the token. Owners and admins have it;
bookkeepers do not, and they see the books' record instead.

## Evidence

Upload the actual PDF, two ways — raw bytes for anything speaking HTTP, base64
for a tool-calling agent that cannot set a binary body:

```bash
curl -X POST "$LEDGER/v1/entities/$E/documents/upload?name=bill.pdf&linked_type=bill&linked_id=bill_x" \
  -H "Authorization: Bearer $KEY" -H 'Content-Type: application/pdf' --data-binary @bill.pdf
```

Or attach in the same call that books the transaction, which is the point —
a second call to link them is a call that gets skipped:

```json
POST /v1/entities/{entity}/bills
{ "vendor": "…", "lines": [...], "documents": ["doc_9f3a…"] }
```

`GET /documents/{id}/content` streams it back. Deletion is soft by default: the
file and the audit trail are kept, because evidence is the last thing that
should vanish to a confused retry loop. `?purge=true` (admin scope) destroys the
bytes and still leaves the metadata row and the audit entry.

A document can also be a pointer — name plus `external_id`, no bytes — when the
file lives somewhere else. `has_content` tells the two apart.

**Extraction is deliberately not here.** Ledger stores and serves the file; it
does not read it. The agent already reads a weird invoice layout better than a
fixed pipeline would, and an engine that quietly guesses a vendor and an amount
writes wrong books convincingly. The `extraction` column on the schema is the
seam for a tool that does this later; nothing in the ledger fills it.

## Credentials

The books are rarely the company's first, and the history is usually in
something else — bexio, a payroll tool, a bank portal. Whoever does the
onboarding needs to get in there once, which means somebody has to hold that
token:

```bash
curl -X POST "$LEDGER/v1/entities/$E/credentials" \
  -H "Authorization: Bearer $ADMIN_KEY" -H 'Content-Type: application/json' \
  -d '{"provider":"bexio","secret":"eyJ0eXAi…","metadata":{"company_id":"77"}}'

curl "$LEDGER/v1/entities/$E/credentials/cred_9f3a…/secret" -H "Authorization: Bearer $ADMIN_KEY"
```

It sits against the entity it is about, and the permissions are the point:

- **`read` sees that it exists** — provider, name, a `…8f2a` tail, when it was
  last used. That is what a screen needs to say "bexio · connected".
- **`admin` reads the value.** Nothing less, which matters because `read` and
  `write` are the scopes on every key handed to a person or an agent for
  day-to-day bookkeeping.
- **Every reveal is audited.** `GET .../secret` is the one GET in this API that
  runs as a mutation: it stamps `last_used_at` and writes a `credential.reveal`
  row naming the key that did it. Look for that action in the audit log to see
  who has read a client's token.
- **Deletion is hard.** A revoked row still holding the string is a liability
  pretending to be a record.

**This is storage, not integration.** Nothing in this codebase calls bexio or
anybody else — no sync, no schedule, no webhook. The ledger keeps a string and
hands it back to an authorized caller; what happens next happens in the agent.
That is what keeps this a bookkeeping API rather than a connector platform with
someone else's uptime in its dependency graph.

## Testing

`npm test` — 68 unit tests over the arithmetic and the jurisdiction packs, and
no deployment needed: rounding conventions, tax extraction round-trips, period
parsing across year boundaries, UID check digits, MWST box layout, dimension
filter semantics, cross-currency settlement, route matching, a check that the
route table and the op registry cannot drift apart, another that no query
parameter an endpoint reads is missing from the route table, a third that no
body field an endpoint accepts is missing from it either — and none documented
that it would reject — and one that every account subtype has a line of the
income statement to appear on.

Those drift tests are the reason `/v1/discover` can be the only documentation.
Half the write endpoints once published no body at all, so the only way to
learn what `POST /bank-accounts` took was to send something wrong and read the
`accepted` list back out of the rejection. A test that reads the source is
cheaper than the discipline it replaces.

`npm run e2e` — 441 assertions against a live deployment, running a complete US
cycle and a complete Swiss cycle. It asserts on **the journal entries produced**,
not on the documents that produced them: that a Swiss bill debits recoverable
input tax to 1170 while the equivalent US bill capitalizes it into cost of
goods sold is checked line by line, as is the fact that both trial balances
still net to zero afterwards. It also uploads a real PDF and compares the bytes
that come back, and checks that a dimensional P&L sums to the plain one.

`npm run e2e:ason` — 42 assertions driving the connector end to end: real
Ledger over real HTTP, Ason served from responses **recorded from a live sandbox
tenant**. Those recordings are the point. A hand-written mock would not have had
117 wage types per employee, three bases all equal to gross, a day count typed
as money, or a payout four rappen away from what the components add up to — and
every one of those cost a design change. The connector has also been run against
the live sandbox: a real January posted a real journal entry that ties.

`npm run e2e:payroll` — 113 assertions for the payroll module, kept separate so
that deleting the module deletes its tests rather than leaving a hole in the
middle of the main suite. It runs one Swiss month for two employees through the
Ason-shaped import and asserts on the entry: gross to 5000, the employer's share
to 5700, everything owed to institutions to 2206, net wages to 2000, and the
trial balance back to zero after the void. It also asserts the rounding line and
the bound on it.

Several of those assertions exist because onboarding five test clients found
what they were missing: that a reverse-charge code booked off the bank feed
produces the identical entry to the same code on a bill, that a customs import
assessment reaches box 400 rather than only the balance sheet, that writing off
a bad debt leaves the AR control account and the ageing report agreeing to the
cent, and that a month whose payroll was booked by hand can still be closed.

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
  payroll/             optional module — tables, routes and ops in one directory
connectors/ason/       reads Ason and posts runs; read-only against their API
scripts/setup.mjs      the three setup steps as one command
scripts/e2e.mjs        live end-to-end suite
scripts/payroll-e2e.mjs      the same, for the payroll module
scripts/ason-connector-e2e.mjs  the connector, over recorded Ason responses
web/                   the UI — see web/README.md
AGENTS.md              the short version, for whatever is driving this
```

## About that user interface

`web/` is a Next.js app that reads a Ledger deployment over this API and nothing
else — no shared database, no shared code, no private endpoints. Nothing here
depends on it: the engine is complete without it, and the UI is a consumer of
the same public surface a third-party integrator would build against. That is an
architectural claim rather than advice to skip it — [set it
up](#3-open-the-books-in-a-browser), because the alternative is books only an
agent can read.

Two environment variables and it is running — see [Open the books in a
browser](#3-open-the-books-in-a-browser) above, which is the self-hosted setup end
to end.

For a team it runs a second shape, with accounts and a mapping from a person to
the entities they may open. Those need a database, and they live in the
frontend's own Convex deployment rather than here, because Ledger deliberately
has no user model. Each member is issued their own Ledger key at the scopes
their role implies, so "read only" is enforced by this API rather than by a
hidden button. See [`web/README.md`](web/README.md) for the full picture,
including which half of the access model is enforced where.

Mostly read-only for now: every report and record, and no forms for booking. The
exception is **Messages** — the threads above, read and replied to on screen
with documents attached, which is the one place the person whose books these are
is talked to rather than shown figures.

## Not built yet

- **MCP server.** The route table already carries the summaries, parameters and
  hints an MCP tool list needs, so it will be generated from `/v1/discover`
  rather than written a second time.
- **Document extraction.** Storing and serving files is done; reading them is
  the caller's job by design (see Evidence above).
- **Bank connections.** Statement lines are imported by the caller; there is no
  bank or Stripe connector, and no sync to trigger. Credentials (above) are a
  place to keep somebody's token, not a thing that goes and uses it.
- **Recurring invoices, invoice delivery, payment reminders.** A raised invoice
  is posted, not sent.
- **Inventory and fixed-asset schedules.** The accounts and roles exist; the
  automation does not.
- **The EFFECTIVE payroll wage type mapping.** The override screen exists now;
  what it shows is the handful of rows overriding the shipped Swissdec
  convention, not what that convention is doing for the other hundred codes. The
  useful version of the screen puts both in one table, and needs the API to
  answer "where would 5010 book" for a code nobody has overridden.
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

[GNU Affero General Public License v3.0](LICENSE). You may use, modify,
self-host and redistribute Ledger, including commercially, and there is no user
cap, seat count or feature gate anywhere in it.

The one obligation the AGPL adds over a permissive licence is reciprocity: if
you modify Ledger and let others use it over a network, those users are
entitled to your modified source. Running it unmodified, or modifying it for
your own books, triggers nothing. If your circumstances make that impractical,
a commercial licence is available — write to us.

Ledger is bookkeeping software, not accounting advice. The jurisdiction packs
encode our reading of each country's rules and are provided **as is, without
warranty** — verify your filings before you file them.
