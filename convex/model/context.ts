// The context every API operation runs with.
//
// `now` and `today` are captured once per request and threaded through rather
// than read from the clock wherever they are needed. Two reasons: a single
// request that books an invoice and closes a period must agree with itself
// about what day it is, and reports become reproducible in tests.

import type { GenericDatabaseReader, GenericDatabaseWriter } from "convex/server";
import type { DataModel, Doc, Id } from "../_generated/dataModel";
import { fail } from "../lib/errors";

export type ReadDb = GenericDatabaseReader<DataModel>;
export type WriteDb = GenericDatabaseWriter<DataModel>;

export type Auth = {
  organizationId: Id<"organizations">;
  apiKeyPublicId: string;
  apiKeyName: string;
  scopes: string[];
};

export type ReadCtx = {
  db: ReadDb;
  now: number;
  today: string;
  auth: Auth;
  actor: string;
};

export type WriteCtx = Omit<ReadCtx, "db"> & { db: WriteDb };

export function requireScope(ctx: ReadCtx, scope: "read" | "write" | "admin"): void {
  const held = ctx.auth.scopes;
  if (held.includes("admin")) return;
  if (scope === "read" && (held.includes("read") || held.includes("write"))) return;
  if (scope === "write" && held.includes("write")) return;
  fail("forbidden", `This API key does not have the \`${scope}\` scope.`, {
    hint: `The key has: ${held.join(", ") || "no scopes"}. Create a key with the required scope.`,
    details: { required: scope, held },
  });
}

/** Load an entity by public id and prove it belongs to the calling org.
 *  Every entity-scoped route goes through here — it is the tenancy boundary. */
export async function loadEntity(ctx: ReadCtx, entityRef: string): Promise<Doc<"entities">> {
  const entity = await ctx.db
    .query("entities")
    .withIndex("by_public_id", (q) => q.eq("publicId", entityRef))
    .unique();

  if (!entity || entity.organizationId !== ctx.auth.organizationId) {
    // Deliberately identical to a genuine 404: an entity belonging to another
    // organization must not be distinguishable from one that does not exist.
    fail("entity_not_found", `No entity with id "${entityRef}".`, {
      hint: "List the entities this key can see with GET /v1/entities.",
    });
  }
  return entity;
}

/** Thrown by a dry run after the handler has done all its work, to roll the
 *  transaction back. The result is carried out with it so the caller still
 *  sees exactly what would have been created. */
export class DryRunSignal extends Error {
  constructor(readonly result: unknown) {
    super("__LEDGER_DRY_RUN__" + JSON.stringify({ result }));
    this.name = "DryRunSignal";
  }
}

const DRY_TAG = "__LEDGER_DRY_RUN__";

export function encodeDryRun(sig: DryRunSignal): string {
  return DRY_TAG + JSON.stringify({ result: sig.result });
}

export function decodeDryRun(raw: unknown): { result: unknown } | null {
  const s = typeof raw === "string" ? raw : raw instanceof Error ? raw.message : "";
  const at = s.indexOf(DRY_TAG);
  if (at === -1) return null;
  const json = s.slice(at + DRY_TAG.length);
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      try {
        return JSON.parse(json.slice(0, i + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}
