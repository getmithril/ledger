// The context every API operation runs with.
//
// `now` and `today` are captured once per request and threaded through rather
// than read from the clock wherever they are needed. Two reasons: a single
// request that books an invoice and closes a period must agree with itself
// about what day it is, and reports become reproducible in tests.

import type { GenericDatabaseReader, GenericDatabaseWriter } from "convex/server";
import type { DataModel, Doc, Id } from "../_generated/dataModel";
import { fail } from "../lib/errors";
import {
  CAPABILITY_META,
  mayReachEntity,
  ROLE_META,
  type Capability,
  type OrganizationRole,
} from "../lib/permissions";

export type ReadDb = GenericDatabaseReader<DataModel>;
export type WriteDb = GenericDatabaseWriter<DataModel>;

export type Auth = {
  organizationId: Id<"organizations">;
  apiKeyPublicId: string;
  apiKeyName: string;
  scopes: string[];
  /** The person this key acts as. Every key has one. */
  userId: Id<"users">;
  role: OrganizationRole;
  /** Already intersected with the key's scope — see `capabilitiesForKey`. The
   *  scope is a ceiling the caller chose; this is what is left after applying
   *  it to what the person actually holds. */
  capabilities: Capability[];
  /** Which books this key reaches. `undefined` is every entity in the
   *  organization; an empty array is none. */
  entityIds?: string[];
};

export type ReadCtx = {
  db: ReadDb;
  now: number;
  today: string;
  auth: Auth;
  actor: string;
};

export type WriteCtx = Omit<ReadCtx, "db"> & { db: WriteDb };

/**
 * Two gates, asked as one, because every operation already asks this one.
 *
 * The SCOPE is the ceiling the caller chose when minting the key. The
 * CAPABILITY is the floor the organization set for the person holding it. Both
 * have to pass, and the mapping between them is here rather than repeated at a
 * hundred call sites — `read` needs `books.read`, `write` needs `books.write`,
 * and the operations that do something more particular than "keep the books"
 * ask for their own capability on top with `requireCapability`.
 *
 * `admin` scope maps to no capability deliberately. The routes behind it —
 * keys, credentials, reopening a closed period — are exactly the ones where a
 * blanket answer would be wrong, so each states which capability it means.
 */
export function requireScope(ctx: ReadCtx, scope: "read" | "write" | "admin"): void {
  const held = ctx.auth.scopes;
  const satisfied =
    held.includes("admin") ||
    (scope === "read" && (held.includes("read") || held.includes("write"))) ||
    (scope === "write" && held.includes("write"));

  if (satisfied) {
    if (scope === "read") requireCapability(ctx, "books.read");
    if (scope === "write") requireCapability(ctx, "books.write");
    return;
  }

  fail("forbidden", `This API key does not have the \`${scope}\` scope.`, {
    hint: `The key has: ${held.join(", ") || "no scopes"}. Create a key with the required scope.`,
    details: { required: scope, held },
  });
}

/**
 * What this key may do, beyond what its scope allows.
 *
 * The companion to `requireScope`, and not a replacement for it: the scope is
 * the ceiling the caller chose when minting the key, this is the floor the
 * organization set for the person holding it. A call needs both.
 */
export function requireCapability(ctx: ReadCtx, capability: Capability): void {
  if (ctx.auth.capabilities.includes(capability)) return;

  const role = ctx.auth.role;
  fail("forbidden", `${ROLE_META[role]?.label ?? "This key"} cannot ${lower(CAPABILITY_META[capability].label)}.`, {
    hint:
      `This needs the \`${capability}\` capability, and the ${role} role does not carry it here. An admin ` +
      "can change which capabilities a role holds, or move the person to a role that has it.",
    details: { required: capability, role, held: ctx.auth.capabilities },
  });
}

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** Load an entity by public id and prove it belongs to the calling org.
 *  Every entity-scoped route goes through here — it is the tenancy boundary,
 *  and since a member may be restricted to some of an organization's books it
 *  is also where that restriction is enforced. One function, so a route cannot
 *  be added that forgets to ask. */
export async function loadEntity(ctx: ReadCtx, entityRef: string): Promise<Doc<"entities">> {
  const entity = await ctx.db
    .query("entities")
    .withIndex("by_public_id", (q) => q.eq("publicId", entityRef))
    .unique();

  // An entity this key may not reach is answered exactly like one that does not
  // exist, for the same reason a cross-organization entity is: the alternative
  // tells a restricted bookkeeper which of the firm's other clients are on the
  // books, which is most of what they were being kept away from.
  if (entity && !mayReachEntity(ctx.auth.role, ctx.auth.entityIds, entity.publicId)) {
    fail("entity_not_found", `No entity with id "${entityRef}".`, {
      hint: "List the entities this key can see with GET /v1/entities.",
    });
  }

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
