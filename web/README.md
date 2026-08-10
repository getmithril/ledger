# Ledger — web

The UI for [Ledger](../README.md), and the last step of
[setting it up](../README.md#3-open-the-books-in-a-browser). It reads a Ledger
deployment over the public HTTP API and nothing else — no shared database, no
shared code, no private endpoints. Everything on screen comes from a call you
could make with `curl`.

Ledger is built to be driven by an agent. This is for the moments a person has
to look: reviewing what the agent booked, reading a balance sheet, finding out
why a number moved, handing a client something they can open.

## Two shapes

Pick one. The app works out which from what you set — there is no mode flag to
keep in step with the values it implies.

| | **Solo** | **Accounts** |
| --- | --- | --- |
| Who it's for | you, on your own machine | everyone signing up to a Ledger you run |
| Setup | two environment variables | a Convex deployment + sign-in |
| Auth | none — possession of the page | email/password, Google |
| Multi-user | no | invitations, roles, per-user entity scoping |
| The Ledger | `LEDGER_URL`, in Next.js | `LEDGER_URL`, on the Convex deployment |
| Holds the key | `app/api/ledger/route.ts` | `convex/ledger.ts`, one key per organization |

**Neither shape asks anybody which Ledger.** There is one, the operator
configured it, and no screen in this app shows a deployment URL or takes an API
key. In accounts mode, signing up opens an organization on that Ledger and keeps
its key; the person is asked for their company's name and country and nothing
else.

Everything above `lib/ledger/client.tsx` is identical under both. That file is
the only place the difference exists.

### Solo

```bash
cd web
npm install
LEDGER_URL=http://127.0.0.1:3211 LEDGER_API_KEY=lk_live_… npm run dev
```

`LEDGER_URL` is the Ledger deployment's `CONVEX_SITE_URL` — a loopback address
when it runs locally, which is the documented way to run it, so read the port
out of the Ledger's own `.env.local` rather than copying the one above. The
[root README](../README.md#3-open-the-books-in-a-browser) walks the two together,
from an empty checkout to books on screen.

That is the whole of it. No Convex project, no account, no sign-in — the app
opens on your books, and `/new` opens another set when you want one. Put the two
variables in `.env.local` to stop typing them.

> **This mode has no authentication and cannot have any.** Its premise is that
> there are no accounts, so anyone who can open the page can read and write
> these books. Localhost or a private network only. On a public hostname the app
> shows a banner saying so; it does not stop you.

`LEDGER_API_KEY` is what decides the mode — the key and not the URL, because a
Ledger key *is* an organization, so a deployment holding one is serving one
person's books and a deployment holding none has to open an organization per
person. It is read when the server starts: `npm run dev` restarts itself when
you edit `.env.local`, while a production build bakes the mode in and needs
rebuilding rather than restarting.

### Accounts

```bash
cd web
npm install
npx convex dev         # provisions THIS APP's Convex deployment, writes .env.local
npx @convex-dev/auth   # once, in a second terminal, while the first is running
npx convex env set LEDGER_URL http://127.0.0.1:3211   # the Ledger you run
npm run dev
```

Then open http://localhost:3000 and create an account. There is nothing to
configure afterwards: the first screen after sign-up asks for a company name and
a country, and opening the books is what creates the organization behind them.

`LEDGER_URL` goes on the **Convex** deployment rather than in `.env.local`,
because the code that calls Ledger in this mode runs there. It is that
deployment's `CONVEX_SITE_URL`, exactly as in solo mode — a `127.0.0.1` address
for a Ledger running locally, which only works while both are on your machine.

**Don't skip `npx @convex-dev/auth`.** It generates the RS256 keypair sessions
are signed with (`JWT_PRIVATE_KEY`, `JWKS`) and sets `SITE_URL`. Without it,
signing in fails on the server, the Next.js auth proxy swallows the error and
answers `null`, and the browser shows `Cannot read properties of null (reading
'redirect')` — which says nothing about the cause. The real message is in the
terminal running `npm run dev`, and in the Convex dashboard logs.

## One deployment, and no backend here

**This app has no database and no Convex functions of its own.** Accounts,
organizations, invitations and the books all live on the Ledger deployment, and
both `NEXT_PUBLIC_CONVEX_URL` and `LEDGER_URL` point at it — the same deployment,
addressed two ways: `.convex.cloud` is its client API, `.convex.site` is where
`/v1` is served.

That is a forcing function rather than a saving. With nowhere of its own to put
anything, this app cannot quietly grow a second copy of the books, or a cache
that answers "what is the balance" differently from the ledger, or a private
endpoint that does what a public one should. **Everything on screen comes from a
call you could make with `curl`** — and `scripts/architecture.test.mjs` fails the
build if that stops being true, allowing the app to reach only sign-in, users,
organizations, invitations and OAuth on the client API.

`web/convex/` therefore holds generated types and nothing else. An earlier
version of this file described two deployments; it was describing a shape this
app no longer has.

## Signing up

Accounts mode. Three things happen on submit of one form (`app/new`, backed by
`convex/ledger.ts:provision`), and the person sees only the third:

1. `POST /v1/bootstrap` opens an **organization** on `LEDGER_URL` and returns
   its one and only key, which is stored on the connection and never shown.
2. A membership makes them its admin over every entity, present and future.
3. `POST /v1/entities` opens their first set of books, seeding that country's
   chart of accounts and tax codes — and that is the screen they land on.

For a **Swiss** company, step 3 is filled in from the commercial register rather
than typed: the name field searches Zefix (`lib/ledger/zefix.ts`, through
`app/api/zefix`), and picking the entry brings the UID, the canton and the
registered address with it. All of it stays editable, and a company too new to
be registered just types its name — the register is never a gate.

A Swiss company is then asked one more question: **do you use bexio?** A token
given here is checked against bexio first (`app/api/bexio` → `GET
/2.0/company_profile`, so a wrong one fails on the form) and then stored in
Ledger's own credentials table against that entity, where reading it needs an
admin key and every read is audited. It is asked AFTER the books exist, because
it is the step most likely to fail and failing it must not cost somebody the
company they just opened. "We don't use bexio" is a real answer.

An organization is Ledger's tenant boundary and a real thing, but it is not a
decision a person signing up can make anything of, so it is not a question. The
same form adds a second company later and puts it in the organization they
already have, which is why the reuse branch keys off `connections.createdBy`
rather than a flag a half-failed first attempt would leave wrong.

**`POST /v1/bootstrap` is unauthenticated by design** — it is how an agent
provisions itself — so a Ledger reachable from the internet can have
organizations opened on it by anyone. Set `LEDGER_SIGNUP_TOKEN` on the Ledger
and the same value on this app's Convex deployment, and only this app can. It is
read from the environment, never from the browser: a token the client could send
is not a gate.

Keys never reach the browser in either shape. Each organization's admin key
lives on this app's Convex deployment and is read only by `convex/ledger.ts`;
invited members get their own narrower keys, minted at the scopes their role
implies.

## How access works, exactly

Accounts mode. (Solo mode has one key and one person: what you can do is what
Ledger says that key can do, and nothing in this app narrows it.)

Worth being precise, because half of it is enforced by Ledger and half by this
app.

**The role is real.** Each member holds their own Ledger API key, minted through
`POST /v1/api-keys` at the scopes their role implies (`convex/lib/access.ts`). A
viewer's key carries only `read`, so Ledger itself refuses a write with it —
that guarantee does not depend on any code in this repository.

**The entity allowlist is this app's.** Ledger's keys are organization-scoped by
design; there is no per-entity key to mint. So a member's key *could* read every
entity in that organization, and what stops it is that the only code holding the
key — `convex/ledger.ts` — refuses to send a path outside their allowlist,
checked on `/v1/entities/:entityId/…` before the request goes out. This is a
real boundary as long as the browser never holds a key, which it never does. It
is **not** a boundary against somebody you hand a raw Ledger key to: that key
sees the whole organization, as Ledger intends.

Invitations are single-use **codes**, not emails, so adding a colleague needs no
transactional-mail provider. Copy the link off the members page and send it
however you already talk to them.

## Self-hosting

Solo mode needs nothing but Node and the two environment variables above. What
follows is for running the **accounts** shape yourself.

You need a Convex deployment for this app to keep its accounts in, and a
`LEDGER_URL` set on it pointing at the Ledger you run. Nothing else — no mail
provider, no OAuth client, no object store. `npx convex dev` in
`web/` will run one locally without an account, the same as Ledger itself does;
a deployment reachable by more than one person is the reason to use a hosted
one here.

`npx convex dev` writes `CONVEX_DEPLOYMENT` and `NEXT_PUBLIC_CONVEX_URL` into
`.env.local`. The rest live on the deployment rather than in the file, because
functions read them, and `npx @convex-dev/auth` sets all three for you in
development: `JWT_PRIVATE_KEY` and `JWKS` (the keypair sessions are signed
with), and `SITE_URL`.

`SITE_URL` is where this app is served from, with no trailing slash. It is a
real check and not configuration — Convex Auth refuses to deliver a session to
any other origin. On a production deployment, set it yourself:

```bash
npx convex env set SITE_URL https://your-app.example.com
```

Google sign-in is optional. Set `AUTH_GOOGLE_ID` and `AUTH_GOOGLE_SECRET` the
same way and the button appears; leave them unset and email and password still
work. See [`.env.example`](.env.example).

To deploy anywhere that runs Next.js:

```bash
npm run build
npm start
```

On Vercel, [`vercel.json`](vercel.json) wraps the build in `convex deploy`, so
the functions and the frontend ship together — that needs `CONVEX_DEPLOY_KEY` in
the project's environment. Set `SITE_URL` on the production Convex deployment to
your real origin.

## Design

The palette, the motion and the shell are one system, all of it in
[`app/globals.css`](app/globals.css) and [`components/shell`](components/shell):

- **Roles, not colours.** `--paper`, `--surface`, `--ink`, `--steel`, `--indigo`.
  Dark mode redefines about twenty variables rather than every rule, and
  `--ink-rgb` is the single triple behind every hairline, hover and shadow.
- **Motion says what happened.** Pages blur and slide out, then in
  (`PageTransition`). Rows fade up a beat behind the one above them
  (`.list-row-enter`, staggered by an inline `--row-i` because a list's length
  is data). Nothing animates layout.
- **One table.** [`components/ledger/Table.tsx`](components/ledger/Table.tsx) —
  tabular figures, figures right-aligned, wide statements scrolling inside their
  own panel so the page never moves sideways.
- **One dialog.** `shell/Modal.tsx`, with `useConfirm()` / `usePrompt()` over it.
  No `window.confirm`.
- **Every `<select>` is styled once**, on the bare element in `globals.css`.
  Don't give one a border or a chevron locally.

## Where things are

```
app/
  api/ledger/    the solo-mode proxy — holds LEDGER_API_KEY, checks the path
  signin/        email + password, Google where configured
  new/           open a set of books — the only setup screen there is, and the
                 same one in both modes. Two steps: the company (with the Swiss
                 register lookup), then bexio, which is skippable
  api/zefix/     the commercial-register lookup — server side, no credentials
  api/bexio/     checks a bexio token before it is stored. Stores nothing
  choose/        which company (skipped when there's only one)
  join/[code]/   accepting an invitation — renders signed out
  l/[organizationId]/[entityId]/
                 the product. Both ids in the ADDRESS, so two tabs can hold
                 two companies and every link is shareable.
components/
  shell/         sidebar, page frame, transitions, dialogs
  ledger/        table, statement, ageing, status chips, error banner
  ledger/Upload  files and FOLDERS into the books — the picker, the drop
                 target, the base64 the JSON hop needs, and the size cap
                 that hop implies
lib/ledger/
  types.ts       the wire shapes, hand-written from the API
  mode.ts        solo or accounts — derived, one constant
  client.tsx     useLedger() / useLedgerWrite() — the only way a page reads or
                 writes anything, and the one file that knows which backend is
                 behind it
  server.ts      the same call, made server side. Shared by both route handlers
                 above; holds the key-minting and the path check
  agent.ts       useAgent() — the counterpart to useLedgerWrite for the one
                 thing that does not go to Ledger directly
  format.ts      money, dates, rates. Never divides an amount.
convex/          this app's own deployment: auth, memberships, the proxy
```

## Adding a screen

1. Find the endpoint in `GET /v1/discover`.
2. Add its response shape to `lib/ledger/types.ts` — from a real response, not
   from Ledger's source.
3. `const result = useLedger<Thing>(api(entityId, "/things"))`.
4. Wrap the render in `<Loaded>`, which handles the three states plus the fourth
   everybody forgets: a failed refresh over rows that are already on screen.
5. Add the row to `NAV` in `components/shell/AppShell.tsx` and a glyph to
   `components/shell/sections.ts`.

No change to `convex/ledger.ts` is needed for a new endpoint — it forwards any
`/v1` path the allowlist permits.

If the screen **writes**, `const write = useLedgerWrite()` is the counterpart:
`await write(path, "POST", body)`, which returns the response or throws a
`LedgerError` carrying the API's own error body — the same one `<ApiError>`
renders for a failed read. Gate the controls on `useCan()("write")`, call the
owning `LedgerResult`'s `reload()` afterwards, and `useLedgerInvalidate()` for
any OTHER path the write moved — the sidebar's counts ride on `/overview`, and
a badge that keeps its old number after you act is the bug this exists for.

## Sessions

The one screen that sets work going rather than reporting on it. You write what
needs doing, an agent does it against these books, and the answer lands on a
page you can come back to.

**This app starts nothing, and no longer drives anything.** It records the
question over `/v1` and stops:

```
   the composer   POST /v1/entities/{e}/sessions               ← one round trip,
                  POST /v1/entities/{e}/sessions/{id}/messages   then on screen
   the session    GET  /v1/entities/{e}/sessions/{id}          ← re-read every 3s
   page                                                          while it runs
```

Both of those are Ledger. **Nothing in this app talks to an agent host** — there
is no `BRAIN_URL` here any more, no route holding a credential, and no timer
driving a metered service from a browser tab.

What replaced it lives on the Ledger deployment: `convex/agent.ts` puts the
recorded question to the host the moment it is written down, and the `brain`
Convex component polls the run on its own schedule and writes the answer back.
So the work proceeds whether or not anybody has the page open — close the tab
mid-run and the only thing that stops is the screen updating.

The 3-second re-read above is therefore an ordinary read of Ledger: cheap, and
nothing metered behind it. It exists so a watched screen feels live, not so the
session progresses.

Recording first is still the point, twice over. A run that fails, times out, or
dies still leaves a session somebody can open — and because the row exists before
an agent is asked anything, pressing Enter puts it in the sidebar and opens its
page immediately rather than when the run finishes.

The recorded question sits in `pending_prompt` until the driver puts it to the
host and clears it, which is what makes a lost delivery recoverable rather than
silent: a minute-by-minute sweep on the deployment finds anything still holding
one. It is claimed before it is sent, so the sweep and the immediate delivery
cannot send it twice.

**A session is a conversation.** Typing in the composer while a session is open
asks *that* session, and the turn goes into the same run on the host — so the
agent answers knowing what it read and did on the previous one. Anywhere else in
the app, the same box opens a new session, because a follow-up asked from a page
that has nothing to do with it is a follow-up about nothing.

**One question at a time, and no streaming.** A session still working takes
nothing: the answer it is writing is what the next question will be about, and
both ends refuse a turn asked over the top of one in flight. The host answers
when it is done, so a run in flight shows that it is working and how long for —
a progress bar over an unknown duration would be a lie somebody would plan
around. The screen polls, so leaving the page loses nothing. A session that
**expired** cannot be carried on: the run behind it is gone, and a new session
says that honestly.

**Attachments land in the books, and are then handed to the agent host.** A file
dropped, pasted or picked in the composer travels twice, and both copies are the
point:

```
   the composer    POST /v1/entities/{e}/documents/upload   ← the bytes, kept
                   POST /v1/entities/{e}/sessions           ← prompt + [doc_…]

   …and on the Ledger deployment, with nothing open in a browser:

   convex/agent.ts reads the bytes back out of storage
                   hands them to the host, then names them on the session
```

Ledger keeps the file because a client's evidence belongs in their books
permanently. The agent host gets its own copy because that is the only way a run
can open it — brain's `/v1/uploads` writes a blob, `/v1/sessions` names it, and the
file appears in the run's workspace under the name it came in as. Upload then
reference is the shape every hosted agent API converged on, and the bytes never
ride in the message.

**This handler is the bridge because nothing else can be.** The browser may not
hold a credential that spends money on an agent host, and Ledger holds no
credential for one at all — `/v1/entities/{e}/sessions` records what was asked
and starts nothing, as ever.

The ids ride in the session's `documents` field rather than in the prompt's prose,
because a second system reads them; the prompt just says `Attached:
statement-03.pdf`, which is the name the file actually has in the run's
workspace. Naming the id there instead — `@statement-03.pdf (doc_9f3…)`, the form
the mention badges use — is what the first cut did, and an agent went looking for
`files/@statement-03.pdf` in its own sandbox, found nothing, and asked for the
file again.

**Every turn can carry files, not just the first.** Replying to an answer with
the statement it asked for is the ordinary case, so the session keeps two lists:
`documents` is everything it has ever been handed, and `pending_documents` is
what the turn awaiting delivery came with — the same outstanding/record split
`pending_prompt` already has, and what keeps a follow-up from re-uploading every
earlier attachment.

**A file that fails to reach the host fails the session**, because the prompt
promises an attachment and a run without it answers a question about a file it
cannot see. Uploading on send rather than on pick is deliberate too: an abandoned
draft must not leave a stray document in a client's evidence.

None of that requires a browser any more, which removes a whole class of
failure: there is no window in which a send is in flight from a tab that might
close, and nothing has to guess whether a claimed question is still being
delivered or was dropped.

Turning it on is done on the **Ledger deployment**, not here — `npx convex env
set BRAIN_URL …`, `npx convex env set BRAIN_API_KEY …`, then `npx convex run
agent:setup` once. See `.env.example`, and note the warning there about what that
key can spend. Without it, sessions are still recorded and still read; the
question simply sits in `pending_prompt` with nobody to deliver it.

## What it doesn't do yet

Opening a set of books, answering a **request** and starting a **session** are
the only things this cut **writes**. Everything else renders: the whole
reporting and record surface, and
no invoice forms, no bank matching, no period close, no filing. Those are the
natural next layer — `convex/ledger.ts` already gates writes by role and
forwards any method — but they are not here.

Also absent: credit notes, dimensions, FX rates, tax periods and returns, and
API key management. All are in the API; none have a screen yet. Credentials have
one only inside onboarding — there is no screen yet for adding bexio to a
company that skipped it, or for seeing what is held.

## Verifying a change

```bash
npm run typecheck
npx tsc --noEmit -p convex/tsconfig.json
npm run build                                    # accounts mode
LEDGER_URL=http://127.0.0.1:3211 LEDGER_API_KEY=x npm run build   # solo mode
```

Build both. They exercise different trees: solo mode has no Convex client, so a
stray `useQuery` on a page that prerenders fails the solo build and only that
one.
