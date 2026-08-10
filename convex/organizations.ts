// What a signed-in person does before they have a key.
//
// Session-authenticated, so these are ordinary Convex functions rather than
// `/v1` routes — see model/session.ts for why there are two doors and what
// keeps them honest. Everything here administers an organization; none of it
// touches books.

import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { hashApiKey, keyPrefix, newApiKey, newId } from "./lib/ids";
import { assignableRoles, permissionsFor, ROLE_META } from "./lib/permissions";
import { requireCapability, requireMember, requireUser } from "./model/session";

/** How long a key minted for a browser session lasts.
 *
 *  The app holds no long-lived credential any more: it mints one of these when
 *  somebody signs in and uses it for the `/v1` calls behind their screens. An
 *  hour is long enough that nothing has to renew mid-page and short enough that
 *  a key scraped out of a server log is worth very little by the time anyone
 *  reads it. */
const SESSION_KEY_SECONDS = 60 * 60;

/** The organizations this person belongs to, with what they may do in each.
 *
 *  The capability list travels with the row because every screen needs it to
 *  decide what to render, and a second round-trip per organization to ask "may
 *  I?" is a round-trip on every page load. */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUser(ctx);
    const members = await ctx.db
      .query("members")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();

    const out = [];
    for (const member of members) {
      const organization = await ctx.db.get(member.organizationId);
      if (!organization) continue;
      out.push({
        id: organization.publicId,
        name: organization.name,
        role: member.role,
        roleLabel: ROLE_META[member.role].label,
        capabilities: [...permissionsFor(member.role, organization.rolePermissions)],
        // `undefined` means every entity, now and in future. Passed through
        // rather than expanded into a list, because expanding it here would
        // freeze an answer that is supposed to keep including new books.
        entityIds: member.entityIds,
      });
    }
    return out;
  },
});

/**
 * Open an organization, and become its owner.
 *
 * This is what `POST /v1/bootstrap` was, minus the part that no longer makes
 * sense: bootstrap is anonymous and produced an organization nobody belonged
 * to, which was correct when this deployment had no people and is a stranded
 * record now. Bootstrap stays for the agent that provisions itself against a
 * fresh deployment; a person signing up comes through here.
 */
export const provision = mutation({
  args: { name: v.string() },
  handler: async (ctx, args) => {
    const userId = await requireUser(ctx);

    const name = args.name.trim();
    if (!name) throw new ConvexError("Give the organization a name.");
    if (name.length > 200) throw new ConvexError("That name is too long.");

    const publicId = newId("organization");
    const organizationId = await ctx.db.insert("organizations", {
      publicId,
      name,
      createdAt: Date.now(),
    });

    // Owner, and with no entity restriction: the person whose organization it
    // is reaches every set of books in it, including ones opened later.
    await ctx.db.insert("members", {
      organizationId,
      userId,
      role: "owner",
      createdAt: Date.now(),
    });

    await ctx.db.insert("auditLog", {
      publicId: newId("audit"),
      organizationId,
      at: Date.now(),
      actor: `user ${userId}`,
      action: "organization.create",
      resourceType: "organization",
      resourceId: publicId,
      summary: `Opened the organization "${name}".`,
    });

    return { id: publicId, name, role: "owner" as const };
  },
});

/**
 * Mint a key for YOURSELF.
 *
 * Deliberately NOT behind `keys.manage`. That capability is about other
 * people's keys, and gating this on it would mean a bookkeeper could never
 * point an agent at the books they were hired to keep — which is the product.
 * A key minted here cannot exceed what its holder already has: `dispatch.ts`
 * resolves it back to this same membership on every call, and
 * `capabilitiesForKey` intersects with the scope asked for. So this is not an
 * escalation, it is the same person with a longer arm.
 *
 * Minting one for SOMEBODY ELSE is a different act and is not possible here at
 * any role — an admin who wants an agent running as a bookkeeper invites the
 * agent as its own member instead, which leaves a name on every audit row.
 */
