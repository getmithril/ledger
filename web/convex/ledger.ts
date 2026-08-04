// THE SECURITY BOUNDARY. Everything the browser learns about a set of books
// comes through `request` below, and nothing else in this app calls Ledger.
//
// Three things are true here and nowhere else:
//
//   1. The API key never leaves the server. It is read by an action, through
//      `internal` queries the browser cannot call, and is not part of any
//      public function's return type. A query that returned it would be
//      callable by anyone signed in — that is the whole attack, and the reason
//      `connections.adminKey` and `memberships.apiKey` are only ever touched
//      from here.
//
//   2. The entity allowlist is enforced on the PATH, before the fetch. Ledger's
//      keys are organization-scoped by design — there is no per-entity key to
//      mint — so a member's key can technically read every entity in the org.
//      What stops it is that the only code holding that key refuses to send a
//      path outside `memberships.entityIds`. The README says this plainly: the
//      boundary is this app's, not Ledger's, and anybody handed a raw Ledger
//      key sees the whole organization.
//
//   3. The method is checked against the role's scopes before the request, not
//      only after. Ledger would reject the write itself — a viewer's key has
//      only `read` — but failing here means the error says "you have read-only
//      access" instead of surfacing Ledger's 403 about a key the person never
//      knew existed.
//
// Deliberately ACTIONS and not queries. The books are somebody else's database,
// reachable only over HTTP, so there is no reactive subscription to be had, and
// faking one by caching responses into tables would put a second, stale answer
// to "what is the balance" inside this deployment.

