// What this app stores, which is as close to nothing as it can be.
//
// THE BOOKS ARE NOT HERE. Every invoice, account, journal line and report lives
// in a Ledger deployment and is read over its public HTTP API. This deployment
// holds three things Ledger has no concept of — a person, which Ledger
// deployment they are pointed at, and which of that organization's entities
// they may look at — and stops there. Nothing accounting-shaped is allowed into
// this schema: the moment a balance is cached here, there are two answers to
// "what is the balance" and one of them is stale.
//
// That is also what makes this directory liftable. Point `connections.baseUrl`
// at someone else's Ledger and the app works unchanged, because there is no
// shared database and no shared code — only the API contract.

import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { authTables } from "@convex-dev/auth/server";

export default defineSchema({
  // users, authAccounts, authSessions, authVerificationCodes, … — owned by
  // @convex-dev/auth. Never written to directly.
  ...authTables,

  /**
   * One Ledger deployment, plus one organization inside it.
   *
   * The pair is the unit because an API key IS an organization: Ledger resolves
   * a key to exactly one, and there is no call that crosses from one to
   * another. So "which Ledger, and who am I there" is one fact with one
   * lifetime, and splitting it into two tables would only create the invalid
   * state where a URL has no key.
   */
  connections: defineTable({
    /** Origin only, no trailing slash and no path — `https://foo.convex.site`.
     *  Normalized on the way in (`lib/url.ts`) so two people typing the same
     *  deployment differently still land on one row. */
    baseUrl: v.string(),
    /** What the person called it. Ledger's organization name is also fetched,
     *  but this is what the switcher shows, because a firm running staging and
     *  production against one org needs to tell them apart. */
    name: v.string(),
    /** The Ledger organization id (`org_…`), read back from the key at connect
     *  time. Stored so a second connection to the same org can be recognised
     *  rather than silently duplicated. */
    organizationId: v.optional(v.string()),

    /** THE ADMIN KEY, and the reason nothing in this file may become public.
     *
     *  It is only ever read inside `convex/ledger.ts`, by an action, and the
     *  value is never part of any query's return type — a query that returned
     *  it would be callable from the browser by anyone signed in, which is the
     *  whole attack. Minting a per-member key needs `admin` scope, so this one
     *  has it; members get their own, narrower keys (see `memberships`). */
    adminKey: v.string(),

    createdBy: v.id("users"),
    createdAt: v.number(),
  })
    .index("by_base_url", ["baseUrl"])
    .index("by_creator", ["createdBy"]),

  /**
   * A person's access to one connection.
   *
   * `entityIds` is the user↔entity link the product is built around, and it is
   * enforced HERE — in `ledger.ts`, on the path of every request — not by
   * Ledger. Ledger's keys are organization-scoped by design: there is no
   * per-entity key to mint, so an org key can always read every entity in that
   * org. This app's guarantee is therefore exactly this: the key never reaches
   * the browser, and the only code that can use it refuses a path outside the
   * allowlist. Anyone holding a raw Ledger key sees the whole organization, as
   * Ledger intends.
   */
  memberships: defineTable({
    userId: v.id("users"),
    connectionId: v.id("connections"),

    /** `admin` may connect, invite and revoke; `member` may write; `viewer` may
     *  only read. It picks the scopes of `apiKey` below, so it is a real
     *  boundary in Ledger and not only a hidden button here. */
    role: v.union(v.literal("admin"), v.literal("member"), v.literal("viewer")),

    /** Ledger entity ids (`ent_…`) this person may reach. `undefined` means
     *  every entity in the organization, now and in future — the right default
     *  for the person who connected it, and a decision for anyone else. An
     *  EMPTY array is not the same thing and means no entity at all. */
    entityIds: v.optional(v.array(v.string())),

    /** This member's own Ledger key, minted through `POST /v1/api-keys` at the
     *  scopes their role implies. Same secrecy rule as `connections.adminKey`:
     *  actions only, never a query result. */
    apiKey: v.string(),
    /** Its `key_…` id, so revoking the membership can revoke the key too rather
     *  than leaving a live credential behind in someone else's organization. */
    apiKeyId: v.optional(v.string()),

    createdAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_connection", ["connectionId"])
    .index("by_user_connection", ["userId", "connectionId"]),

  /**
   * An unredeemed invitation, as a code rather than an email.
   *
   * Deliberately not an email flow: a self-hoster gets this app working with a
   * Convex project and nothing else, and requiring a transactional-mail
   * provider to add a second bookkeeper would make "self-host the frontend"
   * false. The admin copies a link out of the members page and sends it however
   * they already talk to that person.
   *
   * The code is the whole credential, so it is single-use, expires, and is
   * generated from `crypto.getRandomValues` (`lib/ids.ts`) rather than from
   * anything guessable.
   */
  invites: defineTable({
    connectionId: v.id("connections"),
    code: v.string(),
    role: v.union(v.literal("admin"), v.literal("member"), v.literal("viewer")),
    entityIds: v.optional(v.array(v.string())),
    createdBy: v.id("users"),
    createdAt: v.number(),
    expiresAt: v.number(),
    /** Set on redemption. The row is kept rather than deleted so the members
     *  page can say who let whom in. */
    redeemedBy: v.optional(v.id("users")),
    redeemedAt: v.optional(v.number()),
  })
    .index("by_code", ["code"])
    .index("by_connection", ["connectionId"]),
});