export const mintKey = mutation({
  args: {
    organizationId: v.string(),
    name: v.optional(v.string()),
    scopes: v.optional(v.array(v.string())),
    expiresIn: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const organization = await ctx.db
      .query("organizations")
      .withIndex("by_public_id", (q) => q.eq("publicId", args.organizationId))
      .unique();
    if (!organization) throw new ConvexError("No such organization.");

    const membership = await requireMember(ctx, organization._id);

    const scopes = args.scopes ?? ["read", "write"];
    for (const scope of scopes) {
      if (!["read", "write", "admin"].includes(scope)) {
        throw new ConvexError(`"${scope}" is not a scope. Use read, write or admin.`);
      }
    }

    const expiresIn = args.expiresIn ?? SESSION_KEY_SECONDS;
    if (!Number.isInteger(expiresIn) || expiresIn < 60 || expiresIn > 365 * 24 * 60 * 60) {
      throw new ConvexError("`expiresIn` must be between 60 seconds and a year.");
    }

    const key = newApiKey("live");
    const publicId = newId("apiKey");
    await ctx.db.insert("apiKeys", {
      publicId,
      organizationId: organization._id,
      userId: membership.userId,
      name: args.name?.trim() || "Session key",
      keyHash: await hashApiKey(key),
      prefix: keyPrefix(key),
      scopes,
      createdAt: Date.now(),
      expiresAt: Date.now() + expiresIn * 1000,
    });

    await ctx.db.insert("auditLog", {
      publicId: newId("audit"),
      organizationId: organization._id,
      at: Date.now(),
      actor: `user ${membership.userId}`,
      action: "api_key.create",
      resourceType: "api_key",
      resourceId: publicId,
      summary: `Minted a ${scopes.join(", ")} key for themselves.`,
    });

    // The only time the secret exists outside a hash.
    return { id: publicId, apiKey: key, scopes, expiresAt: Date.now() + expiresIn * 1000 };
  },
});

/** Who is in this organization. Any member may see the roster — knowing who
 *  else keeps the books is not privileged, and hiding it makes "who changed
 *  this" unanswerable from the audit log. */
export const members = query({
  args: { organizationId: v.string() },
  handler: async (ctx, args) => {
    const organization = await ctx.db
      .query("organizations")
      .withIndex("by_public_id", (q) => q.eq("publicId", args.organizationId))
      .unique();
    if (!organization) throw new ConvexError("No such organization.");
    await requireMember(ctx, organization._id);

    const rows = await ctx.db
      .query("members")
      .withIndex("by_organization", (q) => q.eq("organizationId", organization._id))
      .collect();

    const out = [];
    for (const row of rows) {
      const user = await ctx.db.get(row.userId);
      out.push({
        userId: row.userId as string,
        name: user?.name ?? null,
        email: user?.email ?? null,
        role: row.role,
        entityIds: row.entityIds,
      });
    }
    return out;
  },
});

/** Change somebody's role, or which books they reach. */
export const setMemberAccess = mutation({
  args: {
    organizationId: v.string(),
    userId: v.string(),
    role: v.optional(v.string()),
    entityIds: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const organization = await ctx.db
      .query("organizations")
      .withIndex("by_public_id", (q) => q.eq("publicId", args.organizationId))
      .unique();
    if (!organization) throw new ConvexError("No such organization.");

    const actor = await requireCapability(ctx, organization._id, "members.manage");

    const target = await ctx.db
      .query("members")
      .withIndex("by_organization_user", (q) =>
        q.eq("organizationId", organization._id).eq("userId", args.userId as Id<"users">),
      )
      .unique();
    if (!target) throw new ConvexError("That person is not in this organization.");

    const patch: { role?: typeof target.role; entityIds?: string[] } = {};

    if (args.role !== undefined && args.role !== target.role) {
      const allowed = assignableRoles(actor.role);
      if (!allowed.includes(args.role as typeof target.role)) {
        throw new ConvexError(
          `A ${actor.role} cannot grant the ${args.role} role. Assignable: ${allowed.join(", ")}.`,
        );
      }
      // The last owner must stay one, or the organization has nobody who can
      // put it right afterwards.
      if (target.role === "owner") {
        const owners = (
          await ctx.db
            .query("members")
            .withIndex("by_organization", (q) => q.eq("organizationId", organization._id))
            .collect()
        ).filter((m) => m.role === "owner");
        if (owners.length <= 1) throw new ConvexError("An organization must keep at least one owner.");
      }
      patch.role = args.role as typeof target.role;
    }

    if (args.entityIds !== undefined) patch.entityIds = args.entityIds;

    await ctx.db.patch(target._id, patch);

    await ctx.db.insert("auditLog", {
      publicId: newId("audit"),
      organizationId: organization._id,
      at: Date.now(),
      actor: `user ${actor.userId}`,
      action: "member.update",
      resourceType: "member",
      resourceId: args.userId,
      summary:
        patch.role !== undefined
          ? `Changed a member's role to ${patch.role}.`
          : "Changed which books a member reaches.",
    });
  },
});