import { v, ConvexError } from "convex/values";
import { action, internalAction, internalQuery, internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { getAuthUserId } from "@convex-dev/auth/server";
import type { Id } from "./_generated/dataModel";
import { apiUrl, entityIdOf, normalizeBaseUrl } from "./lib/url";
import { mayReachEntity, ROLE_META, type Role } from "./lib/access";

const READ_METHODS = new Set(["GET", "HEAD"]);

/** What Ledger answered, verbatim.
 *
 *  The status and the parsed body both come back rather than throwing on 4xx,
 *  because a Ledger error IS the documentation — it carries `code`, `message`,
 *  `hint` and the offending `field`, and a thrown Error would flatten all four
 *  into one string. `components/ledger/ApiError.tsx` renders them. */
export type LedgerResponse = { status: number; body: unknown };

/** One entity, as the switcher and the landing redirect need it. */
export type EntitySummary = {
  id: string;
  name: string;
  jurisdiction: string;
  functional_currency: string;
};

// ---------------------------------------------------------------- internals

export const membershipFor = internalQuery({
  args: { userId: v.id("users"), connectionId: v.id("connections") },
  handler: async (ctx, { userId, connectionId }) => {
    const membership = await ctx.db
      .query("memberships")
      .withIndex("by_user_connection", (q) =>
        q.eq("userId", userId).eq("connectionId", connectionId),
      )
      .unique();
    if (!membership) return null;
    const connection = await ctx.db.get(connectionId);
    if (!connection) return null;
    return { membership, connection };
  },
});

export const insertConnection = internalMutation({
  args: {
    baseUrl: v.string(),
    name: v.string(),
    organizationId: v.optional(v.string()),
    adminKey: v.string(),
    userId: v.id("users"),
  },
  handler: async (ctx, args): Promise<Id<"connections">> => {
    const now = Date.now();
    const connectionId = await ctx.db.insert("connections", {
      baseUrl: args.baseUrl,
      name: args.name,
      organizationId: args.organizationId,
      adminKey: args.adminKey,
      createdBy: args.userId,
      createdAt: now,
    });
    // Whoever connected it is its admin over every entity — `entityIds` left
    // unset rather than enumerated, so entities created later are theirs too.
    await ctx.db.insert("memberships", {
      userId: args.userId,
      connectionId,
      role: "admin",
      apiKey: args.adminKey,
      createdAt: now,
    });
    return connectionId;
  },
});

/** Fetch a Ledger path with a key, and parse. The one place a `fetch` to
 *  another deployment is written, so the "did this even reach Ledger" case is
 *  handled once instead of at four call sites. */
async function call(
  baseUrl: string,
  apiKey: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<LedgerResponse> {
  const method = (init.method ?? "GET").toUpperCase();
  const response = await fetch(apiUrl(baseUrl, path), {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const text = await response.text();
  try {
    return { status: response.status, body: text ? JSON.parse(text) : null };
  } catch {
    // A non-JSON body from a /v1 route means the request never reached Ledger
    // — a proxy's error page, a tunnel's 502. Say so, rather than letting the
    // caller destructure `undefined`.
    return {
      status: 502,
      body: {
        error: {
          code: "bad_gateway",
          message: `${baseUrl} did not return JSON (HTTP ${response.status}).`,
          hint: "Check that the Ledger URL is right and the deployment is up.",
        },
      },
    };
  }
}

// ------------------------------------------------------------- the one call

/**
 * Call Ledger as the signed-in person.
 *
 * `path` is a full API path including the leading `/v1`, exactly as it appears
 * in `GET /v1/discover` — the app never assembles URLs from parts, so reaching
 * a new endpoint needs no change here.
 */
export const request = action({
  args: {
    connectionId: v.id("connections"),
    path: v.string(),
    method: v.optional(v.string()),
    body: v.optional(v.any()),
  },
  handler: async (ctx, args): Promise<LedgerResponse> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Not signed in.");

    const found = await ctx.runQuery(internal.ledger.membershipFor, {
      userId,
      connectionId: args.connectionId,
    });
    // One message for "no such connection" and for "not a member of it", so a
    // signed-in stranger cannot use the difference to learn that a given
    // connection id exists.
    if (!found) throw new ConvexError("You don't have access to that ledger.");
    const { membership, connection } = found;

    const method = (args.method ?? "GET").toUpperCase();
    if (!READ_METHODS.has(method) && !ROLE_META[membership.role as Role].scopes.includes("write")) {
      throw new ConvexError("You have read-only access to this ledger.");
    }

    // ── The allowlist, on the path ──────────────────────────────────────
    const entityId = entityIdOf(args.path);
    if (entityId && !mayReachEntity(membership.entityIds, entityId)) {
      throw new ConvexError("You don't have access to that entity.");
    }
    // `/v1/entities` itself is not entity-scoped and would list the whole
    // organization. It is allowed through and FILTERED on the way back
    // (`entities` below) rather than blocked, because the switcher needs the
    // names of the entities this person does have.

    return await call(connection.baseUrl, membership.apiKey, args.path, {
      method,
      body: args.body,
    });
  },
});

/**
 * The entities this person may open.
 *
 * Its own action rather than a `request` call, because it is the one list that
 * must be FILTERED instead of forwarded: `GET /v1/entities` answers for the
 * whole organization, which is correct for an API key and wrong for a member
 * scoped to two of eleven companies. Doing it here means the switcher, the
 * landing redirect and the members page cannot disagree.
 */
export const entities = action({
  args: { connectionId: v.id("connections") },
  handler: async (ctx, args): Promise<EntitySummary[]> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Not signed in.");

    const found = await ctx.runQuery(internal.ledger.membershipFor, {
      userId,
      connectionId: args.connectionId,
    });
    if (!found) throw new ConvexError("You don't have access to that ledger.");

    const response = await call(
      found.connection.baseUrl,
      found.membership.apiKey,
      "/v1/entities?limit=500",
    );
    if (response.status !== 200) return [];
    const rows = ((response.body as { data?: EntitySummary[] } | null)?.data ?? []) as EntitySummary[];
    return rows.filter((e) => mayReachEntity(found.membership.entityIds, e.id));
  },
});

// ----------------------------------------------------------------- connect

/**
 * Attach an existing Ledger organization to this account.
 *
 * The key is VERIFIED before it is stored, by calling `/v1/entities` with it.
 * Storing an unchecked key would turn one typo into a connection that exists,
 * shows up in the switcher, and then fails on every page with no clue which of
 * the two fields was wrong.
 */
export const connect = action({
  args: { baseUrl: v.string(), apiKey: v.string(), name: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ connectionId: Id<"connections"> }> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Not signed in.");

    const baseUrl = normalizeBaseUrl(args.baseUrl);
    const key = args.apiKey.trim();
    if (!key) throw new ConvexError("Paste the API key.");

    const probe = await fetch(apiUrl(baseUrl, "/v1/entities?limit=1"), {
      headers: { Authorization: `Bearer ${key}` },
    }).catch(() => null);
    if (!probe) {
      throw new ConvexError(
        `Couldn't reach ${baseUrl}. Check the URL — it is the Ledger's CONVEX_SITE_URL, ` +
          `http://127.0.0.1:3211 for one running locally. A local one only answers while ` +
          `its \`npx convex dev\` is running, and only from the machine it runs on.`,
      );
    }
    if (probe.status === 401) {
      throw new ConvexError("That API key was rejected. Check it, or issue a new one with POST /v1/bootstrap.");
    }
    if (probe.status === 404) {
      throw new ConvexError(
        `${baseUrl} is reachable but has no /v1 routes, so it isn't a Ledger deployment. ` +
          "Check you haven't pasted this app's own Convex URL — the Ledger's is a different " +
          "deployment, and its endpoint ends in .convex.site.",
      );
    }
    if (!probe.ok) {
      throw new ConvexError(`${baseUrl} answered HTTP ${probe.status}. Is that a Ledger deployment?`);
    }

    return {
      connectionId: await ctx.runMutation(internal.ledger.insertConnection, {
        baseUrl,
        name: args.name?.trim() || new URL(baseUrl).host,
        adminKey: key,
        userId,
      }),
    };
  },
});

/**
 * Open a brand new organization on a Ledger deployment and connect it.
 *
 * `POST /v1/bootstrap` is unauthenticated by design — it is how an agent
 * provisions itself — so this is the whole of "sign up for bookkeeping": no key
 * to find, no console to visit. The key it returns is shown by Ledger exactly
 * once and is stored here rather than displayed, because the person is going to
 * use this app and not curl. It can still be read from Ledger's own
 * `/v1/api-keys` later if they want one for an agent.
 */
export const bootstrap = action({
  args: { baseUrl: v.string(), name: v.string(), signupToken: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ connectionId: Id<"connections"> }> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Not signed in.");

    const baseUrl = normalizeBaseUrl(args.baseUrl);
    const name = args.name.trim();
    if (!name) throw new ConvexError("Name the organization.");

    const response = await fetch(apiUrl(baseUrl, "/v1/bootstrap"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        key_name: "Ledger web",
        // Set LEDGER_SIGNUP_TOKEN on a deployment and bootstrap requires it —
        // which is how a self-hoster stops the internet opening organizations
        // on their Ledger. Only sent when given, so a deployment without one is
        // not handed an unknown field.
        ...(args.signupToken?.trim() ? { signup_token: args.signupToken.trim() } : {}),
      }),
    }).catch(() => null);
    if (!response) {
      throw new ConvexError(
        `Couldn't reach ${baseUrl}. Check the URL — it is the Ledger's CONVEX_SITE_URL, ` +
          `http://127.0.0.1:3211 for one running locally. A local one only answers while ` +
          `its \`npx convex dev\` is running, and only from the machine it runs on.`,
      );
    }

    const body = (await response.json().catch(() => null)) as
      | { id?: string; api_key?: string; error?: { message?: string; hint?: string } }
      | null;
    if (!response.ok || !body?.api_key) {
      // A 404 here almost always means the right kind of URL pointing at the
      // wrong deployment — a Convex site with no /v1 routes, most often this
      // app's OWN backend rather than the Ledger's. Ledger answers a bad route
      // with JSON carrying a `code`; Convex answers an unrouted path with
      // "No matching routes found" and no body we can parse, which is exactly
      // how the two are told apart.
      if (response.status === 404 && !body?.error) {
        throw new ConvexError(
          `${baseUrl} is reachable but has no /v1 routes, so it isn't a Ledger deployment. ` +
            "Check you haven't pasted this app's own Convex URL — the Ledger's is a different " +
            "deployment, with its own CONVEX_SITE_URL and its own port.",
        );
      }
      const message = body?.error?.message ?? `${baseUrl} answered HTTP ${response.status}.`;
      throw new ConvexError(body?.error?.hint ? `${message} ${body.error.hint}` : message);
    }

    return {
      connectionId: await ctx.runMutation(internal.ledger.insertConnection, {
        baseUrl,
        name,
        organizationId: body.id,
        adminKey: body.api_key,
        userId,
      }),
    };
  },
});

