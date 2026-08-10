#!/usr/bin/env node
// End-to-end test of identity and permissions, against a live deployment.
//
// `scripts/e2e.mjs` proves the books are right. This proves the right people
// can reach them, which is a different question and fails in different ways —
// almost always at a join rather than inside one layer. So it uses both doors
// for real: session-authenticated Convex functions over the client API for the
// things a person does (sign up, open an organization, invite somebody, mint a
// key), and `/v1` with the resulting bearer key for everything an agent does.
//
// The assertion this file exists for is the one at "Permissions follow the
// person": the SAME key, unchanged and unexpired, stops being able to write the
// moment its holder is demoted. That is the whole difference between a key that
// carries a copy of somebody's permissions and one that carries their identity.
//
//   node scripts/auth-e2e.mjs [site-url] [--slow]
//
// `--slow` adds the key-expiry check, which has to wait out a real minute.
// Defaults to the CONVEX_SITE_URL / CONVEX_URL in .env.local.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const SLOW = process.argv.includes("--slow");
const SITE = process.argv.find((a) => a.startsWith("http")) ?? env("CONVEX_SITE_URL");
// The client API (queries, mutations, actions) is on .convex.cloud; the HTTP
// router that serves /v1 is on .convex.site. Both are needed here, and mixing
// them up is the single most common way this file fails to run.
const CLOUD = env("CONVEX_URL") ?? SITE.replace(".convex.site", ".convex.cloud");

function env(name) {
  const file = readFileSync(join(here, "..", ".env.local"), "utf8");
  const m = new RegExp(`^${name}=(.+)$`, "m").exec(file);
  return m ? m[1].trim() : null;
}

const stamp = Date.now();
let passed = 0;
const failures = [];

function section(name) {
  process.stdout.write(`\n\x1b[1m${name}\x1b[0m\n`);
}
function check(label, condition, detail) {
  if (condition) {
    passed++;
    process.stdout.write(`  \x1b[32m✓\x1b[0m ${label}\n`);
  } else {
    failures.push(label);
    process.stdout.write(`  \x1b[31m✗ ${label}\x1b[0m\n`);
    if (detail !== undefined) {
      process.stdout.write(`      ${typeof detail === "string" ? detail : JSON.stringify(detail)}\n`);
    }
  }
}

