// Inviting somebody, without a mail provider.
//
// A code rather than an email, and that is a self-hosting decision rather than
// a shortcut: requiring a transactional-mail account to add a second bookkeeper
// would make "self-host the frontend" false for most people who try it. The
// admin copies a link out of the members page and sends it however they already
// talk to that person.
//
// The code IS the credential, so it is 160 bits from `crypto.getRandomValues`,
// single-use, and expiring. `preview` deliberately reveals only the
// organization's label and the role — an invitation link is, by definition,
// opened by somebody who may not have an account yet, so that page renders
// signed out and must not leak the entity list.

import { v, ConvexError } from "convex/values";
import {
  query,
  mutation,
  action,
  internalQuery,
  internalMutation,
  type QueryCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import { getAuthUserId } from "@convex-dev/auth/server";
import type { Id } from "./_generated/dataModel";
import { ROLES, type Role } from "./lib/access";

const TTL_MS = 14 * 24 * 60 * 60 * 1000;

const roleValidator = v.union(v.literal("admin"), v.literal("member"), v.literal("viewer"));

/** URL-safe, unambiguous, and not derived from anything about the invitation.
 *  Base32 without I/L/O/U so a code read down a phone line survives. */
function newCode(): string {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

/** A `QueryCtx` is enough: a `MutationCtx` is assignable to it, so one helper
 *  serves both callers without either widening to `any`. */
async function requireAdmin(
  ctx: QueryCtx,
  userId: Id<"users">,
  connectionId: Id<"connections">,
) {
  const membership = await ctx.db
    .query("memberships")
    .withIndex("by_user_connection", (q) =>
      q.eq("userId", userId).eq("connectionId", connectionId),
    )
    .unique();
  if (!membership || membership.role !== "admin") {
    throw new ConvexError("Only an admin can invite people to this ledger.");
  }
  return membership;
}

export const create = mutation({
  args: {
    connectionId: v.id("connections"),
    role: roleValidator,
    /** Omit for "every entity", including ones created later. An EMPTY array is
     *  a real answer meaning none — see `lib/access.ts`. */
    entityIds: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args): Promise<{ code: string }> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Not signed in.");
    await requireAdmin(ctx, userId, args.connectionId);
    if (!ROLES.includes(args.role as Role)) throw new ConvexError("Unknown role.");

    const code = newCode();
    await ctx.db.insert("invites", {
      connectionId: args.connectionId,
      code,
      role: args.role,
      entityIds: args.entityIds,
      createdBy: userId,
      createdAt: Date.now(),
      expiresAt: Date.now() + TTL_MS,
    });
    return { code };
  },
});

export const listOpen = query({
  args: { connectionId: v.id("connections") },
  handler: async (ctx, { connectionId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const membership = await ctx.db
      .query("memberships")
      .withIndex("by_user_connection", (q) =>
        q.eq("userId", userId).eq("connectionId", connectionId),
      )
      .unique();
    if (!membership || membership.role !== "admin") return [];

    const now = Date.now();
    return (
      await ctx.db
        .query("invites")
        .withIndex("by_connection", (q) => q.eq("connectionId", connectionId))
        .collect()
    )
      .filter((i) => !i.redeemedBy && i.expiresAt > now)
      .map((i) => ({
        _id: i._id,
        code: i.code,
        role: i.role,
        entityIds: i.entityIds ?? null,
        expiresAt: i.expiresAt,
      }));
  },
});

export const revoke = mutation({
  args: { inviteId: v.id("invites") },
  handler: async (ctx, { inviteId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Not signed in.");
    const invite = await ctx.db.get(inviteId);
    if (!invite) return;
    await requireAdmin(ctx, userId, invite.connectionId);
    await ctx.db.delete(inviteId);
  },
});

/** What an unredeemed code says about itself, to somebody who may be signed
 *  out. The organization's label and the role, and nothing else — no entity
 *  names, no member list, no base URL. */
export const preview = query({
  args: { code: v.string() },
  handler: async (ctx, { code }) => {
    const invite = await ctx.db
      .query("invites")
      .withIndex("by_code", (q) => q.eq("code", code))
      .unique();
    if (!invite) return { state: "unknown" as const };
    if (invite.redeemedBy) return { state: "used" as const };
    if (invite.expiresAt < Date.now()) return { state: "expired" as const };
    const connection = await ctx.db.get(invite.connectionId);
    return {
      state: "open" as const,
      name: connection?.name ?? "a ledger",
      role: invite.role as Role,
    };
  },
});

export const byCode = internalQuery({
  args: { code: v.string() },
  handler: async (ctx, { code }) =>
    await ctx.db
      .query("invites")
      .withIndex("by_code", (q) => q.eq("code", code))
      .unique(),
});

export const completeRedemption = internalMutation({
  args: {
    inviteId: v.id("invites"),
    userId: v.id("users"),
    apiKey: v.string(),
    apiKeyId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const invite = await ctx.db.get(args.inviteId);
    if (!invite) throw new ConvexError("That invitation no longer exists.");
    // Re-checked inside the mutation rather than trusted from the action:
    // between the action's read and this write, the same code could have been
    // redeemed by somebody else. Single-use has to be decided transactionally
    // or it is not single-use.
    if (invite.redeemedBy) throw new ConvexError("That invitation has already been used.");
    if (invite.expiresAt < Date.now()) throw new ConvexError("That invitation has expired.");

    await ctx.db.insert("memberships", {
      userId: args.userId,
      connectionId: invite.connectionId,
      role: invite.role,
      entityIds: invite.entityIds,
      apiKey: args.apiKey,
      apiKeyId: args.apiKeyId,
      createdAt: Date.now(),
    });
    await ctx.db.patch(args.inviteId, { redeemedBy: args.userId, redeemedAt: Date.now() });
    return invite.connectionId;
  },
});

/**
 * Redeem a code: mint this person their own Ledger key, then record the
 * membership.
 *
 * An action, because minting the key is an HTTP call to Ledger. The key is
 * obtained BEFORE the membership is written, so a failure to reach Ledger
 * leaves no membership that cannot make a request — the opposite order gives a
 * member who is listed, can sign in, and gets an error on every page.
 */
export const redeem = action({
  args: { code: v.string() },
  handler: async (ctx, { code }): Promise<{ connectionId: Id<"connections"> }> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Sign in first, then open the invitation link again.");

    const invite = await ctx.runQuery(internal.invites.byCode, { code });
    if (!invite) throw new ConvexError("That invitation link isn't valid.");
    if (invite.redeemedBy) throw new ConvexError("That invitation has already been used.");
    if (invite.expiresAt < Date.now()) throw new ConvexError("That invitation has expired.");

    const existing = await ctx.runQuery(internal.ledger.membershipFor, {
      userId,
      connectionId: invite.connectionId,
    });
    // Already a member: nothing to mint and nothing to change. Consuming the
    // code here would burn it for the person it was meant for.
    if (existing) return { connectionId: invite.connectionId };

    const { apiKey, apiKeyId } = await ctx.runAction(internal.ledger.issueKey, {
      connectionId: invite.connectionId,
      role: invite.role,
      label: `Ledger web — ${invite.role}`,
    });

    const connectionId: Id<"connections"> = await ctx.runMutation(
      internal.invites.completeRedemption,
      { inviteId: invite._id, userId, apiKey, apiKeyId },
    );
    return { connectionId };
  },
});
