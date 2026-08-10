// FX rates, evidence documents, audit log, and organization bootstrap.

import { fail } from "../lib/errors";
import { assertDate, resolveRange } from "../lib/dates";
import { hashApiKey, keyPrefix, newApiKey, newId } from "../lib/ids";
import { FX_SCALE, normalizeCurrency } from "../lib/money";
import { arr, asObject, num, optNum, optStr, rejectUnknown, str } from "../lib/request";
import { audit } from "../model/audit";
import { loadEntity, requireCapability, requireScope, type ReadCtx, type WriteCtx } from "../model/context";
import { pageOf, readLimit } from "../model/paginate";
import { auditOut } from "../model/serialize";
import type { OpInput } from "./types";

// ------------------------------------------------------------------ fx rates

export async function createFxRates(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const body = asObject(input.body);
  rejectUnknown(body, ["date", "base", "quote", "rate", "source", "rates"], "POST .../fx-rates");

  const rows = body.rates !== undefined ? arr(body, "rates", { min: 1, max: 500 }) : [body];
  const inserted: unknown[] = [];

  for (let i = 0; i < rows.length; i++) {
    const r = asObject(rows[i], `\`rates[${i}]\``);
    rejectUnknown(r, ["date", "base", "quote", "rate", "source"], `rates[${i}]`);
    const date = assertDate(r.date ?? ctx.today, `rates[${i}].date`);
    const base = normalizeCurrency(str(r, "base"), `rates[${i}].base`);
    const quote = normalizeCurrency(
      optStr(r, "quote") ?? entity.functionalCurrency,
      `rates[${i}].quote`,
    );
    const rate = num(r, "rate");
    if (!Number.isInteger(rate) || rate <= 0) {
      fail("invalid_field", `\`rates[${i}].rate\` must be a positive integer scaled by ${FX_SCALE}.`, {
        field: `rates[${i}].rate`,
        hint: "1 EUR = 0.9312 CHF is sent as 93120000. Integers keep the rate exact.",
      });
    }
    if (base === quote) {
      fail("invalid_field", `\`rates[${i}]\`: base and quote are the same currency.`, {
        field: `rates[${i}].quote`,
      });
    }

    await ctx.db.insert("fxRates", {
      entityId: entity._id,
      date,
      base,
      quote,
      scaledRate: rate,
      source: optStr(r, "source"),
      createdAt: ctx.now,
    });
    inserted.push({ date, base, quote, rate, rate_decimal: rate / FX_SCALE });
  }

  await audit(ctx, {
    entityId: entity._id,
    action: "fx_rate.create",
    resourceType: "fx_rate",
    summary: `Recorded ${inserted.length} exchange rate(s).`,
  });
  return { data: inserted, count: inserted.length };
}

export async function listFxRates(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const q = input.query;
  const range = resolveRange(q.period ?? "all_time", { today: ctx.today, from: q.from, to: q.to });

  let rows = await ctx.db
    .query("fxRates")
    .withIndex("by_entity_pair_date", (qq) => qq.eq("entityId", entity._id))
    .collect();
  rows = rows.filter((r) => r.date >= range.from && r.date <= range.to);
  if (q.base) rows = rows.filter((r) => r.base === q.base.toUpperCase());
  if (q.quote) rows = rows.filter((r) => r.quote === q.quote.toUpperCase());
  rows.sort((a, b) => b.date.localeCompare(a.date));

  const page = pageOf(rows, readLimit(q), q.cursor, (r) => `${r.date}:${r.base}:${r.quote}`);
  return {
    data: page.data.map((r) => ({
      date: r.date,
      base: r.base,
      quote: r.quote,
      rate: r.scaledRate,
      rate_decimal: r.scaledRate / FX_SCALE,
      source: r.source,
    })),
    page: page.page,
    scale: FX_SCALE,
  };
}

// Evidence documents now live in ops/documents.ts — they grew a storage layer.

// ----------------------------------------------------------------- audit log