/**
 * Mint a Ledger API key at the scopes a role implies.
 *
 * This is what makes `viewer` real rather than cosmetic: the key stored on that
 * membership carries only `read`, so Ledger refuses a write with it even if
 * every check in this app were bypassed. `internal` because it takes an admin
 * key as an argument — it is called by `invites.redeem`, never by a browser.
 */
export const issueKey = internalAction({
  args: {
    connectionId: v.id("connections"),
    role: v.union(v.literal("admin"), v.literal("member"), v.literal("viewer")),
    label: v.string(),
  },
  handler: async (ctx, args): Promise<{ apiKey: string; apiKeyId?: string }> => {
    const connection = await ctx.runQuery(internal.connections.raw, {
      connectionId: args.connectionId,
    });
    if (!connection) throw new ConvexError("That ledger connection no longer exists.");

    const response = await call(connection.baseUrl, connection.adminKey, "/v1/api-keys", {
      method: "POST",
      body: { name: args.label, scopes: ROLE_META[args.role as Role].scopes },
    });
    const body = response.body as { id?: string; api_key?: string; error?: { message?: string } } | null;
    if (response.status !== 200 || !body?.api_key) {
      throw new ConvexError(body?.error?.message ?? `Couldn't issue an API key (HTTP ${response.status}).`);
    }
    return { apiKey: body.api_key, apiKeyId: body.id };
  },
});

/** Revoke a key this app minted, best effort.
 *
 *  Best effort on purpose: removing somebody's membership must succeed even if
 *  the Ledger deployment is unreachable at that moment, and a membership row
 *  that survives because a network call failed is the worse outcome of the two.
 *  A key left live is visible and revocable in Ledger's own `/v1/api-keys`. */
export const revokeKey = internalAction({
  args: { connectionId: v.id("connections"), apiKeyId: v.string() },
  handler: async (ctx, args): Promise<void> => {
    const connection = await ctx.runQuery(internal.connections.raw, {
      connectionId: args.connectionId,
    });
    if (!connection) return;
    await call(connection.baseUrl, connection.adminKey, `/v1/api-keys/${args.apiKeyId}`, {
      method: "DELETE",
    }).catch(() => undefined);
  },
});
