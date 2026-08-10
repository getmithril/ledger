// Getting somebody into an organization.
//
// A CODE, not an email. Requiring a transactional-mail provider would put one
// more thing between a self-hoster and a working deployment, so the inviter
// copies a code out of the members screen and sends it however they already
// talk to that person.
//
// Only the HASH is stored, exactly like an API key: a leaked database row must
// not be redeemable. The plaintext exists once, in what the inviter copies.
//
// THE ADDRESS IS BINDING. Redeeming requires being signed in as the address the
// invitation names. A code that admits whoever holds it is a code that admits
// whoever it was forwarded to, and these grant access to somebody's books.

import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { hashApiKey, newApiKey, newId } from "./lib/ids";
import { assignableRoles, ROLE_META, type OrganizationRole } from "./lib/permissions";
import { requireCapability, requireUser } from "./model/session";

const INVITE_DAYS = 14;

async function organizationBy(ctx: QueryCtx | MutationCtx, publicId: string) {
  const organization = await ctx.db
    .query("organizations")
    .withIndex("by_public_id", (q) => q.eq("publicId", publicId))
    .unique();
  if (!organization) throw new ConvexError("No such organization.");
  return organization;
}

export const create = mutation({
  args: {
    organizationId: v.string(),
    email: v.string(),
    role: v.string(),
    entityIds: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const organization = await organizationBy(ctx, args.organizationId);
    const actor = await requireCapability(ctx, organization._id, "members.invite");

    const email = args.email.trim().toLowerCase();
    if (!email.includes("@")) throw new ConvexError("That is not an email address.");

    // Nobody may invite somebody above themselves — the same rule that stops a
    // privilege ladder when changing an existing member's role. An inviter with
    // only `members.invite` and no `members.manage` could otherwise create the
    // admin they are not allowed to promote.
    const allowed = assignableRoles(actor.role);
    if (!allowed.includes(args.role as OrganizationRole)) {
      throw new ConvexError(
        `A ${actor.role} cannot invite somebody as ${args.role}. Assignable: ${allowed.join(", ") || "none"}.`,
      );
    }

    const code = newApiKey("live");
    const publicId = newId("invitation");
    await ctx.db.insert("invitations", {
      publicId,
      organizationId: organization._id,
      email,
      role: args.role as OrganizationRole,
      entityIds: args.entityIds,
      tokenHash: await hashApiKey(code),
      invitedByUserId: actor.userId,
      expiresAt: Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000,
      createdAt: Date.now(),
    });

    return { id: publicId, email, role: args.role, code, expiresInDays: INVITE_DAYS };
  },
});

/** What a code is worth, before anybody signs in to use it. Deliberately thin:
 *  the organization's name and the role being offered, so somebody can tell
 *  whether they are in the right place — and nothing about its books. */
export const preview = query({
  args: { code: v.string() },
  handler: async (ctx, args) => {
    const hash = await hashApiKey(args.code);
    const row = await ctx.db
      .query("invitations")
      .withIndex("by_token_hash", (q) => q.eq("tokenHash", hash))
      .unique();
    if (!row || row.acceptedAt || row.revokedAt || row.expiresAt < Date.now()) return null;
    const organization = await ctx.db.get(row.organizationId);
    return {
      organization: organization?.name ?? null,
      email: row.email,
      role: row.role,
      roleLabel: ROLE_META[row.role].label,
    };
  },
});

export const accept = mutation({
  args: { code: v.string() },
  handler: async (ctx, args) => {
    const userId = await requireUser(ctx);
    const user = await ctx.db.get(userId);

    const hash = await hashApiKey(args.code);
    const invitation = await ctx.db
      .query("invitations")
      .withIndex("by_token_hash", (q) => q.eq("tokenHash", hash))
      .unique();

    if (!invitation) throw new ConvexError("That invitation code is not valid.");
    if (invitation.revokedAt) throw new ConvexError("That invitation was withdrawn.");
    if (invitation.acceptedAt) throw new ConvexError("That invitation has already been used.");
    if (invitation.expiresAt < Date.now()) throw new ConvexError("That invitation has expired.");

    // The binding check. Compared lowercased, because an address somebody typed
    // into an invite and the one they signed up with differ by case often
    // enough that a literal comparison would mostly be a bug.
    if ((user?.email ?? "").trim().toLowerCase() !== invitation.email) {
      throw new ConvexError(
        `That invitation is for ${invitation.email}. Sign in as that address to accept it.`,
      );
    }

    const existing = await ctx.db
      .query("members")
      .withIndex("by_organization_user", (q) =>
        q.eq("organizationId", invitation.organizationId).eq("userId", userId),
      )
      .unique();
    if (existing) throw new ConvexError("You are already in this organization.");

    await ctx.db.insert("members", {
      organizationId: invitation.organizationId,
      userId,
      role: invitation.role,
      entityIds: invitation.entityIds,
      createdAt: Date.now(),
    });

    // Kept rather than deleted, so the members screen can say who let whom in.
    await ctx.db.patch(invitation._id, { acceptedAt: Date.now(), acceptedByUserId: userId });

    const organization = await ctx.db.get(invitation.organizationId);
    await ctx.db.insert("auditLog", {
      publicId: newId("audit"),
      organizationId: invitation.organizationId,
      at: Date.now(),
      actor: `user ${userId}`,
      action: "member.join",
      resourceType: "member",
      resourceId: userId,
      summary: `Joined as ${invitation.role}.`,
    });

    return { organizationId: organization?.publicId ?? null, role: invitation.role };
  },
});

