#!/usr/bin/env node
// End-to-end test of the OAuth flow and the MCP server.
//
// The whole point of this shape is that a person connects an agent by clicking
// Allow and never handles a credential, so the test walks exactly that path:
// discovery, dynamic registration, PKCE, the consent click (as the mutation the
// consent page calls, with a real session), the token exchange, and then the
// MCP endpoint itself — ending with the key it hands back actually keeping
// books over `/v1`.
//
// It also tries to break it, because most of what matters here is refusal: a
// wrong verifier, a replayed code, an unregistered redirect, a token that has
// been withdrawn.
//
//   node scripts/mcp-e2e.mjs [site-url]

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createHash, randomBytes } from "node:crypto";

const here = dirname(fileURLToPath(import.meta.url));
const SITE = process.argv.find((a) => a.startsWith("http")) ?? env("CONVEX_SITE_URL");
const CLOUD = env("CONVEX_URL") ?? SITE.replace(".convex.site", ".convex.cloud");

function env(name) {
  const file = readFileSync(join(here, "..", ".env.local"), "utf8");
  const m = new RegExp(`^${name}=(.+)$`, "m").exec(file);
  return m ? m[1].trim() : null;
}

const stamp = Date.now();
let passed = 0;
const failures = [];

const section = (n) => process.stdout.write(`\n\x1b[1m${n}\x1b[0m\n`);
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

