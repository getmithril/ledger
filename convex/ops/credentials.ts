// Credentials for other people's systems, held against one entity.
//
// The shape of the problem: opening a set of books almost never starts from
// nothing. The company has a bexio instance, a payroll tool, an export from
// whatever their last fiduciary used, and the agent doing the onboarding needs
// to get in there once. This is where the token for that lives — beside the
// books it is about, reachable by the callers that can already read them.
//
// READING A SECRET IS AN `admin` ACT. That is the one rule this file exists to
// enforce, and it is not the same rule as the rest of the API: `read` is enough
// to see that a bexio credential exists, because a screen has to be able to say
// "connected", and it is NOT enough to fetch the string. Every key handed to a
// person or an agent for day-to-day bookkeeping carries `read` and `write`; the
// one that can pull a client's token out is the one that could also mint keys.
//
// A REVEAL IS A WRITE, which is why `GET .../secret` is registered as a
// mutation (`api/routes.ts`) — the one place in this API where a GET changes
// something. It stamps `last_used_at` and writes an audit row naming the key
// that did it. A read of a secret that leaves no trace is the thing you most
// want to have recorded afterwards, so it is worth the irregularity, and the
// alternative — POST — would answer 201 Created for something that created
// nothing.
//
// NOTHING HERE CALLS ANYBODY. No fetch, no sync, no webhook. The ledger stores
// a string and gives it back; the integration is the agent's, and this API
// stays a bookkeeping API.

import type { Doc } from "../_generated/dataModel";
import { fail } from "../lib/errors";
import { newId } from "../lib/ids";
import { asObject, bool, optRecord, optStr, rejectUnknown, str } from "../lib/request";
import { audit } from "../model/audit";
import { loadEntity, requireCapability, requireScope, type ReadCtx, type WriteCtx } from "../model/context";
import { pageOf, readLimit } from "../model/paginate";
import type { OpInput } from "./types";

/** Lowercase slug. Deliberately not an enum of known providers: a new system to
 *  onboard from must not require a deploy of the ledger, and this table has no
 *  opinion about who bexio are. */
const PROVIDER_RE = /^[a-z][a-z0-9_-]{0,40}$/;

const MAX_SECRET = 8192;

/** The last four characters, so a list can tell two tokens apart without
 *  either being readable from it. Short secrets are masked entirely rather than
 *  half-published — the tail of a six-character string is most of it. */
function hintOf(secret: string): string {
  return secret.length >= 12 ? `…${secret.slice(-4)}` : "…";
}

/** What a credential looks like on the wire. THE SECRET IS NOT IN HERE, and
 *  this is the only serializer any list or create response goes through, so it
 *  cannot be left out of one of them by accident. */
function credentialOut(c: Doc<"credentials">) {
  return {
    id: c.publicId,
    object: "credential",
    provider: c.provider,
    name: c.name,
    hint: c.hint,
    metadata: c.metadata,
    external_id: c.externalId,
    created_at: new Date(c.createdAt).toISOString(),
    created_by: c.createdBy,
    last_used_at: c.lastUsedAt ? new Date(c.lastUsedAt).toISOString() : null,
  };
}

// ------------------------------------------------------------------- list

export async function listCredentials(ctx: ReadCtx, input: OpInput) {
  // `read`, not `admin`: what this returns is the fact that a credential
  // exists, which is what a screen needs to draw "bexio · connected" and what
  // an agent needs to decide whether to ask for one. The string itself is
  // behind `reveal` below.
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);

  let rows = await ctx.db
    .query("credentials")
    .withIndex("by_entity", (q) => q.eq("entityId", entity._id))
    .collect();

  const provider = input.query.provider?.toLowerCase();
  if (provider) rows = rows.filter((c) => c.provider === provider);
  rows.sort((a, b) => a.provider.localeCompare(b.provider) || a.createdAt - b.createdAt);

  const page = pageOf(rows.map(credentialOut), readLimit(input.query), input.query.cursor, (c) => c.id);
  return page;
}

// ----------------------------------------------------------------- create

