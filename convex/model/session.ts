// The other front door.
//
// `/v1` is reached with a bearer key and nothing else — that is the surface
// agents and integrations drive, and no route on it accepts a cookie. But a
// person signing in has no key yet, and the things they do before they have one
// (open an organization, invite somebody, mint the key itself) have to
// authenticate as a SESSION. Those are ordinary Convex functions, and this file
// is what they check.
//
// THE TWO DOORS MUST AGREE. `dispatch.ts` resolves a key to a member row and
// asks lib/permissions.ts what that member may do; everything here resolves a
// session to the same member row and asks the same question of the same
// function. A capability that is enforced on one door and not the other is a
// way in, so the rule is that neither door owns the answer — permissions.ts
// does.
//
// NOTHING HERE READS OR WRITES BOOKS. A session may administer an organization;
// it may not post a journal entry, and there is no function here that would let
// it. Bookkeeping goes through `/v1` with a key, including from the app, so
// that everything on screen stays a call somebody could have made themselves.

import { ConvexError } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { can, type Capability, type OrganizationRole } from "../lib/permissions";

export async function requireUser(ctx: QueryCtx | MutationCtx): Promise<Id<"users">> {
  const userId = await getAuthUserId(ctx);
  if (!userId) throw new ConvexError("Sign in first.");
  return userId;
}

export type Membership = {
  userId: Id<"users">;
  organizationId: Id<"organizations">;
  role: OrganizationRole;
  entityIds?: string[];
  member: Doc<"members">;
};

/** Membership in one organization, for the signed-in person. */
export async function requireMember(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
): Promise<Membership> {
  const userId = await requireUser(ctx);
  const member = await ctx.db
    .query("members")
    .withIndex("by_organization_user", (q) =>
      q.eq("organizationId", organizationId).eq("userId", userId),
    )
    .unique();
  // Deliberately the same message whether the organization does not exist or
  // this person is simply not in it — the alternative confirms the existence of
  // organizations to people outside them.
  if (!member) throw new ConvexError("No such organization.");
  return { userId, organizationId, role: member.role, entityIds: member.entityIds, member };
}

/** Membership plus a specific capability, resolved against the organization's
 *  own role configuration. The error names the capability, so a denied action
 *  is debuggable without reading the permission matrix. */
export async function requireCapability(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
  capability: Capability,
): Promise<Membership> {
  const membership = await requireMember(ctx, organizationId);
  const organization = await ctx.db.get(organizationId);
  if (!can(membership.role, capability, organization?.rolePermissions)) {
    throw new ConvexError(
      `Your role (${membership.role}) is not allowed to do this (${capability}). ` +
        "An admin can change that in the organization's role settings.",
    );
  }
  return membership;
}