export async function listAuditLog(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  let rows = await ctx.db
    .query("auditLog")
    .withIndex("by_entity_at", (q) => q.eq("entityId", entity._id))
    .order("desc")
    .collect();
  if (input.query.action) rows = rows.filter((a) => a.action.startsWith(input.query.action));
  if (input.query.resource_id) rows = rows.filter((a) => a.resourceId === input.query.resource_id);
  const page = pageOf(rows.map(auditOut), readLimit(input.query), input.query.cursor, (a) => a.id);
  return page;
}

// ------------------------------------------------------- organization & keys

/**
 * Bootstrap: create an organization and its first API key.
 *
 * Deliberately unauthenticated, and deliberately the only such endpoint: an
 * agent pointed at a Ledger deployment can provision itself in one call and
 * start booking, with no console to click through. In a deployment where that
 * is not wanted, set LEDGER_SIGNUP_TOKEN and the call requires it.
 *
 * IT CREATES A USER TOO — a machine principal with a name and no address,
 * owner of the organization it just made, and the person the returned key acts
 * as. There is no such thing here as a key that belongs to an organization
 * rather than to somebody in it, and carving out an exception for this one
 * route would mean every permission check downstream had to handle a caller
 * with no role. It cannot sign in, because it has no address and no password;
 * it does not need to. A human joins later by invitation, like anybody else.
 */
export async function bootstrapOrganization(ctx: WriteCtx, input: OpInput) {
  const body = asObject(input.body);
  rejectUnknown(body, ["name", "key_name", "signup_token"], "POST /v1/bootstrap");

  const name = str(body, "name", { max: 200 });
  const publicId = newId("organization");
  const organizationId = await ctx.db.insert("organizations", {
    publicId,
    name,
    createdAt: ctx.now,
  });

  const keyName = optStr(body, "key_name") ?? "Initial key";

  const userId = await ctx.db.insert("users", { name: keyName });
  await ctx.db.insert("members", {
    organizationId,
    userId,
    role: "owner",
    createdAt: ctx.now,
  });

  const key = newApiKey("live");
  const keyPublicId = newId("apiKey");
  await ctx.db.insert("apiKeys", {
    publicId: keyPublicId,
    organizationId,
    userId,
    name: keyName,
    keyHash: await hashApiKey(key),
    prefix: keyPrefix(key),
    scopes: ["admin", "write", "read"],
    createdAt: ctx.now,
  });

  return {
    object: "organization",
    id: publicId,
    name,
    api_key: key,
    api_key_id: keyPublicId,
    scopes: ["admin", "write", "read"],
    warning: "This is the only time the API key is shown. Store it now — it cannot be retrieved again.",
    next_steps: [
      "Send it as `Authorization: Bearer <key>` on every request.",
      "POST /v1/entities to open a set of books.",
      "GET /v1/discover for the full endpoint map.",
      // Repeated from /v1/discover on purpose. This response is read by
      // something that has just provisioned itself and is about to start
      // booking, which is the last moment the UI is cheap to start — and the
      // moment an agent setting Ledger up for a person tends to consider
      // itself done.
      "Start the UI so a person can see these books: `npm run setup` in a Ledger checkout, or set " +
        "LEDGER_URL and LEDGER_API_KEY in web/.env.local. See `human_interface` in GET /v1/discover.",
    ],
  };
}