export async function createCredential(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "admin");
  requireCapability(ctx, "credentials.manage");
  const entity = await loadEntity(ctx, input.params.entityId);
  const body = asObject(input.body);
  rejectUnknown(
    body,
    ["provider", "secret", "name", "metadata", "external_id", "replace"],
    "POST .../credentials",
  );

  const provider = str(body, "provider", { max: 41 }).toLowerCase();
  if (!PROVIDER_RE.test(provider)) {
    fail("invalid_field", `"${provider}" is not a valid provider slug.`, {
      field: "provider",
      hint: "Lowercase letters, digits, dash and underscore, starting with a letter — e.g. \"bexio\".",
    });
  }

  // Trimmed, because a token is nearly always pasted and a trailing newline
  // turns every later call into a 401 that names the provider rather than us.
  const secret = str(body, "secret", { max: MAX_SECRET }).trim();
  if (!secret) {
    fail("missing_field", "`secret` is required and cannot be blank.", {
      field: "secret",
      hint: "Send the token exactly as the provider issued it. It is stored as given and returned only to an admin key.",
    });
  }

  const externalId = optStr(body, "external_id");
  if (externalId) {
    const existing = await ctx.db
      .query("credentials")
      .withIndex("by_entity", (q) => q.eq("entityId", entity._id))
      .collect();
    const clash = existing.find((c) => c.externalId === externalId);
    if (clash) {
      fail("conflict", `A credential with external_id "${externalId}" already exists.`, {
        field: "external_id",
        hint: `It is ${clash.publicId}. External ids are unique per entity — use one to make storing a token idempotent.`,
        details: { credential_id: clash.publicId },
      });
    }
  }

  // One live token per provider is the normal state of the world, and a second
  // one that nobody meant to create is how an agent ends up reading a token
  // that was rotated last month. So it is a conflict, and rotating is an
  // explicit `replace`.
  const sameProvider = await ctx.db
    .query("credentials")
    .withIndex("by_entity_provider", (q) => q.eq("entityId", entity._id).eq("provider", provider))
    .collect();
  const replace = bool(body, "replace", false);
  if (sameProvider.length > 0 && !replace) {
    fail("conflict", `This entity already has a ${provider} credential.`, {
      field: "provider",
      hint: `Send \`"replace": true\` to rotate it — the old secret is deleted, not archived — or DELETE /v1/entities/${entity.publicId}/credentials/${sameProvider[0].publicId} first.`,
      details: { credential_id: sameProvider[0].publicId },
    });
  }
  for (const old of replace ? sameProvider : []) await ctx.db.delete(old._id);

  const publicId = newId("credential");
  await ctx.db.insert("credentials", {
    publicId,
    entityId: entity._id,
    provider,
    name: optStr(body, "name", { max: 200 }) ?? provider,
    secret,
    hint: hintOf(secret),
    metadata: optRecord(body, "metadata"),
    externalId,
    createdAt: ctx.now,
    createdBy: ctx.actor,
  });

  await audit(ctx, {
    entityId: entity._id,
    action: replace && sameProvider.length ? "credential.rotate" : "credential.create",
    resourceType: "credential",
    resourceId: publicId,
    summary:
      replace && sameProvider.length
        ? `Replaced the ${provider} credential.`
        : `Stored a ${provider} credential.`,
  });

  const stored = (await ctx.db
    .query("credentials")
    .withIndex("by_public_id", (q) => q.eq("publicId", publicId))
    .unique())!;
  return credentialOut(stored);
}

// ----------------------------------------------------------------- reveal

/** Load one credential and prove it belongs to this entity. Same shape as every
 *  other lookup here: a credential under another entity is indistinguishable
 *  from one that does not exist. */
async function load(ctx: ReadCtx, entityId: Doc<"entities">["_id"], ref: string) {
  const row = await ctx.db
    .query("credentials")
    .withIndex("by_public_id", (q) => q.eq("publicId", ref))
    .unique();
  if (!row || row.entityId !== entityId) {
    fail("not_found", `No credential with id "${ref}".`, {
      hint: "List them with GET /v1/entities/{entity}/credentials.",
    });
  }
  return row;
}

export async function revealCredential(ctx: WriteCtx, input: OpInput) {
  // The gate. `admin` and nothing less — a key that can only keep books has no
  // business pulling a client's token out of them.
  requireScope(ctx, "admin");
  requireCapability(ctx, "credentials.manage");
  const entity = await loadEntity(ctx, input.params.entityId);
  const row = await load(ctx, entity._id, input.params.credentialId);

  await ctx.db.patch(row._id, { lastUsedAt: ctx.now });
  await audit(ctx, {
    entityId: entity._id,
    action: "credential.reveal",
    resourceType: "credential",
    resourceId: row.publicId,
    // The audit row names the key rather than the secret, which is the whole
    // point of writing one: afterwards, "who read this token, and when".
    summary: `Read the ${row.provider} secret.`,
  });

  return {
    ...credentialOut(row),
    secret: row.secret,
    last_used_at: new Date(ctx.now).toISOString(),
  };
}

// ----------------------------------------------------------------- delete

export async function deleteCredential(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "admin");
  requireCapability(ctx, "credentials.manage");
  const entity = await loadEntity(ctx, input.params.entityId);
  const row = await load(ctx, entity._id, input.params.credentialId);

  await ctx.db.delete(row._id);
  await audit(ctx, {
    entityId: entity._id,
    action: "credential.delete",
    resourceType: "credential",
    resourceId: row.publicId,
    summary: `Deleted the ${row.provider} credential.`,
  });

  return { id: row.publicId, object: "credential", deleted: true, provider: row.provider };
}
