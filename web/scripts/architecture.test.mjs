#!/usr/bin/env node
// The forcing function.
//
// This app and Ledger used to be two Convex deployments, and the wall between
// them was the network: the books were somewhere else, so the only way to read
// them was `/v1`, and that guaranteed the API was complete because the UI — its
// most demanding consumer — had no alternative.
//
// They are one deployment now, which removed a second identity store and the
// API keys this app had to hold. It also removed the wall. Nothing in the type
// system stops a page importing `api.invoices` and querying the books directly,
// and a UI that does that stops needing `/v1` to grow — which turns the agent
// API into the thing somebody remembers to update. For a product whose whole
// claim is that agents get a first-class interface, that is the one regression
// worth a test.
//
// SO THE RULE: this app may call Ledger's Convex functions ONLY for the things
// a person does before they have a key — signing in, organizations, invitations.
// Books go over `/v1`, through `app/api/ledger/route.ts`.
//
// The allowlist is the documentation of what the session door is. It is short
// on purpose. Widening it is a decision somebody makes in a diff, which is the
// difference between this and the convention it replaces.
//
//   node scripts/architecture.test.mjs

import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Convex modules this app may reach directly. Everything else is books, and
 *  books go over `/v1`.
 *
 *  Every entry is here because it happens BEFORE somebody has a key, which is
 *  the only thing that cannot go over `/v1` by definition:
 *
 *    auth           signing in
 *    users          who is signed in, and which providers exist
 *    organizations  opening one, listing them, minting your own key
 *    invitations    offering and accepting access
 *    oauth          the consent screen — a person deciding an agent may act as
 *                   them. It needs the session cookie, and the decision is
 *                   worth a real page rather than HTML assembled in an HTTP
 *                   handler.
 *
 *  And one that is NOT about "before somebody has a key", which is why it gets
 *  its own paragraph rather than a line in the list above:
 *
 *    agent          `agent.watch` only — a subscription to a running session,
 *                   so the screen shows the agent's turns as they arrive
 *                   instead of a few seconds after.
 *
 *  The rule it bends is worth stating plainly. Everything else here is
 *  identity; this is books-adjacent. It is allowed because a subscription is
 *  the right tool for state that changes while nobody is doing anything, and
 *  polling `/v1` for it was the thing that made the product feel dead — a
 *  finished answer sitting on screen as "working" for three seconds.
 *
 *  It does NOT weaken the reason this test exists. `agent.watch` returns
 *  liveness, not the record: the session an auditor reads is still
 *  `GET /v1/entities/{e}/sessions/{id}` and still the only way to get it, so
 *  `/v1` gains no gap this fills. If a second live query ever wants in, that is
 *  the question to ask it — does the API already answer this, or is this the
 *  UI quietly growing a private one?
 */
const SESSION_DOOR = new Set([
  "auth",
  "users",
  "organizations",
  "invitations",
  "oauth",
  "agent",
]);

const SEARCH = ["app", "components", "lib", "middleware.ts"];

function* files(path) {
  const full = join(root, path);
  let stat;
  try {
    stat = statSync(full);
  } catch {
    return;
  }
  if (stat.isFile()) {
    if (/\.(ts|tsx)$/.test(full)) yield full;
    return;
  }
  for (const entry of readdirSync(full)) {
    yield* files(join(path, entry));
  }
}

const violations = [];


for (const root_ of SEARCH) {
  for (const file of files(root_)) {
    const source = readFileSync(file, "utf8");
    const where = relative(root, file);

    // Only files that actually import the generated API can call one. Without
    // this the check also flags `api.bexio.com` in a URL, and a test that cries
    // wolf is a test somebody switches off.
    if (!/from\s+["']@ledger\/_generated\/api["']/.test(source)) continue;

    // `api.<module>.<fn>` — the only way a Convex function gets called.
    for (const match of source.matchAll(/\bapi\.([A-Za-z_$][\w$]*)\./g)) {
      const module = match[1];
      if (!SESSION_DOOR.has(module)) {
        violations.push(
          `${where}: reaches Convex module \`${module}\` directly. ` +
            `Books go over /v1 — use \`useLedger("/v1/…")\`. If this really belongs to the ` +
            `session door (sign-in, organizations, invitations), add it to SESSION_DOOR here and say why.`,
        );
      }
    }

    // A table read is the same violation wearing different clothes.
    if (/\bctx\.db\.(query|get|insert|patch|delete)\b/.test(source)) {
      violations.push(`${where}: touches the database directly. This app has no database.`);
    }
  }
}

if (violations.length) {
  process.stderr.write("\x1b[31mArchitecture check failed\x1b[0m\n\n");
  for (const v of violations) process.stderr.write(`  ✗ ${v}\n`);
  process.stderr.write(
    `\nThe rule, and why: web/scripts/architecture.test.mjs. Allowed modules: ${[...SESSION_DOOR].join(", ")}.\n`,
  );
  process.exit(1);
}

process.stdout.write(
  `\x1b[32m✓\x1b[0m Architecture: the app reaches only ${[...SESSION_DOOR].join(", ")}; books go over /v1.\n`,
);
