// Resolving references the way a caller would naturally write them.
//
// A QuickBooks-style API makes you look up an opaque id before you can post to
// an account. That is two round-trips and a place to be wrong, and it is
// especially costly for an agent, which pays for every extra call in latency
// and context. So an account reference here accepts, in order:
//
//   "acc_9f3a..."          the public id
//   "1100"                 the account code
//   "role:accounts_receivable"  the neutral role  ← the portable one
//   "Debitoren"            the exact account name
//
// The role form is the reason the same posting code works on both a US and a
// Swiss chart of accounts. Ambiguity is an error, never a guess: two accounts
// matching one name returns `account_ambiguous` listing both, rather than
// silently picking the first and putting money somewhere plausible.

import type { Doc, Id } from "../_generated/dataModel";
import { fail } from "../lib/errors";
import type { ReadCtx } from "./context";

export type AccountRef = string;

export async function resolveAccount(
  ctx: ReadCtx,
  entityId: Id<"entities">,
  ref: AccountRef,
  field = "account",
): Promise<Doc<"accounts">> {
  const raw = ref.trim();
  if (!raw) {
    fail("missing_field", `\`${field}\` is required.`, {
      field,
      hint: 'Give an account code ("1100"), a role ("role:accounts_receivable"), or an account id.',
    });
  }

  // role:<name>
  if (raw.toLowerCase().startsWith("role:")) {
    const role = raw.slice(5).trim();
    const byRole = await ctx.db
      .query("accounts")
      .withIndex("by_entity_role", (q) => q.eq("entityId", entityId).eq("role", role))
      .collect();
    if (byRole.length === 0) {
      const available = await listRoles(ctx, entityId);
      fail("account_not_found", `This entity has no account mapped to role "${role}".`, {
        field,
        hint: `Roles defined on this chart of accounts: ${available.join(", ")}. Map one with PATCH /v1/entities/{entity}/accounts/{code}.`,
        details: { role, availableRoles: available },
      });
    }
    return ensureActive(byRole[0], field);
  }

  // public id
  if (raw.startsWith("acc_")) {
    const byId = await ctx.db
      .query("accounts")
      .withIndex("by_public_id", (q) => q.eq("publicId", raw))
      .unique();
    if (!byId || byId.entityId !== entityId) {
      fail("account_not_found", `No account with id "${raw}" on this entity.`, { field });
    }
    return ensureActive(byId, field);
  }

  // code
  const byCode = await ctx.db
    .query("accounts")
    .withIndex("by_entity_code", (q) => q.eq("entityId", entityId).eq("code", raw))
    .unique();
  if (byCode) return ensureActive(byCode, field);

  // exact name, case-insensitive
  const all = await ctx.db
    .query("accounts")
    .withIndex("by_entity", (q) => q.eq("entityId", entityId))
    .collect();
  const byName = all.filter((a) => a.name.toLowerCase() === raw.toLowerCase());
  if (byName.length === 1) return ensureActive(byName[0], field);
  if (byName.length > 1) {
    fail("account_ambiguous", `More than one account is named "${raw}".`, {
      field,
      hint: "Use the account code instead — it is unique.",
      details: { matches: byName.map((a) => ({ code: a.code, name: a.name, id: a.publicId })) },
    });
  }

  const near = all
    .filter((a) => a.name.toLowerCase().includes(raw.toLowerCase()) || a.code.startsWith(raw))
    .slice(0, 5)
    .map((a) => `${a.code} ${a.name}`);
  fail("account_not_found", `No account matches "${raw}" on this entity.`, {
    field,
    hint:
      (near.length ? `Closest matches: ${near.join("; ")}. ` : "") +
      "List the full chart with GET /v1/entities/{entity}/accounts.",
    details: { suggestions: near },
  });
}

function ensureActive(account: Doc<"accounts">, field: string): Doc<"accounts"> {
  if (!account.isActive) {
    fail("account_inactive", `Account ${account.code} "${account.name}" is archived.`, {
      field,
      hint: "Reactivate it with PATCH on the account, or post to a different account.",
    });
  }
  return account;
}