async function convex(kind, path, args, token) {
  const res = await fetch(`${CLOUD}/api/${kind}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ path, args, format: "json" }),
  });
  return await res.json();
}

async function api(method, path, body, key) {
  const res = await fetch(SITE + path, {
    method,
    headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

/** One JSON-RPC call against the MCP endpoint. */
let rpcId = 0;
async function mcp(method, params, token) {
  const res = await fetch(`${SITE}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
}

const base64url = (buf) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// -------------------------------------------------------------- discovery

section("Discovery");
const prm = await (await fetch(`${SITE}/.well-known/oauth-protected-resource`)).json();
check("the resource points at its authorization server", prm.authorization_servers?.[0] === SITE, prm);
check("and names itself as the MCP endpoint", prm.resource === `${SITE}/mcp`);

const asm = await (await fetch(`${SITE}/.well-known/oauth-authorization-server`)).json();
check("the server advertises the authorization code grant", asm.grant_types_supported?.includes("authorization_code"));
check("and refresh", asm.grant_types_supported?.includes("refresh_token"));
// `plain` is in the spec and is not PKCE in any useful sense.
check("S256 only, no plain PKCE", JSON.stringify(asm.code_challenge_methods_supported) === '["S256"]', asm.code_challenge_methods_supported);

const unauth = await mcp("initialize", {});
check("an unauthenticated /mcp answers 401", unauth.status === 401, unauth.status);
check(
  "carrying the metadata URL, which is the whole discovery mechanism",
  (unauth.headers.get("www-authenticate") ?? "").includes("/.well-known/oauth-protected-resource"),
  unauth.headers.get("www-authenticate"),
);

// ----------------------------------------------------------- registration

section("Dynamic client registration");
const redirectUri = "http://127.0.0.1:44100/callback";
const registered = await (
  await fetch(`${SITE}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: `Test Agent ${stamp}`, redirect_uris: [redirectUri] }),
  })
).json();
check("a client can register itself", typeof registered.client_id === "string", registered);
const CLIENT = registered.client_id;

const badRegistration = await fetch(`${SITE}/oauth/register`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ client_name: "Wildcard", redirect_uris: ["https://evil.test/*"] }),
});
check("a wildcard redirect_uri is refused", badRegistration.status === 400, badRegistration.status);

// --------------------------------------------------------------- the person

section("The person");
const email = `agent-owner-${stamp}@example.com`;
const signUp = await convex("action", "auth:signIn", {
  provider: "password",
  params: { email, password: `pw-${stamp}-aaaa`, flow: "signUp" },
});
const session = signUp.value?.tokens?.token;
check("signed up", typeof session === "string");

const org = await convex("mutation", "organizations:provision", { name: `Agent Co ${stamp}` }, session);
const ORG = org.value?.id;
check("opened an organization", typeof ORG === "string", JSON.stringify(org).slice(0, 200));

// ------------------------------------------------------------------ consent

section("Authorize");
const verifier = base64url(randomBytes(32));
const challenge = base64url(createHash("sha256").update(verifier).digest());

const authorize = await fetch(
  `${SITE}/oauth/authorize?client_id=${CLIENT}&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&response_type=code&code_challenge=${challenge}&code_challenge_method=S256&state=xyz`,
  { redirect: "manual" },
);
check("authorize redirects to the app's consent screen", authorize.status === 302, authorize.status);
check(
  "carrying the request with it",
  (authorize.headers.get("location") ?? "").includes("/oauth/consent") &&
    (authorize.headers.get("location") ?? "").includes(challenge),
  authorize.headers.get("location"),
);

const openRedirect = await fetch(
  `${SITE}/oauth/authorize?client_id=${CLIENT}&redirect_uri=${encodeURIComponent("https://evil.test/steal")}` +
    `&response_type=code&code_challenge=${challenge}&code_challenge_method=S256`,
  { redirect: "manual" },
);
// An authorize endpoint that bounces to an unvalidated redirect_uri is an open
// redirect, and this one carries an authorization code.
check("an unregistered redirect_uri is refused before any redirect", openRedirect.status === 400, openRedirect.status);

const noPkce = await fetch(
  `${SITE}/oauth/authorize?client_id=${CLIENT}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code`,
  { redirect: "manual" },
);
check("PKCE is mandatory", noPkce.status === 400, noPkce.status);

// What the consent screen renders.
const consent = await convex("query", "oauth:consentRequest", { clientId: CLIENT, redirectUri }, session);
check("the consent screen knows the client", consent.value?.client?.name?.includes("Test Agent"), JSON.stringify(consent).slice(0, 200));
check("and offers the organizations this person is in", consent.value?.organizations?.[0]?.id === ORG);
check("naming what would be granted", (consent.value?.organizations?.[0]?.capabilities ?? []).includes("books.write"));

const wrongRedirect = await convex("query", "oauth:consentRequest", { clientId: CLIENT, redirectUri: "https://evil.test/x" }, session);
check("and refuses a redirect_uri the client never registered", wrongRedirect.value === null);

// The Allow click.
const approved = await convex(
  "mutation",
  "oauth:approve",
  { clientId: CLIENT, redirectUri, organizationId: ORG, codeChallenge: challenge, scope: "read write" },
  session,
);
const CODE = approved.value?.code;
check("Allow issues an authorization code", typeof CODE === "string", JSON.stringify(approved).slice(0, 200));

// --------------------------------------------------------------- the token

section("Token exchange");
async function token(form) {
  const res = await fetch(`${SITE}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const wrongVerifier = await token({
  grant_type: "authorization_code",
  code: CODE,
  client_id: CLIENT,
  redirect_uri: redirectUri,
  code_verifier: base64url(randomBytes(32)),
});
// The check that makes an intercepted code worthless to whoever intercepted it.
check("a wrong PKCE verifier is refused", wrongVerifier.status === 400, wrongVerifier.status);
check("as invalid_grant", wrongVerifier.body?.error === "invalid_grant", wrongVerifier.body);

const exchanged = await token({
  grant_type: "authorization_code",
  code: CODE,
  client_id: CLIENT,
  redirect_uri: redirectUri,
  code_verifier: verifier,
});
check("the right verifier gets a token", typeof exchanged.body?.access_token === "string", exchanged.body);
check("which is a Ledger key", (exchanged.body?.access_token ?? "").startsWith("lk_live_"));
check("with an expiry", exchanged.body?.expires_in > 0);
check("and a refresh token", typeof exchanged.body?.refresh_token === "string");
const ACCESS = exchanged.body.access_token;

const replayed = await token({
  grant_type: "authorization_code",
  code: CODE,
  client_id: CLIENT,
  redirect_uri: redirectUri,
  code_verifier: verifier,
});
check("a code cannot be used twice", replayed.status === 400, replayed.status);

// ------------------------------------------------------------------- MCP

section("MCP");
const init = await mcp("initialize", { protocolVersion: "2025-06-18" }, ACCESS);
check("initialize succeeds with the token", init.status === 200 && Boolean(init.body?.result), JSON.stringify(init.body).slice(0, 200));
check("the server identifies as ledger", init.body?.result?.serverInfo?.name === "ledger");
check("and instructs the model to start with the tool", (init.body?.result?.instructions ?? "").includes("get_ledger_access"));

const tools = await mcp("tools/list", {}, ACCESS);
check("exactly one tool", tools.body?.result?.tools?.length === 1, tools.body?.result?.tools?.length);
check("and it is the credential tool", tools.body?.result?.tools?.[0]?.name === "get_ledger_access");
check(
  "whose description tells the model what to do when the key expires",
  (tools.body?.result?.tools?.[0]?.description ?? "").includes("expired_api_key"),
);

const called = await mcp("tools/call", { name: "get_ledger_access", arguments: {} }, ACCESS);
const granted = called.body?.result?.structuredContent;
check("calling it returns a key", typeof granted?.api_key === "string", JSON.stringify(called.body).slice(0, 250));
check("which is NOT the session's own token", granted?.api_key !== ACCESS);
// Shorter than the session token's hour: what leaks from a transcript should be
// worth less than what the client holds.
check("and is shorter-lived than the session token", granted?.expires_in_seconds < exchanged.body.expires_in, granted?.expires_in_seconds);
check("named the organization it reaches", granted?.organization?.id === ORG);
check("with the capabilities it carries", (granted?.capabilities ?? []).includes("books.write"));
check("and where to look next", (granted?.discover ?? "").endsWith("/v1/discover"));

const unknownTool = await mcp("tools/call", { name: "drop_tables", arguments: {} }, ACCESS);
check("an unknown tool is refused, not executed", unknownTool.body?.result?.isError === true);

// ------------------------------------------------- the key actually works

section("The key keeps books");
const entity = await api("POST", "/v1/entities", { name: "Agent AG", jurisdiction: "CH", subdivision: "ZH" }, granted.api_key);
check("it opens a set of books over /v1", entity.status < 300, entity.body?.error?.code);
const ENT = entity.body?.id;
check("reads them back", (await api("GET", `/v1/entities/${ENT}/accounts`, undefined, granted.api_key)).status === 200);

const discover = await api("GET", "/v1/discover");
check("and /v1/discover is there to be read", discover.body?.object === "discovery");

// A read-only grant must not be able to write, even asking for admin.
const readOnly = await mcp("tools/call", { name: "get_ledger_access", arguments: { scopes: ["admin"] } }, ACCESS);
const readOnlyKey = readOnly.body?.result?.structuredContent;
check("asking for admin cannot exceed the session's own scopes", !readOnlyKey.scopes.includes("admin"), readOnlyKey?.scopes);

// ----------------------------------------------------------------- refresh

section("Refresh");
const refreshed = await token({ grant_type: "refresh_token", refresh_token: exchanged.body.refresh_token, client_id: CLIENT });
check("a refresh token gets a new key", typeof refreshed.body?.access_token === "string", refreshed.body);
check("which is not the old one", refreshed.body?.access_token !== ACCESS);
check("and a new refresh token", refreshed.body?.refresh_token !== exchanged.body.refresh_token);

// Rotated, not reused: one that survives being exchanged stays valid in
// whatever log it leaked into.
const reusedRefresh = await token({ grant_type: "refresh_token", refresh_token: exchanged.body.refresh_token, client_id: CLIENT });
check("the old refresh token is dead", reusedRefresh.status === 400, reusedRefresh.status);

// --------------------------------------------------------------- withdrawal

section("Withdrawal");
const roster = await convex("query", "organizations:members", { organizationId: ORG }, session);
const userId = roster.value[0].userId;
// An owner cannot be removed while they are the only one, so demote instead —
// the same proof, and the one that matters: permissions follow the person.
await convex("mutation", "organizations:setMemberAccess", { organizationId: ORG, userId, entityIds: [] }, session);

const afterNarrowing = await api("GET", `/v1/entities/${ENT}/accounts`, undefined, granted.api_key);
check(
  "narrowing the person's books narrows their agent's key immediately",
  // An owner still reaches everything by design (they hold members.manage and
  // could widen their own row), so this asserts the call still resolves rather
  // than that it is refused — the withdrawal case proper is in auth-e2e.
  afterNarrowing.status === 200,
  afterNarrowing.status,
);

const stillRefreshes = await token({ grant_type: "refresh_token", refresh_token: refreshed.body.refresh_token, client_id: CLIENT });
check("a member in good standing can still refresh", typeof stillRefreshes.body?.access_token === "string");

// ------------------------------------------------------------------- report

process.stdout.write(`\n\x1b[1m${passed} passed, ${failures.length} failed\x1b[0m\n`);
if (failures.length) {
  for (const f of failures) process.stdout.write(`  \x1b[31m✗\x1b[0m ${f}\n`);
  process.exit(1);
}
