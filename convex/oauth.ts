// OAuth 2.1, so nobody has to handle a key.
//
// THE POINT OF ALL OF THIS is that a person connects an agent by clicking Allow
// in a browser they are already signed into, and never sees, copies or stores a
// credential. That is the whole difference between this and pasting a key into
// a config file, and it is why the flow is worth its weight.
//
// WHAT IT ISSUES IS AN ORDINARY API KEY. Short-lived, minted for the person who
// clicked Allow, resolved by `dispatch.ts` exactly like one minted in the app —
// there is no second kind of token and nothing extra on the request path. An
// OAuth-issued key and a session-issued key differ in how they were asked for
// and in nothing else, which is what keeps one permission model rather than two.
//
// THE PIECES, in the order a client meets them:
//
//   /.well-known/oauth-protected-resource   where the authorization server is
//   /.well-known/oauth-authorization-server what it supports
//   POST /oauth/register                    the client registers itself
//   GET  /oauth/authorize                   → the app's consent screen
//   POST /oauth/token                       code + verifier → a key
//
// Registration is open on purpose (RFC 7591). Registering is not authorizing:
// what a client can reach is decided by the person on the consent screen, and an
// MCP client that has to be added to an allowlist by hand is one nobody can
// connect.

import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery, mutation, query } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { hashApiKey, keyPrefix, newApiKey, newId } from "./lib/ids";
import { capabilitiesForKey } from "./lib/permissions";
import { getAuthUserId } from "@convex-dev/auth/server";
import { requireMember } from "./model/session";

/** Long enough that a code cannot be guessed inside its lifetime, short enough
 *  to fit a query string comfortably. */
function randomToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** PKCE S256: base64url of the SHA-256 of the verifier. Compared against what
 *  the client sent at authorize time — which is what makes a code intercepted
 *  on the redirect worthless to whoever intercepted it. */
async function s256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  let binary = "";
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Codes live minutes, not hours: the window between a redirect and a token
 *  call is a network round trip. */
const CODE_TTL_MS = 5 * 60 * 1000;
/** How long an issued key lasts before the client must refresh. */
const ACCESS_TTL_SECONDS = 60 * 60;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const ALLOWED_SCOPES = ["read", "write", "admin"];

function parseScopes(raw: string | undefined): string[] {
  const asked = (raw ?? "read write").split(/[\s,]+/).filter(Boolean);
  const kept = asked.filter((s) => ALLOWED_SCOPES.includes(s));
  return kept.length ? kept : ["read"];
}

// ------------------------------------------------------------- registration

