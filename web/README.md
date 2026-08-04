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
| Who it's for | you, on your own machine | a team |
| Setup | two environment variables | a Convex deployment + sign-in |
| Auth | none — possession of the page | email/password, Google |
| Multi-user | no | invitations, roles, per-user entity scoping |
| Holds the key | `app/api/ledger/route.ts` | `convex/ledger.ts` |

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

That is the whole of it. No Convex project, no account, no connect screen — the
app opens on your books. Put the two variables in `.env.local` to stop typing
them.

> **This mode has no authentication and cannot have any.** Its premise is that
> there are no accounts, so anyone who can open the page can read and write
> these books. Localhost or a private network only. On a public hostname the app
> shows a banner saying so; it does not stop you.

`LEDGER_URL` is what decides the mode, and it is read when the server starts:
`npm run dev` restarts itself when you edit `.env.local`, while a production
build bakes the mode in and needs rebuilding rather than restarting.

### Accounts

```bash
cd web
npm install
npx convex dev         # provisions THIS APP's Convex deployment, writes .env.local
npx @convex-dev/auth   # once, in a second terminal, while the first is running
npm run dev
```

Then open http://localhost:3000, create an account, and point it at a Ledger.

**Don't skip `npx @convex-dev/auth`.** It generates the RS256 keypair sessions
are signed with (`JWT_PRIVATE_KEY`, `JWKS`) and sets `SITE_URL`. Without it,
signing in fails on the server, the Next.js auth proxy swallows the error and
answers `null`, and the browser shows `Cannot read properties of null (reading
'redirect')` — which says nothing about the cause. The real message is in the
terminal running `npm run dev`, and in the Convex dashboard logs.

## Two deployments, and why (accounts mode only)

In accounts mode this directory has a `convex/` of its own, and it is **not**
the Ledger deployment. Solo mode has neither.

Ledger has no user model — its auth is organization-scoped API keys,
which is right for an agent and insufficient for a team — so the accounts, the
sessions and the mapping from a person to the entities they may open have to
live somewhere. They live here, and that is all that does:

| Where                | Holds                                                        |
| -------------------- | ------------------------------------------------------------ |
| Ledger (`../convex`) | every entity, account, document, journal line and report      |
| This app (`convex/`) | accounts, sessions, which Ledger you're pointed at, who may see which entities |

Nothing accounting-shaped is allowed into `convex/schema.ts`. The moment a
balance is cached here there are two answers to "what is the balance", and one
of them is stale.

## Connecting a Ledger

Accounts mode only — in solo mode the URL and key are environment variables and
this screen does not exist. Two ways, both on `/connect`:

- **Start a new organization.** `POST /v1/bootstrap` is unauthenticated by
  design — it is how an agent provisions itself — so this is the whole of
  signing up: name the firm and you are in. Set `LEDGER_SIGNUP_TOKEN` on your
  Ledger deployment if you don't want the internet doing that. Note that this
  opens an **empty** organization: an organization is Ledger's tenant boundary,
  so books that already exist on that deployment under another one stay
  invisible, and you need that organization's key to see them.
- **Paste an API key.** For anyone who ran the API first. It wants an **admin**
  key so the app can issue narrower keys for the people you invite.

The key is verified against the URL before it is stored, and it never reaches
the browser. It lives on your Convex deployment and is read only by
`convex/ledger.ts`.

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

You need a Convex deployment for this app to keep its accounts in, and nothing
else — no mail provider, no OAuth client, no object store. `npx convex dev` in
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
  connect/       bootstrap a new organization, or paste a key
  choose/        which company (skipped when there's only one)
  join/[code]/   accepting an invitation — renders signed out
  l/[connectionId]/[entityId]/
                 the product. Both ids in the ADDRESS, so two tabs can hold
                 two companies and every link is shareable.
components/
  shell/         sidebar, page frame, transitions, dialogs
  ledger/        table, statement, ageing, status chips, error banner
lib/ledger/
  types.ts       the wire shapes, hand-written from the API
  mode.ts        solo or accounts — derived, one constant
  client.tsx     useLedger() — the only way a page reads anything, and the
                 one file that knows which backend is behind it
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

## What it doesn't do yet

This cut is **read-only**. It renders the whole reporting and record surface and
writes nothing: no invoice forms, no bank matching, no period close, no filing.
Those are the natural next layer — `convex/ledger.ts` already gates writes by
role and forwards any method — but they are not here.

Also absent: credit notes, dimensions, FX rates, tax periods and returns, and
API key management. All are in the API; none have a screen yet.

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
