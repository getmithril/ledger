// The connections a person belongs to, and who else belongs to them.
//
// EVERY QUERY IN THIS FILE IS PUBLIC, so no return value may contain
// `connections.adminKey` or `memberships.apiKey` — a query is callable by
// anyone signed in, and a stray spread of a whole document is how a credential
// gets published. The one function that returns a key is `raw`, which is
// `internalQuery` and reachable only from `convex/ledger.ts`.

import { v, ConvexError } from "convex/values";
import { query, mutation, internalQuery } from "./_generated/server";
import { getAuthUserId } from "@convex-dev/auth/server";
import type { Doc, Id } from "./_generated/dataModel";
import type { Role } from "./lib/access";

/** The connection with its secret, for `ledger.ts` alone. */
export const raw = internalQuery({
  args: { connectionId: v.id("connections") },
  handler: async (ctx, { connectionId }): Promise<Doc<"connections"> | null> =>
    await ctx.db.get(connectionId),
});

export type ConnectionSummary = {
  _id: Id<"connections">;
  name: string;
  baseUrl: string;
  organizationId?: string;
  role: Role;
  /** `null` means every entity in the organization — see `lib/access.ts`, where
   *  the difference between that and an empty list is the whole rule. JSON has
   *  no `undefined`, so it crosses the wire as null and is read back as
   *  "unscoped" by `lib/scope.ts`. */
  entityIds: string[] | null;
};

/** Which ledgers this person can open. The switcher, the landing redirect and
 *  the connect screen's "already connected" state all read this one list. */
export const mine = query({
  args: {},
  handler: async (ctx): Promise<ConnectionSummary[]> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const memberships = await ctx.db
      .query("memberships")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();

    const rows: ConnectionSummary[] = [];
    for (const membership of memberships) {
      const connection = await ctx.db.get(membership.connectionId);
      if (!connection) continue;
      rows.push({
        _id: connection._id,
        name: connection.name,
        baseUrl: connection.baseUrl,
        organizationId: connection.organizationId,
        role: membership.role,
        entityIds: membership.entityIds ?? null,
      });
    }
    return rows.sort((a, b) => a.name.localeCompare(b.name));
  },
});

/** Everyone with access to one connection. Admin-only, because the list of who
 *  can see a firm's books is itself something only an admin should read. */
export const members = query({
  args: { connectionId: v.id("connections") },
  handler: async (ctx, { connectionId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const mine = await ctx.db
      .query("memberships")
      .withIndex("by_user_connection", (q) =>
        q.eq("userId", userId).eq("connectionId", connectionId),
      )
      .unique();
    if (!mine || mine.role !== "admin") return null;

    const memberships = await ctx.db
      .query("memberships")
      .withIndex("by_connection", (q) => q.eq("connectionId", connectionId))
      .collect();

    return await Promise.all(
      memberships.map(async (m) => {
        const user = await ctx.db.get(m.userId);
        return {
          _id: m._id,
          userId: m.userId,
          email: user?.email ?? null,
          name: user?.name ?? null,
          role: m.role,
          entityIds: m.entityIds ?? null,
          isSelf: m.userId === userId,
          createdAt: m.createdAt,
        };
      }),
    );
  },
});

/** Rename a connection. The name is this app's label for it, not Ledger's
 *  organization name, which is why it can be changed without an API call. */
export const rename = mutation({
  args: { connectionId: v.id("connections"), name: v.string() },
  handler: async (ctx, { connectionId, name }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Not signed in.");
    const membership = await ctx.db
      .query("memberships")
      .withIndex("by_user_connection", (q) =>
        q.eq("userId", userId).eq("connectionId", connectionId),
      )
      .unique();
    if (!membership || membership.role !== "admin") throw new ConvexError("Only an admin can rename this.");
    const trimmed = name.trim();
    if (!trimmed) throw new ConvexError("Give it a name.");
    await ctx.db.patch(connectionId, { name: trimmed });
  },
});