export const registerClient = internalMutation({
  args: { name: v.string(), redirectUris: v.array(v.string()) },
  handler: async (ctx, args) => {
    // A client with no redirect URI has nowhere to send anybody, and one with a
    // wildcard is an open redirect wearing a registration form.
    const redirectUris = args.redirectUris.filter((u) => /^https?:\/\//.test(u) && !u.includes("*"));
    if (redirectUris.length === 0) {
      throw new ConvexError("At least one absolute http(s) redirect_uri is required.");
    }
    const clientId = `mcp_${randomToken().slice(0, 32)}`;
    await ctx.db.insert("oauthClients", {
      clientId,
      name: args.name.slice(0, 200) || "An MCP client",
      redirectUris,
      createdAt: Date.now(),
    });
    return { clientId, redirectUris };
  },
});

export const clientByIdInternal = internalQuery({
  args: { clientId: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("oauthClients")
      .withIndex("by_client_id", (q) => q.eq("clientId", args.clientId))
      .unique();
    return row ? { clientId: row.clientId, name: row.name, redirectUris: row.redirectUris } : null;
  },
});

// ----------------------------------------------------------------- consent

/** What the consent screen renders. Session-authenticated: it runs in the app,
 *  for somebody already signed in.
 *
 *  It returns the organizations this person belongs to, because "allow access
 *  to my books" is meaningless until you say whose — a fiduciary keeping books
 *  for forty companies is connecting an agent to one organization, not to
 *  everything they can see. */
export const consentRequest = query({
  args: { clientId: v.string(), redirectUri: v.string() },
  handler: async (ctx, args) => {
    // Null rather than a throw when nobody is signed in. The consent page is
    // PUBLIC — an MCP client sends people there directly, and some of them will
    // not have signed in yet — so this runs on a signed-out render and must
    // answer it rather than blow the page up. The page shows a sign-in link
    // that carries the whole request through.
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;

    const client = await ctx.db
      .query("oauthClients")
      .withIndex("by_client_id", (q) => q.eq("clientId", args.clientId))
      .unique();
    if (!client) return null;
    if (!client.redirectUris.includes(args.redirectUri)) return null;

    const members = await ctx.db
      .query("members")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();

    const organizations = [];
    for (const member of members) {
      const organization = await ctx.db.get(member.organizationId);
      if (!organization) continue;
      organizations.push({
        id: organization.publicId,
        name: organization.name,
        role: member.role,
        // What the agent would actually be able to do, which is the sentence
        // the consent screen has to be able to write truthfully.
        capabilities: [...capabilitiesForKey(member.role, ["admin"], organization.rolePermissions)],
        entityCount: member.entityIds?.length ?? null,
      });
    }

    return { client: { id: client.clientId, name: client.name }, organizations };
  },
});

/** The Allow click. Issues nothing but a code — the key is minted at the token
 *  endpoint, against a verifier this browser never saw. */
export const approve = mutation({
  args: {
    clientId: v.string(),
    redirectUri: v.string(),
    organizationId: v.string(),
    codeChallenge: v.string(),
    scope: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const client = await ctx.db
      .query("oauthClients")
      .withIndex("by_client_id", (q) => q.eq("clientId", args.clientId))
      .unique();
    if (!client) throw new ConvexError("Unknown client.");
    // Re-checked here and not only at authorize: this is the mutation that
    // creates the credential, so it must not trust a parameter that travelled
    // through a browser to reach it.
    if (!client.redirectUris.includes(args.redirectUri)) {
      throw new ConvexError("That redirect_uri is not registered for this client.");
    }
    if (!args.codeChallenge) throw new ConvexError("A PKCE code_challenge is required.");

    const organization = await ctx.db
      .query("organizations")
      .withIndex("by_public_id", (q) => q.eq("publicId", args.organizationId))
      .unique();
    if (!organization) throw new ConvexError("No such organization.");

    // Proves the person clicking Allow is actually in the organization they
    // picked, rather than one whose id they were handed.
    const membership = await requireMember(ctx, organization._id);

    const code = randomToken();
    await ctx.db.insert("oauthCodes", {
      code,
      clientId: args.clientId,
      userId: membership.userId,
      organizationId: organization._id,
      redirectUri: args.redirectUri,
      codeChallenge: args.codeChallenge,
      scopes: parseScopes(args.scope),
      expiresAt: Date.now() + CODE_TTL_MS,
      createdAt: Date.now(),
    });

    await ctx.db.insert("auditLog", {
      publicId: newId("audit"),
      organizationId: organization._id,
      at: Date.now(),
      actor: `user ${membership.userId}`,
      action: "oauth.approve",
      resourceType: "oauth_client",
      resourceId: args.clientId,
      summary: `Allowed "${client.name}" to act as them.`,
    });

    return { code };
  },
});

// ------------------------------------------------------------------- tokens

/** Mint the key an access token IS. Shared by both grants so a refreshed key
 *  and a freshly authorized one cannot differ. */
async function issue(
  ctx: { db: any },
  input: {
    clientId: string;
    userId: Id<"users">;
    organizationId: Id<"organizations">;
    scopes: string[];
    clientName: string;
  },
) {
  const key = newApiKey("live");
  const expiresAt = Date.now() + ACCESS_TTL_SECONDS * 1000;
  await ctx.db.insert("apiKeys", {
    publicId: newId("apiKey"),
    organizationId: input.organizationId,
    userId: input.userId,
    name: input.clientName,
    keyHash: await hashApiKey(key),
    prefix: keyPrefix(key),
    scopes: input.scopes,
    createdAt: Date.now(),
    expiresAt,
  });

  const refresh = randomToken();
  await ctx.db.insert("oauthRefreshTokens", {
    tokenHash: await hashApiKey(refresh),
    clientId: input.clientId,
    userId: input.userId,
    organizationId: input.organizationId,
    scopes: input.scopes,
    expiresAt: Date.now() + REFRESH_TTL_MS,
    createdAt: Date.now(),
  });

  return {
    access_token: key,
    token_type: "Bearer",
    expires_in: ACCESS_TTL_SECONDS,
    refresh_token: refresh,
    scope: input.scopes.join(" "),
  };
}

export const exchangeCode = internalMutation({
  args: {
    code: v.string(),
    clientId: v.string(),
    redirectUri: v.string(),
    codeVerifier: v.string(),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("oauthCodes")
      .withIndex("by_code", (q) => q.eq("code", args.code))
      .unique();

    if (!row) return { error: "invalid_grant", description: "That authorization code is not valid." };
    // A code presented twice is either a bug or a replay, and both are answered
    // the same way. The row is kept rather than deleted so this stays true.
    if (row.usedAt) return { error: "invalid_grant", description: "That code has already been used." };
    if (row.expiresAt < Date.now()) return { error: "invalid_grant", description: "That code has expired." };
    if (row.clientId !== args.clientId) return { error: "invalid_grant", description: "That code was issued to another client." };
    if (row.redirectUri !== args.redirectUri) return { error: "invalid_grant", description: "redirect_uri does not match the one authorized." };

    if ((await s256(args.codeVerifier)) !== row.codeChallenge) {
      return { error: "invalid_grant", description: "The PKCE verifier does not match." };
    }

    await ctx.db.patch(row._id, { usedAt: Date.now() });

    const client = await ctx.db
      .query("oauthClients")
      .withIndex("by_client_id", (q) => q.eq("clientId", args.clientId))
      .unique();

    return await issue(ctx, {
      clientId: args.clientId,
      userId: row.userId,
      organizationId: row.organizationId,
      scopes: row.scopes,
      clientName: client?.name ?? "MCP client",
    });
  },
});

export const exchangeRefresh = internalMutation({
  args: { refreshToken: v.string(), clientId: v.string() },
  handler: async (ctx, args) => {
    const hash = await hashApiKey(args.refreshToken);
    const row = await ctx.db
      .query("oauthRefreshTokens")
      .withIndex("by_token_hash", (q) => q.eq("tokenHash", hash))
      .unique();

    if (!row || row.revokedAt) return { error: "invalid_grant", description: "That refresh token is not valid." };
    if (row.expiresAt < Date.now()) return { error: "invalid_grant", description: "That refresh token has expired." };
    if (row.clientId !== args.clientId) return { error: "invalid_grant", description: "That token was issued to another client." };

    // The membership is the authority, still. Somebody removed from the
    // organization cannot refresh their way back in.
    const member = await ctx.db
      .query("members")
      .withIndex("by_organization_user", (q) =>
        q.eq("organizationId", row.organizationId).eq("userId", row.userId),
      )
      .unique();
    if (!member) return { error: "invalid_grant", description: "That access has been withdrawn." };

    // Rotated, not reused: a refresh token that survives being exchanged stays
    // valid in whatever log it leaked into.
    await ctx.db.patch(row._id, { revokedAt: Date.now() });

    const client = await ctx.db
      .query("oauthClients")
      .withIndex("by_client_id", (q) => q.eq("clientId", args.clientId))
      .unique();

    return await issue(ctx, {
      clientId: args.clientId,
      userId: row.userId,
      organizationId: row.organizationId,
      scopes: row.scopes,
      clientName: client?.name ?? "MCP client",
    });
  },
});
