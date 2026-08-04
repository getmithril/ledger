// Changing what somebody may reach.
//
// The two operations an admin has after inviting: narrow a member to a subset
// of the entities, or remove them. Both are mutations over this deployment's
// own tables — the entity allowlist is this app's, not Ledger's (see
// `convex/ledger.ts`) — except removal, which also asks Ledger to revoke the
// key this app minted, so a departed member's credential does not stay live in
// somebody else's organization.

import { v, ConvexError } from "convex/values";
import {
  mutation,
  action,
  internalQuery,
  internalMutation,
  type QueryCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import { getAuthUserId } from "@convex-dev/auth/server";
import type { Id } from "./_generated/dataModel";

/** A `QueryCtx` is enough — a `MutationCtx` is assignable to it — so the check
 *  is written once for both callers rather than widened to `any`. */
async function requireAdminOf(
  ctx: QueryCtx,
  userId: Id<"users">,
  connectionId: Id<"connections">,
): Promise<void> {
  const mine = await ctx.db
    .query("memberships")
    .withIndex("by_user_connection", (q) =>
      q.eq("userId", userId).eq("connectionId", connectionId),
    )
    .unique();
  if (!mine || mine.role !== "admin") throw new ConvexError("Only an admin can do that.");
}

/**
 * Set which entities a member may open.
 *
 * `entityIds: null` restores "every entity, including future ones". An empty
 * array means none, and is deliberately reachable — clearing every checkbox is
 * how an admin suspends somebody without removing them.
 */
export const setEntities = mutation({
  args: { membershipId: v.id("memberships"), entityIds: v.union(v.array(v.string()), v.null()) },
  handler: async (ctx, { membershipId, entityIds }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Not signed in.");
    const membership = await ctx.db.get(membershipId);
    if (!membership) throw new ConvexError("That member is no longer here.");
    await requireAdminOf(ctx, userId, membership.connectionId);
    await ctx.db.patch(membershipId, { entityIds: entityIds ?? undefined });
  },
});

export const forRemoval = internalQuery({
  args: { membershipId: v.id("memberships") },
  handler: async (ctx, { membershipId }) => await ctx.db.get(membershipId),
});

export const deleteMembership = internalMutation({
  args: { membershipId: v.id("memberships"), byUserId: v.id("users") },
  handler: async (ctx, { membershipId, byUserId }) => {
    const membership = await ctx.db.get(membershipId);
    if (!membership) return;
    await requireAdminOf(ctx, byUserId, membership.connectionId);

    // The last admin may not remove themselves. Not a courtesy: a connection
    // with no admin has no one who can invite, re-scope or revoke, and the only
    // recovery is a second connection with the same key — which nobody has,
    // because this app stored it and never showed it.
    if (membership.role === "admin") {
      const admins = (
        await ctx.db
          .query("memberships")
          .withIndex("by_connection", (q) => q.eq("connectionId", membership.connectionId))
          .collect()
      ).filter((m) => m.role === "admin");
      if (admins.length <= 1) {
        throw new ConvexError("This is the only admin — make somebody else an admin first.");
      }
    }
    await ctx.db.delete(membershipId);
  },
});

/**
 * Remove a member, and revoke the key this app minted for them.
 *
 * The membership goes first and the revocation is best effort, because removing
 * access must not depend on the Ledger deployment being reachable at that
 * moment. A key left live is visible and revocable in Ledger's own
 * `/v1/api-keys`; a membership that survived a failed network call is not
 * visible anywhere.
 */
export const remove = action({
  args: { membershipId: v.id("memberships") },
  handler: async (ctx, { membershipId }): Promise<void> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Not signed in.");

    const membership = await ctx.runQuery(internal.members.forRemoval, { membershipId });
    if (!membership) return;

    await ctx.runMutation(internal.members.deleteMembership, { membershipId, byUserId: userId });

    // Only keys THIS APP minted carry an `apiKeyId`. The admin who connected
    // the deployment is holding the key they pasted in themselves, and revoking
    // that one on their way out would break every other member.
    if (membership.apiKeyId) {
      await ctx.runAction(internal.ledger.revokeKey, {
        connectionId: membership.connectionId,
        apiKeyId: membership.apiKeyId,
      });
    }
  },
});