async function listRoles(ctx: ReadCtx, entityId: Id<"entities">): Promise<string[]> {
  const all = await ctx.db
    .query("accounts")
    .withIndex("by_entity", (q) => q.eq("entityId", entityId))
    .collect();
  return [...new Set(all.map((a) => a.role).filter(Boolean) as string[])].sort();
}

/** Roles the posting engine needs and cannot invent. Resolving one that is not
 *  mapped is a configuration error worth naming precisely. */
export async function requireRole(
  ctx: ReadCtx,
  entityId: Id<"entities">,
  role: string,
  why: string,
): Promise<Doc<"accounts">> {
  const matches = await ctx.db
    .query("accounts")
    .withIndex("by_entity_role", (q) => q.eq("entityId", entityId).eq("role", role))
    .collect();
  if (matches.length === 0) {
    fail("account_not_found", `This entity has no account mapped to the "${role}" role, which is needed to ${why}.`, {
      hint: `Map an existing account to it: PATCH /v1/entities/{entity}/accounts/{code} with {"role":"${role}"}.`,
      details: { role },
    });
  }
  return matches[0];
}

export async function resolveParty(
  ctx: ReadCtx,
  entityId: Id<"entities">,
  ref: string,
  field = "party",
): Promise<Doc<"parties">> {
  const raw = ref.trim();
  if (raw.startsWith("pty_")) {
    const byId = await ctx.db
      .query("parties")
      .withIndex("by_public_id", (q) => q.eq("publicId", raw))
      .unique();
    if (!byId || byId.entityId !== entityId) {
      fail("party_not_found", `No customer or vendor with id "${raw}" on this entity.`, { field });
    }
    return byId;
  }

  const byName = await ctx.db
    .query("parties")
    .withIndex("by_entity_name", (q) => q.eq("entityId", entityId).eq("name", raw))
    .collect();
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) {
    fail("account_ambiguous", `More than one party is named "${raw}".`, {
      field,
      hint: "Use the party id instead.",
      details: { matches: byName.map((p) => p.publicId) },
    });
  }

  const byExternal = await ctx.db
    .query("parties")
    .withIndex("by_entity_external", (q) => q.eq("entityId", entityId).eq("externalId", raw))
    .unique();
  if (byExternal) return byExternal;

  fail("party_not_found", `No customer or vendor matches "${raw}" on this entity.`, {
    field,
    hint:
      "Create it first with POST /v1/entities/{entity}/parties, or pass `create_party_if_missing: true` " +
      "on this request to have it created for you.",
  });
}

export async function resolveTaxCode(
  ctx: ReadCtx,
  entityId: Id<"entities">,
  ref: string,
  field = "tax_code",
): Promise<Doc<"taxCodes">> {
  const raw = ref.trim();
  if (raw.startsWith("tax_")) {
    const byId = await ctx.db
      .query("taxCodes")
      .withIndex("by_public_id", (q) => q.eq("publicId", raw))
      .unique();
    if (byId && byId.entityId === entityId) return byId;
  }
  const byCode = await ctx.db
    .query("taxCodes")
    .withIndex("by_entity_code", (q) => q.eq("entityId", entityId).eq("code", raw.toUpperCase()))
    .unique();
  if (byCode) return byCode;

  const all = await ctx.db
    .query("taxCodes")
    .withIndex("by_entity", (q) => q.eq("entityId", entityId))
    .collect();
  fail("tax_code_not_found", `No tax code "${raw}" on this entity.`, {
    field,
    hint: `Available: ${all.filter((t) => t.isActive).map((t) => t.code).join(", ")}.`,
    details: {
      available: all
        .filter((t) => t.isActive)
        .map((t) => ({ code: t.code, name: t.name, rate_ppm: t.ratePpm, applies_to: t.appliesTo })),
    },
  });
}