/** Remove somebody, and take their keys with them.
 *
 *  Revoking the keys is not tidiness. `dispatch.ts` already refuses a key whose
 *  membership is gone, so access stops either way — but a live row for a key
 *  that resolves to nobody is a thing somebody has to reason about during an
 *  incident, and the answer should be visible in the key list rather than
 *  inferred. */
export const removeMember = mutation({
  args: { organizationId: v.string(), userId: v.string() },
  handler: async (ctx, args) => {
    const organization = await organizationBy(ctx, args.organizationId);
    const actor = await requireCapability(ctx, organization._id, "members.manage");

    const target = await ctx.db
      .query("members")
      .withIndex("by_organization_user", (q) =>
        q.eq("organizationId", organization._id).eq("userId", args.userId as Id<"users">),
      )
      .unique();
    if (!target) throw new ConvexError("That person is not in this organization.");

    if (target.role === "owner") {
      const owners = (
        await ctx.db
          .query("members")
          .withIndex("by_organization", (q) => q.eq("organizationId", organization._id))
          .collect()
      ).filter((m) => m.role === "owner");
      if (owners.length <= 1) throw new ConvexError("An organization must keep at least one owner.");
    }

    const keys = await ctx.db
      .query("apiKeys")
      .withIndex("by_user", (q) => q.eq("userId", target.userId))
      .collect();
    for (const key of keys) {
      if (key.organizationId === organization._id && !key.revokedAt) {
        await ctx.db.patch(key._id, { revokedAt: Date.now() });
      }
    }

    await ctx.db.delete(target._id);

    await ctx.db.insert("auditLog", {
      publicId: newId("audit"),
      organizationId: organization._id,
      at: Date.now(),
      actor: `user ${actor.userId}`,
      action: "member.remove",
      resourceType: "member",
      resourceId: args.userId,
      summary: `Removed a member and revoked ${keys.length} of their key(s).`,
    });
  },
});

/** Open invitations, for the members screen. Codes are NOT returned — only the
 *  hash is stored, so the plaintext exists once, at creation, in what the
 *  inviter copied. A list that could re-show them would be a list worth
 *  stealing. */
export const listOpen = query({
  args: { organizationId: v.string() },
  handler: async (ctx, args) => {
    const organization = await organizationBy(ctx, args.organizationId);
    await requireCapability(ctx, organization._id, "members.invite");

    const rows = await ctx.db
      .query("invitations")
      .withIndex("by_organization", (q) => q.eq("organizationId", organization._id))
      .collect();

    return rows
      .filter((r) => !r.acceptedAt && !r.revokedAt && r.expiresAt > Date.now())
      .map((r) => ({
        id: r.publicId,
        email: r.email,
        role: r.role,
        entityIds: r.entityIds,
        expiresAt: r.expiresAt,
        createdAt: r.createdAt,
      }));
  },
});

/** Withdraw one. Kept rather than deleted, like an accepted one, so the screen
 *  can still account for what was offered. */
export const revoke = mutation({
  args: { organizationId: v.string(), invitationId: v.string() },
  handler: async (ctx, args) => {
    const organization = await organizationBy(ctx, args.organizationId);
    await requireCapability(ctx, organization._id, "members.invite");

    const row = await ctx.db
      .query("invitations")
      .withIndex("by_public_id", (q) => q.eq("publicId", args.invitationId))
      .unique();
    if (!row || row.organizationId !== organization._id) {
      throw new ConvexError("No such invitation.");
    }
    if (row.acceptedAt) throw new ConvexError("That invitation has already been used.");
    await ctx.db.patch(row._id, { revokedAt: Date.now() });
  },
});
