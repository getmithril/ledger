// The bridge between HTTP and the database.
//
// Convex HTTP actions cannot touch the database directly, so every request runs
// its operation through one of the two functions below. Concentrating that here
// buys three things that would otherwise have to be repeated per endpoint:
//
//   - idempotency, evaluated INSIDE the same transaction as the write, so a
//     retried request cannot interleave with the original;
//   - dry runs, implemented by doing the real work and then aborting the
//     transaction, which means a dry run validates exactly what a live call
//     would do rather than a re-implementation of it;
//   - structured errors surviving the function boundary intact.

import { ConvexError } from "convex/values";
import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { LedgerError, type LedgerErrorBody } from "./lib/errors";
import { MUTATION_OPS, QUERY_OPS } from "./api/registry";
import type { Auth, ReadCtx, WriteCtx } from "./model/context";
import type { OpInput } from "./ops/types";

const authValidator = v.object({
  organizationId: v.string(),
  apiKeyPublicId: v.string(),
  apiKeyName: v.string(),
  scopes: v.array(v.string()),
});

const inputValidator = v.object({
  params: v.record(v.string(), v.string()),
  query: v.record(v.string(), v.string()),
  body: v.any(),
});

/** Errors and dry-run results both leave a Convex function as ConvexError data;
 *  the HTTP layer tells them apart by this tag. */
export type Envelope =
  | { kind: "error"; error: LedgerErrorBody }
  | { kind: "dry_run"; result: unknown };

/** ConvexError's payload type does not admit our nested `details` record, so
 *  the envelope is cast at the single point it crosses the boundary. */
function raise(envelope: Envelope): never {
  throw new ConvexError(envelope as unknown as Record<string, never>);
}

function toEnvelope(e: unknown): never {
  if (e instanceof LedgerError) raise({ kind: "error", error: e.body });
  if (e instanceof ConvexError) throw e;

  const message = e instanceof Error ? e.message : "Unexpected error.";
  // A storage-layer rejection names our table and pastes our validator into the
  // message. That is a bug on our side leaking as if it were the caller's, so
  // it is logged in full and reported as what it is.
  if (message.includes("does not match the schema") || message.includes("not in the validator")) {
    console.error("schema rejection reached the boundary:", message);
    raise({
      kind: "error",
      error: {
        code: "internal",
        message: "A value was rejected by storage that should have been caught by validation.",
        hint:
          "This is a bug in Ledger, not in the request — please report it. " +
          "Check the field names against GET /v1/discover in the meantime.",
      },
    });
  }
  raise({ kind: "error", error: { code: "internal", message } });
}

export const runQuery = internalQuery({
  args: {
    op: v.string(),
    input: inputValidator,
    auth: v.optional(authValidator),
    now: v.number(),
    today: v.string(),
  },
  handler: async (ctx, args): Promise<unknown> => {
    const handler = QUERY_OPS[args.op];
    if (!handler) {
      raise({ kind: "error", error: { code: "internal", message: `No read operation named "${args.op}".` } });
    }
    const readCtx: ReadCtx = {
      db: ctx.db,
      now: args.now,
      today: args.today,
      auth: (args.auth ?? ANONYMOUS) as unknown as Auth,
      actor: actorOf(args.auth),
    };
    try {
      return await handler(readCtx, args.input as OpInput);
    } catch (e) {
      toEnvelope(e);
    }
  },
});

export const runMutation = internalMutation({
  args: {
    op: v.string(),
    input: inputValidator,
    auth: v.optional(authValidator),
    now: v.number(),
    today: v.string(),
    dryRun: v.boolean(),
    route: v.string(),
    idempotencyKey: v.optional(v.string()),
    requestHash: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<unknown> => {
    const handler = MUTATION_OPS[args.op];
    if (!handler) {
      raise({ kind: "error", error: { code: "internal", message: `No write operation named "${args.op}".` } });
    }

    const writeCtx: WriteCtx = {
      db: ctx.db,
      now: args.now,
      today: args.today,
      auth: (args.auth ?? ANONYMOUS) as unknown as Auth,
      actor: actorOf(args.auth),
    };

    // Idempotency lives inside the transaction: the lookup and the insert of
    // the recorded response are part of the same atomic write as the operation
    // itself, so two concurrent retries cannot both slip through.
    if (args.idempotencyKey && args.auth && !args.dryRun) {
      const existing = await ctx.db
        .query("idempotencyKeys")
        .withIndex("by_org_key", (q) =>
          q
            .eq("organizationId", args.auth!.organizationId as never)
            .eq("key", args.idempotencyKey!),
        )
        .unique();
      if (existing) {
        if (existing.requestHash !== args.requestHash) {
          raise({
            kind: "error",
            error: {
              code: "idempotency_conflict",
              message: `Idempotency-Key "${args.idempotencyKey}" was already used with a different request body.`,
              hint: "Reuse a key only to retry the identical request. Use a fresh key for a different one.",
              details: { route: existing.route },
            },
          });
        }
        return { __replayed: true, response: JSON.parse(existing.responseJson) };
      }
    }

    let result: unknown;
    try {
      result = await handler(writeCtx, args.input as OpInput);
    } catch (e) {
      toEnvelope(e);
    }

    if (args.dryRun) {
      // Throwing rolls the transaction back. Everything above really happened —
      // accounts were resolved, tax was computed, the entry balanced and was
      // written — and none of it survives. That is what makes a dry run
      // trustworthy rather than an approximation.
      raise({ kind: "dry_run", result });
    }

    if (args.idempotencyKey && args.auth) {
      await ctx.db.insert("idempotencyKeys", {
        organizationId: args.auth.organizationId as never,
        key: args.idempotencyKey,
        route: args.route,
        requestHash: args.requestHash ?? "",
        responseJson: JSON.stringify(result ?? null),
        responseStatus: 200,
        createdAt: args.now,
      });
    }

    if (args.auth) {
      const key = await ctx.db
        .query("apiKeys")
        .withIndex("by_public_id", (q) => q.eq("publicId", args.auth!.apiKeyPublicId))
        .unique();
      if (key) await ctx.db.patch(key._id, { lastUsedAt: args.now });
    }

    return result;
  },
});

/** Resolve a bearer token. Separate from the dispatchers so an unauthenticated
 *  route costs no extra round-trip. */
export const resolveApiKey = internalQuery({
  args: { keyHash: v.string() },
  handler: async (ctx, args) => {
    const key = await ctx.db
      .query("apiKeys")
      .withIndex("by_hash", (q) => q.eq("keyHash", args.keyHash))
      .unique();
    if (!key || key.revokedAt) return null;
    const org = await ctx.db.get(key.organizationId);
    if (!org) return null;
    return {
      organizationId: key.organizationId as string,
      apiKeyPublicId: key.publicId,
      apiKeyName: key.name,
      scopes: key.scopes,
      organizationName: org.name,
    };
  },
});

const ANONYMOUS = {
  organizationId: "",
  apiKeyPublicId: "",
  apiKeyName: "anonymous",
  scopes: [] as string[],
};

function actorOf(auth: { apiKeyPublicId: string; apiKeyName: string } | undefined): string {
  return auth ? `${auth.apiKeyName} (${auth.apiKeyPublicId})` : "anonymous";
}