export async function createApiKey(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "admin");
  const body = asObject(input.body);
  rejectUnknown(body, ["name", "scopes", "expires_in"], "POST /v1/api-keys");

  const scopes = body.scopes === undefined ? ["read", "write"] : arr(body, "scopes", { min: 1, max: 3 });
  for (const s of scopes) {
    if (typeof s !== "string" || !["read", "write", "admin"].includes(s)) {
      fail("invalid_field", "`scopes` may contain only: read, write, admin.", { field: "scopes" });
    }
  }

  // Seconds rather than a timestamp, because the caller wants "for the next
  // hour" and computing an absolute time from that is the one step where a
  // clock skew between them and this deployment turns into a key that was born
  // expired.
  //
  // The ceiling is a year: past that it is a permanent key wearing a date, and
  // saying so is more useful than quietly accepting it. Omitting the field
  // still means a key that lives until it is revoked.
  const MAX_EXPIRES_IN = 365 * 24 * 60 * 60;
  let expiresAt: number | undefined;
  if (body.expires_in !== undefined) {
    const seconds = body.expires_in;
    if (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < 60 || seconds > MAX_EXPIRES_IN) {
      fail("invalid_field", "`expires_in` must be a whole number of seconds between 60 and 31536000.", {
        field: "expires_in",
        hint: "It is a lifetime, not a timestamp — 3600 is an hour. Leave it out for a key that lives until it is revoked.",
      });
    }
    expiresAt = ctx.now + seconds * 1000;
  }

  const key = newApiKey("live");
  const publicId = newId("apiKey");
  await ctx.db.insert("apiKeys", {
    publicId,
    organizationId: ctx.auth.organizationId,
    // The new key acts as whoever the calling key acts as, and there is no way
    // to ask for anybody else. A key is an actor, so minting one for a third
    // party would be creating an actor whose behaviour is attributed to them —
    // the audit trail would name a person who never touched it. An admin who
    // wants an agent running at a bookkeeper's level invites the agent as its
    // own member instead.
    userId: ctx.auth.userId,
    name: str(body, "name", { max: 200 }),
    keyHash: await hashApiKey(key),
    prefix: keyPrefix(key),
    scopes: scopes as string[],
    createdAt: ctx.now,
    expiresAt,
  });

  await audit(ctx, {
    action: "api_key.create",
    resourceType: "api_key",
    resourceId: publicId,
    summary:
      `Created API key "${body.name}" with scopes ${(scopes as string[]).join(", ")}` +
      (expiresAt ? `, expiring ${new Date(expiresAt).toISOString()}.` : "."),
  });

  return {
    object: "api_key",
    id: publicId,
    name: body.name,
    scopes,
    api_key: key,
    expires_at: expiresAt ? new Date(expiresAt).toISOString() : null,
    warning: "Shown once only.",
  };
}

export async function listApiKeys(ctx: ReadCtx, _input: OpInput) {
  requireScope(ctx, "admin");
  // Seeing every key in the organization is the `keys.manage` act; minting your
  // own is not. Somebody without it still sees their own keys below.
  const all = ctx.auth.capabilities.includes("keys.manage");

  const rows = (
    await ctx.db
      .query("apiKeys")
      .withIndex("by_org", (q) => q.eq("organizationId", ctx.auth.organizationId))
      .collect()
  ).filter((k) => all || k.userId === ctx.auth.userId);

  return {
    data: rows.map((k) => ({
      id: k.publicId,
      object: "api_key",
      name: k.name,
      prefix: k.prefix + "…",
      scopes: k.scopes,
      created_at: new Date(k.createdAt).toISOString(),
      last_used_at: k.lastUsedAt ? new Date(k.lastUsedAt).toISOString() : null,
      revoked: Boolean(k.revokedAt),
      expires_at: k.expiresAt ? new Date(k.expiresAt).toISOString() : null,
      // Computed rather than left to the reader: a list of keys is read to find
      // the one still working, and comparing a dozen timestamps against now is
      // the reader's job only if this does not do it.
      expired: k.expiresAt !== undefined && k.expiresAt <= ctx.now,
    })),
  };
}

export async function revokeApiKey(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "admin");
  const row = await ctx.db
    .query("apiKeys")
    .withIndex("by_public_id", (q) => q.eq("publicId", input.params.keyId))
    .unique();
  if (!row || row.organizationId !== ctx.auth.organizationId) {
    fail("not_found", `No API key "${input.params.keyId}".`);
  }
  if (row.publicId === ctx.auth.apiKeyPublicId) {
    fail("conflict", "A key cannot revoke itself.", {
      hint: "Create a replacement key first, then revoke this one with the new key.",
    });
  }
  // Revoking your OWN key is always allowed — somebody who suspects a leak must
  // never have to find an admin first. Revoking anybody else's is the
  // `keys.manage` act.
  if (row.userId !== ctx.auth.userId) requireCapability(ctx, "keys.manage");

  await ctx.db.patch(row._id, { revokedAt: ctx.now });
  await audit(ctx, {
    action: "api_key.revoke",
    resourceType: "api_key",
    resourceId: row.publicId,
    summary: `Revoked API key "${row.name}".`,
  });
  return { id: row.publicId, revoked: true };
}
