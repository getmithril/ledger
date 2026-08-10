# Ledger, for an agent

Double-entry bookkeeping as an API. If you are setting this up for someone or
keeping their books with it, this file is the short version; `README.md` is the
long one and `GET /v1/discover` is the reference.

## Setting it up

```bash
npm run setup
```

One command. It starts the backend locally (no account, no container), creates
an organization, writes the key into `web/.env.local`, and starts the UI. It is
finished when it prints two addresses — an API and a **Books** URL — and not
before. Ctrl-C stops both.

**Do not stop when the API answers.** That is two thirds of an install and it
looks like all of it. The person you are doing this for cannot read HTTP; the
Books URL is the only part of this they will ever look at, so give it to them
in your summary along with what you booked.

If you need the steps separately — you only want the API, or something failed
part way — they are `README.md` under "Run it yourself".

## Things that will cost you a re-run

**Bootstrap once.** `POST /v1/bootstrap` is unauthenticated and cheap to call
twice, and a second call is almost always a mistake: it creates a *second*
organization, and an organization is the tenant boundary, so the books you made
under the first one are invisible to the new key. The key is returned exactly
once and only a hash is stored, so a lost key is lost books. `npm run setup`
puts it in `web/.env.local` — read it back from there rather than bootstrapping
again.

**The entity id is at the top level** of the create response — `.id`, not
`.entity.id`. Sending `null` down a path gives you `entity_not_found` naming an
id of `"null"`, which is the shape of that mistake.

**`LEDGER_URL` is `CONVEX_SITE_URL`, not `CONVEX_URL`.** The Ledger's
`.env.local` holds both and they look alike — one port apart locally, and
`.convex.site` against `.convex.cloud` on Convex's hosting — but only
`CONVEX_SITE_URL` serves `/v1`. Point the UI at the other and every screen
fails with an empty 404. Whichever one answered `GET /v1/discover` is the one
to use, and `npm run setup` copies it across for you.

**Read the `hint`.** Every error carries a stable `code`, a `message`, the
`field` that was wrong, and a `hint` saying what to do instead. It is written
for you and it is usually the whole answer — an unbalanced entry tells you the
two totals and the difference.

**`?dry_run=true` works on every write.** It runs the real thing — resolution,
tax, posting, balance checks — and rolls back, returning what would have been
created. Use it before anything you are unsure of rather than posting and
voiding.

**`Idempotency-Key` on writes** makes a retry safe: the same key returns the
original response instead of booking twice.

## Numbers

Amounts are integers in minor units: `123456` is 1 234.56. Tax rates are parts
per million: `81000` is 8.1%. FX rates are integers scaled by 1e8. A decimal
amount is rejected, not rounded — that is deliberate, so do not work around it
by rounding before you send.

## Somebody else's system

If the company's history is in bexio or anything like it, the token for it is on
the entity, not in your prompt: `GET /v1/entities/{entity}/credentials` says
what is held, and `GET .../credentials/{credential}/secret` gives you the value.
The secret needs an **admin** key — a read/write key gets a 403 — and every read
writes a `credential.reveal` row to the audit log naming the key. Store one you
were handed with `POST .../credentials` rather than keeping it in a message.

Nothing in the ledger calls those systems for you. It holds the string; the
integration is yours.

## Asking the client for something

`POST /v1/entities/{entity}/threads` — a conversation, with your message in it.

**Write one message, and put everything in it.** Think of an email to a client,
not a ticket: if you have four things to ask, they go in one message, written
out properly, and the client answers all four in one reply. Four threads with a
paragraph each is four things for them to track and four places to answer.

This is enforced, not just advised: opening a second thread while one is still
waiting on the client is **refused**, and the error carries the id of the thread
to post into instead. `separate_topic: true` overrides it, for something that
genuinely runs on its own track. The client is never blocked from starting one.

`waiting_on` is whose move it is. It flips to the other side each time somebody
posts, so `?waiting_on=firm` is your own queue — threads the client has already
answered. Read it at the start of a session, not just at the end.

## Before you hand back

`PUT /v1/entities/{entity}/status` — the carry-over summary. You will forget
everything between sessions; this is the only prose that survives. It is written
for the NEXT session, not for the client: what you did, what is half done, what
to pick up first. Anything you need *from* somebody is a thread, so a summary
that reads like a task list means the asks have not been written down where the
other side can see them.

`GET /v1/entities/{entity}/status` returns it alongside every open thread, which
is why it is also the right first call of the next session.