/** A session-authenticated Convex function — the door a person comes through. */
async function convex(kind, path, args, token) {
  const res = await fetch(`${CLOUD}/api/${kind}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ path, args, format: "json" }),
  });
  return await res.json();
}

/** The `/v1` API — the door an agent comes through, bearer key only. */
async function api(method, path, body, key) {
  const res = await fetch(SITE + path, {
    method,
    headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function signUp(email) {
  const r = await convex("action", "auth:signIn", {
    provider: "password",
    params: { email, password: `pw-${stamp}-aaaa`, flow: "signUp" },
  });
  if (r.status !== "success") throw new Error(`sign-up failed: ${JSON.stringify(r).slice(0, 400)}`);
  return r.value.tokens.token;
}

// ------------------------------------------------------------------ sign-up

section("Sign-in lives in Ledger");
const ownerEmail = `owner-${stamp}@example.com`;
const bkEmail = `bookkeeper-${stamp}@example.com`;
const owner = await signUp(ownerEmail);
const bookkeeper = await signUp(bkEmail);
check("two people signed up against this deployment", Boolean(owner && bookkeeper));

// ------------------------------------------------------------ organization

section("Opening an organization");
const org = await convex("mutation", "organizations:provision", { name: `Fiduciary ${stamp}` }, owner);
check("provisioned", org.status === "success", JSON.stringify(org).slice(0, 200));
const ORG = org.value?.id;
check("the creator is its owner", org.value?.role === "owner");

const mine = await convex("query", "organizations:mine", {}, owner);
check("it appears in their organizations", mine.value?.[0]?.id === ORG);
check("carrying the capabilities a screen needs", (mine.value?.[0]?.capabilities ?? []).includes("credentials.manage"));
check("and nothing at all to somebody signed out", (await convex("query", "organizations:mine", {})).status === "error");

// ------------------------------------------------------------ a key that is a person

section("A key that is a person");
const ownerKeyRes = await convex(
  "mutation",
  "organizations:mintKey",
  { organizationId: ORG, name: "owner agent", scopes: ["read", "write", "admin"], expiresIn: 3600 },
  owner,
);
const ownerKey = ownerKeyRes.value?.apiKey;
check("the owner minted themselves one", typeof ownerKey === "string", JSON.stringify(ownerKeyRes).slice(0, 200));
check("and it carries an expiry", typeof ownerKeyRes.value?.expiresAt === "number");

const e1 = await api("POST", "/v1/entities", { name: "Alpha AG", jurisdiction: "CH", subdivision: "ZH" }, ownerKey);
const e2 = await api("POST", "/v1/entities", { name: "Beta AG", jurisdiction: "CH", subdivision: "ZH" }, ownerKey);
check("it opens books over /v1", e1.status < 300 && e2.status < 300, `${e1.status}/${e2.status}`);
const ENT1 = e1.body?.id;
const ENT2 = e2.body?.id;

// ------------------------------------------------------------- invitations

section("Invitations");
const invite = await convex(
  "mutation",
  "invitations:create",
  { organizationId: ORG, email: bkEmail, role: "bookkeeper", entityIds: [ENT1] },
  owner,
);
check("a bookkeeper was invited, restricted to one entity", invite.status === "success", JSON.stringify(invite).slice(0, 200));
const CODE = invite.value?.code;

const previewed = await convex("query", "invitations:preview", { code: CODE });
check("the code previews without signing in", previewed.value?.role === "bookkeeper");
check("and says nothing about the books behind it", !JSON.stringify(previewed.value).includes("ent_"));

const wrongPerson = await convex("mutation", "invitations:accept", { code: CODE }, owner);
check("somebody it is not addressed to cannot redeem it", wrongPerson.status === "error");
check("and is told which address it is for", (wrongPerson.errorMessage ?? "").includes(bkEmail));

const accepted = await convex("mutation", "invitations:accept", { code: CODE }, bookkeeper);
check("the invited person can", accepted.status === "success", JSON.stringify(accepted).slice(0, 200));
check("joining at the role offered", accepted.value?.role === "bookkeeper");
check("and a code is single use", (await convex("mutation", "invitations:accept", { code: CODE }, bookkeeper)).status === "error");

// ----------------------------------------------------------- capabilities

section("Capabilities, over /v1");
const bkKey = (
  await convex(
    "mutation",
    "organizations:mintKey",
    { organizationId: ORG, name: "bookkeeper agent", scopes: ["read", "write", "admin"], expiresIn: 3600 },
    bookkeeper,
  )
).value?.apiKey;
// Not behind `keys.manage` on purpose: gating this would mean a bookkeeper
// could never point an agent at the books they were hired to keep.
check("a bookkeeper mints their own key without an admin", typeof bkKey === "string");

check("they read the books they were given", (await api("GET", `/v1/entities/${ENT1}/accounts`, undefined, bkKey)).status === 200);
const wrote = await api("POST", `/v1/entities/${ENT1}/parties`, { name: "Kunde GmbH", kind: "customer" }, bkKey);
check("and write to them", wrote.status < 300, wrote.body?.error?.code);

const otherBooks = await api("GET", `/v1/entities/${ENT2}/accounts`, undefined, bkKey);
check("books they were not given are not found", otherBooks.status === 404, otherBooks.status);
check("indistinguishably from ones that do not exist", otherBooks.body?.error?.code === "entity_not_found");

const credential = await api("POST", `/v1/entities/${ENT1}/credentials`, { provider: "bexio", secret: "tok_1234567890ab" }, bkKey);
check("a bookkeeper cannot store a credential", credential.status === 403, credential.status);
check("and the refusal names the capability", credential.body?.error?.details?.required === "credentials.manage", JSON.stringify(credential.body?.error).slice(0, 200));
check(
  "the owner can",
  (await api("POST", `/v1/entities/${ENT1}/credentials`, { provider: "bexio", secret: "tok_1234567890ab" }, ownerKey)).status < 300,
);

check("a bookkeeper sees only their own keys", (await api("GET", "/v1/api-keys", undefined, bkKey)).body?.data?.length === 1);
check("the owner sees every key", ((await api("GET", "/v1/api-keys", undefined, ownerKey)).body?.data?.length ?? 0) >= 2);

// ------------------------------------------- the assertion this file is for

section("Permissions follow the person, not the key");
const roster = await convex("query", "organizations:members", { organizationId: ORG }, owner);
const bkUserId = roster.value.find((m) => m.email === bkEmail).userId;

const demote = await convex("mutation", "organizations:setMemberAccess", { organizationId: ORG, userId: bkUserId, role: "viewer" }, owner);
check("the owner demoted them to viewer", demote.status === "success", JSON.stringify(demote).slice(0, 200));

const afterDemote = await api("POST", `/v1/entities/${ENT1}/parties`, { name: "Zweiter Kunde", kind: "customer" }, bkKey);
check("the same key, unchanged, can no longer write", afterDemote.status === 403, afterDemote.status);
check("because the role behind it lost the capability", afterDemote.body?.error?.details?.required === "books.write");
check("and it can still read", (await api("GET", `/v1/entities/${ENT1}/accounts`, undefined, bkKey)).status === 200);

section("Removal");
check(
  "the owner removed them",
  (await convex("mutation", "invitations:removeMember", { organizationId: ORG, userId: bkUserId }, owner)).status === "success",
);
check("their key stops working at once", (await api("GET", `/v1/entities/${ENT1}/accounts`, undefined, bkKey)).status === 401);

// --------------------------------------------------------------- key expiry

section("Key expiry");
const shortLived = await api("POST", "/v1/api-keys", { name: "short", scopes: ["read"], expires_in: 60 }, ownerKey);
check("a key can be minted with a lifetime", typeof shortLived.body?.expires_at === "string", shortLived.body?.error?.code);
check("below a minute is refused", (await api("POST", "/v1/api-keys", { name: "x", expires_in: 30 }, ownerKey)).body?.error?.field === "expires_in");
check("beyond a year is refused", (await api("POST", "/v1/api-keys", { name: "x", expires_in: 40_000_000 }, ownerKey)).body?.error?.field === "expires_in");
check("omitting it gives a key that lives until revoked", (await api("POST", "/v1/api-keys", { name: "forever" }, ownerKey)).body?.expires_at === null);
check("and it works before it expires", (await api("GET", "/v1/entities", undefined, shortLived.body?.api_key)).status === 200);

if (SLOW) {
  process.stdout.write("  … waiting 62s for it to expire\n");
  await new Promise((r) => setTimeout(r, 62_000));
  const expired = await api("GET", "/v1/entities", undefined, shortLived.body?.api_key);
  check("an expired key is refused", expired.status === 401, expired.status);
  // Told apart from an unknown key: a caller whose key has simply run out needs
  // to mint another, and "not valid" sends them looking for one that is.
  check("as expired_api_key, not invalid_api_key", expired.body?.error?.code === "expired_api_key", expired.body?.error?.code);
  check("naming when it expired", (expired.body?.error?.message ?? "").includes("expired at 20"));
} else {
  process.stdout.write("  \x1b[2m· skipped the 62s expiry wait (pass --slow to include it)\x1b[0m\n");
}

// --------------------------------------------------------------- bootstrap

section("An agent provisioning itself");
// The unauthenticated route, and the one place a key appears without anybody
// having signed in. It still makes a person — a machine principal that owns the
// organization — because a key with no user behind it would mean every
// permission check downstream had to handle a caller with no role.
const boot = await api("POST", "/v1/bootstrap", { name: `Self-serve ${stamp}` });
const bootKey = boot.body?.api_key;
check("bootstrap returns a key", typeof bootKey === "string", boot.body?.error?.code);
check("which opens books", (await api("POST", "/v1/entities", { name: "Bootstrapped AG", jurisdiction: "CH" }, bootKey)).status < 300);
check(
  "and acts as an owner, not as a roleless organization",
  (await api("POST", `/v1/entities/${(await api("GET", "/v1/entities", undefined, bootKey)).body.data[0].id}/credentials`,
    { provider: "bexio", secret: "tok_1234567890ab" }, bootKey)).status < 300,
);

// ------------------------------------------------------------------- report

process.stdout.write(`\n\x1b[1m${passed} passed, ${failures.length} failed\x1b[0m\n`);
if (failures.length) {
  for (const f of failures) process.stdout.write(`  \x1b[31m✗\x1b[0m ${f}\n`);
  process.exit(1);
}
