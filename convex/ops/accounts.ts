// Chart of accounts, tax codes, and parties.

import { fail } from "../lib/errors";
import { newId } from "../lib/ids";
import { assertInteger, assertRatePpm, bpToPpm, normalizeCurrency, ppmToPercent } from "../lib/money";
import { asObject, bool, enumOf, num, optNum, optStr, rejectUnknown, str, readAddress } from "../lib/request";
import { audit } from "../model/audit";
import { loadEntity, requireScope, type ReadCtx, type WriteCtx } from "../model/context";
import { pageOf, readLimit } from "../model/paginate";
import { accountOut, partyOut, taxCodeOut } from "../model/serialize";
import { resolveAccount, resolveParty } from "../model/resolve";
import type { OpInput } from "./types";

const ACCOUNT_TYPES = ["asset", "liability", "equity", "income", "expense"] as const;

/** The subtypes each account type understands, and the one assumed when the
 *  caller does not say.
 *
 *  Subtype is not decoration — it is what decides which line of the income
 *  statement and which block of the balance sheet an account appears on. An
 *  account created with a subtype nobody recognizes is an account whose
 *  balance has nowhere to go, so the vocabulary is closed and a default is
 *  picked from the type rather than left blank. Same reasoning as dimension
 *  values: a guess here is a report that quietly reads wrong. */
export const ACCOUNT_SUBTYPES = {
  asset: ["bank", "cash", "accounts_receivable", "other_current_asset", "inventory", "fixed_asset", "tax_asset"],
  liability: ["accounts_payable", "credit_card", "other_current_liability", "payroll_liability", "tax_liability", "long_term_liability"],
  equity: ["share_capital", "reserves", "retained_earnings", "current_year_earnings", "draw", "opening_balance"],
  income: ["sales", "other_income", "contra_revenue"],
  expense: ["operating_expense", "cost_of_sales", "payroll_expense", "depreciation", "other_expense", "income_tax"],
} as const satisfies Record<(typeof ACCOUNT_TYPES)[number], readonly string[]>;

export const DEFAULT_SUBTYPE = {
  asset: "other_current_asset",
  liability: "other_current_liability",
  equity: "reserves",
  income: "other_income",
  expense: "operating_expense",
} as const satisfies Record<(typeof ACCOUNT_TYPES)[number], string>;

type AccountType = (typeof ACCOUNT_TYPES)[number];

export function resolveSubtype(type: AccountType, given: string | undefined): string {
  if (given === undefined) return DEFAULT_SUBTYPE[type];
  const allowed = ACCOUNT_SUBTYPES[type] as readonly string[];
  if (!allowed.includes(given)) {
    fail("invalid_field", `\`${given}\` is not a subtype of a ${type} account.`, {
      field: "subtype",
      hint:
        `Valid ${type} subtypes: ${allowed.join(", ")}. ` +
        `Omit it to get "${DEFAULT_SUBTYPE[type]}". The subtype decides where the account is reported.`,
      details: { accepted: allowed, received: given },
    });
  }
  return given;
}

export async function listAccounts(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  let rows = await ctx.db
    .query("accounts")
    .withIndex("by_entity", (q) => q.eq("entityId", entity._id))
    .collect();

  if (input.query.type) {
    rows = rows.filter((a) => a.type === input.query.type);
  }
  if (input.query.role) {
    rows = rows.filter((a) => a.role === input.query.role);
  }
  if (input.query.include_inactive !== "true") {
    rows = rows.filter((a) => a.isActive);
  }
  if (input.query.search) {
    const q = input.query.search.toLowerCase();
    rows = rows.filter((a) => a.name.toLowerCase().includes(q) || a.code.includes(q));
  }
  rows.sort((a, b) => a.code.localeCompare(b.code));

  return pageOf(rows.map(accountOut), readLimit(input.query), input.query.cursor, (a) => a.id);
}

export async function getAccount(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const account = await resolveAccount(ctx, entity._id, input.params.accountRef);
  return accountOut(account);
}

const ACCOUNT_FIELDS = [
  "code", "name", "type", "subtype", "role", "parent_code", "currency",
  "description", "default_tax_code", "is_active", "external_id",
] as const;

export async function createAccount(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const body = asObject(input.body);
  rejectUnknown(body, ACCOUNT_FIELDS, "POST /v1/entities/{entity}/accounts");

  const code = str(body, "code", { max: 32 });
  const existing = await ctx.db
    .query("accounts")
    .withIndex("by_entity_code", (q) => q.eq("entityId", entity._id).eq("code", code))
    .unique();
  if (existing) {
    fail("conflict", `Account code ${code} already exists on this entity.`, {
      field: "code",
      hint: `It is "${existing.name}" (${existing.publicId}). PATCH it instead, or pick a free code.`,
    });
  }

  const role = optStr(body, "role");
  if (role) await assertRoleFree(ctx, entity._id, role);

  const type = enumOf(body, "type", ACCOUNT_TYPES);

  const publicId = newId("account");
  await ctx.db.insert("accounts", {
    publicId,
    entityId: entity._id,
    code,
    name: str(body, "name", { max: 200 }),
    type,
    subtype: resolveSubtype(type, optStr(body, "subtype")),
    role,
    parentCode: optStr(body, "parent_code"),
    currency: body.currency ? normalizeCurrency(body.currency, "currency") : undefined,
    description: optStr(body, "description", { max: 2000 }),
    defaultTaxCode: optStr(body, "default_tax_code"),
    isActive: bool(body, "is_active", true),
    systemLocked: false,
    externalId: optStr(body, "external_id"),
    createdAt: ctx.now,
  });

  await audit(ctx, {
    entityId: entity._id,
    action: "account.create",
    resourceType: "account",
    resourceId: publicId,
    summary: `Created account ${code} "${body.name}".`,
  });

  const created = await ctx.db
    .query("accounts")
    .withIndex("by_public_id", (q) => q.eq("publicId", publicId))
    .unique();
  return accountOut(created!);
}

export async function updateAccount(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const account = await resolveAccount(ctx, entity._id, input.params.accountRef);
  const body = asObject(input.body);
  rejectUnknown(body, ACCOUNT_FIELDS.filter((f) => f !== "code"), "PATCH on an account");

  const patch: Record<string, unknown> = {};
  if (body.name !== undefined) patch.name = str(body, "name", { max: 200 });
  if (body.type !== undefined) {
    if (account.systemLocked) {
      fail("immutable", `Account ${account.code} is used by the posting engine; its type cannot change.`, {
        field: "type",
        hint: "Create a new account instead, and move the role over if you need to.",
      });
    }
    patch.type = enumOf(body, "type", ACCOUNT_TYPES);
  }
  if (body.subtype !== undefined) {
    const type = (patch.type as AccountType | undefined) ?? (account.type as AccountType);
    patch.subtype = resolveSubtype(type, str(body, "subtype"));
  }
  if (body.role !== undefined) {
    const role = optStr(body, "role");
    if (role && role !== account.role) await assertRoleFree(ctx, entity._id, role);
    patch.role = role;
  }
  if (body.parent_code !== undefined) patch.parentCode = optStr(body, "parent_code");
  if (body.currency !== undefined) {
    patch.currency = body.currency ? normalizeCurrency(body.currency, "currency") : undefined;
  }
  if (body.description !== undefined) patch.description = optStr(body, "description", { max: 2000 });
  if (body.default_tax_code !== undefined) patch.defaultTaxCode = optStr(body, "default_tax_code");
  if (body.is_active !== undefined) {
    const active = bool(body, "is_active", true);
    if (!active && account.systemLocked) {
      fail("immutable", `Account ${account.code} is required by the posting engine and cannot be archived.`, {
        field: "is_active",
      });
    }
    if (!active) await assertNoActivity(ctx, entity._id, account._id, account.code);
    patch.isActive = active;
  }
  if (body.external_id !== undefined) patch.externalId = optStr(body, "external_id");

  await ctx.db.patch(account._id, patch);
  await audit(ctx, {
    entityId: entity._id,
    action: "account.update",
    resourceType: "account",
    resourceId: account.publicId,
    summary: `Updated account ${account.code}: ${Object.keys(patch).join(", ")}.`,
  });
  return accountOut((await ctx.db.get(account._id))!);
}

async function assertRoleFree(ctx: ReadCtx, entityId: import("../_generated/dataModel").Id<"entities">, role: string) {
  const holder = await ctx.db
    .query("accounts")
    .withIndex("by_entity_role", (q) => q.eq("entityId", entityId).eq("role", role))
    .first();
  if (holder) {
    fail("conflict", `Role "${role}" is already mapped to account ${holder.code} "${holder.name}".`, {
      field: "role",
      hint: `Clear it there first (PATCH the account with {"role": null}), then set it here. A role points at exactly one account.`,
    });
  }
}

async function assertNoActivity(
  ctx: ReadCtx,
  entityId: import("../_generated/dataModel").Id<"entities">,
  accountId: import("../_generated/dataModel").Id<"accounts">,
  code: string,
) {
  const line = await ctx.db
    .query("journalLines")
    .withIndex("by_entity_account_date", (q) => q.eq("entityId", entityId).eq("accountId", accountId))
    .first();
  if (line) {
    // Archiving is still allowed — history stays intact and reports keep
    // showing it. This is a warning path only when the balance is non-zero.
    const lines = await ctx.db
      .query("journalLines")
      .withIndex("by_entity_account_date", (q) => q.eq("entityId", entityId).eq("accountId", accountId))
      .collect();
    const balance = lines.filter((l) => l.status === "posted").reduce((a, l) => a + l.baseAmount, 0);
    if (balance !== 0) {
      fail("conflict", `Account ${code} has a non-zero balance (${balance}) and cannot be archived.`, {
        field: "is_active",
        hint: "Move the balance to another account with a journal entry first.",
        details: { balance },
      });
    }
  }
}

// ------------------------------------------------------------------ tax codes

export async function listTaxCodes(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  let rows = await ctx.db
    .query("taxCodes")
    .withIndex("by_entity", (q) => q.eq("entityId", entity._id))
    .collect();
  if (input.query.applies_to) {
    rows = rows.filter((t) => t.appliesTo === input.query.applies_to || t.appliesTo === "both");
  }
  if (input.query.include_inactive !== "true") rows = rows.filter((t) => t.isActive);
  rows.sort((a, b) => a.code.localeCompare(b.code));
  return pageOf(rows.map(taxCodeOut), readLimit(input.query), input.query.cursor, (t) => t.id);
}

const TAX_CODE_FIELDS = [
  "code", "name", "rate_ppm", "rate_bp", "kind", "applies_to", "reclaimable",
  "output_account_role", "input_account_role", "report_box", "subdivision",
  "note", "is_active",
] as const;

/** Rates arrive as `rate_ppm`; `rate_bp` is still accepted and is exactly 100x.
 *  Sending both is a mistake worth naming rather than silently resolving. */
function readRatePpm(body: Record<string, unknown>): number {
  const hasBp = body.rate_bp !== undefined;
  if (body.rate_ppm !== undefined && hasBp) {
    fail("invalid_field", "Send either `rate_ppm` or `rate_bp`, not both.", {
      field: "rate_ppm",
      hint: "They are the same rate in different units — 8.1% is 81000 ppm or 810 bp.",
    });
  }
  if (hasBp) {
    return bpToPpm(
      assertInteger(body.rate_bp, "rate_bp", {
        message: "`rate_bp` must be a whole number of basis points.",
        hint:
          "Basis points cannot hold a rate with three decimals — 8.625% is 862.5 bp. " +
          "Use `rate_ppm` for those: 8.625% is 86250.",
      }),
    );
  }
  return assertRatePpm(num(body, "rate_ppm"), "rate_ppm");
}

export async function createTaxCode(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const body = asObject(input.body);
  rejectUnknown(body, TAX_CODE_FIELDS, "POST /v1/entities/{entity}/tax-codes");

  const code = str(body, "code", { max: 40 }).toUpperCase();
  const existing = await ctx.db
    .query("taxCodes")
    .withIndex("by_entity_code", (q) => q.eq("entityId", entity._id).eq("code", code))
    .unique();
  if (existing) {
    fail("conflict", `Tax code ${code} already exists on this entity.`, {
      field: "code",
      hint: "PATCH it instead if you meant to change its rate.",
    });
  }

  const kind = enumOf(
    body,
    "kind",
    ["vat", "sales_tax", "zero_rated", "exempt", "reverse_charge", "out_of_scope"] as const,
  );
  const appliesTo = enumOf(body, "applies_to", ["sales", "purchases", "both"] as const);
  const reclaimable = bool(body, "reclaimable", kind === "vat" && appliesTo !== "sales");

  const publicId = newId("taxCode");
  await ctx.db.insert("taxCodes", {
    publicId,
    entityId: entity._id,
    code,
    name: str(body, "name", { max: 200 }),
    ratePpm: readRatePpm(body),
    kind,
    appliesTo,
    reclaimable,
    outputAccountRole: optStr(body, "output_account_role") ?? (appliesTo !== "purchases" ? "tax_output" : undefined),
    inputAccountRole: optStr(body, "input_account_role") ?? (reclaimable ? "tax_input" : undefined),
    reportBox: optStr(body, "report_box"),
    subdivision: optStr(body, "subdivision")?.toUpperCase() ?? entity.subdivision,
    note: optStr(body, "note", { max: 1000 }),
    isActive: bool(body, "is_active", true),
    systemLocked: false,
    createdAt: ctx.now,
  });

  await audit(ctx, {
    entityId: entity._id,
    action: "tax_code.create",
    resourceType: "tax_code",
    resourceId: publicId,
    summary: `Created tax code ${code} at ${ppmToPercent(readRatePpm(body))}%.`,
  });

  const created = await ctx.db
    .query("taxCodes")
    .withIndex("by_public_id", (q) => q.eq("publicId", publicId))
    .unique();
  return taxCodeOut(created!);
}

export async function updateTaxCode(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const code = input.params.taxCodeRef.toUpperCase();
  const taxCode = await ctx.db
    .query("taxCodes")
    .withIndex("by_entity_code", (q) => q.eq("entityId", entity._id).eq("code", code))
    .unique();
  if (!taxCode) {
    fail("tax_code_not_found", `No tax code "${code}" on this entity.`);
  }

  const body = asObject(input.body);
  rejectUnknown(body, TAX_CODE_FIELDS.filter((f) => f !== "code"), "PATCH on a tax code");

  const patch: Record<string, unknown> = {};
  if (body.name !== undefined) patch.name = str(body, "name", { max: 200 });
  if (body.rate_ppm !== undefined || body.rate_bp !== undefined) {
    // Changing a rate does not restate anything already posted — historic
    // entries keep the rate they were booked at, which is what a tax audit
    // expects to see.
    patch.ratePpm = readRatePpm(body);
  }
  if (body.applies_to !== undefined) {
    patch.appliesTo = enumOf(body, "applies_to", ["sales", "purchases", "both"] as const);
  }
  if (body.reclaimable !== undefined) patch.reclaimable = bool(body, "reclaimable", false);
  if (body.report_box !== undefined) patch.reportBox = optStr(body, "report_box");
  if (body.output_account_role !== undefined) patch.outputAccountRole = optStr(body, "output_account_role");
  if (body.input_account_role !== undefined) patch.inputAccountRole = optStr(body, "input_account_role");
  if (body.note !== undefined) patch.note = optStr(body, "note", { max: 1000 });
  if (body.is_active !== undefined) patch.isActive = bool(body, "is_active", true);
  if (body.subdivision !== undefined) patch.subdivision = optStr(body, "subdivision")?.toUpperCase();

  await ctx.db.patch(taxCode._id, patch);
  await audit(ctx, {
    entityId: entity._id,
    action: "tax_code.update",
    resourceType: "tax_code",
    resourceId: taxCode.publicId,
    summary: `Updated tax code ${code}: ${Object.keys(patch).join(", ")}.`,
  });
  return taxCodeOut((await ctx.db.get(taxCode._id))!);
}

// --------------------------------------------------------------------- parties

const PARTY_FIELDS = [
  "name", "kind", "email", "phone", "tax_id", "address", "currency",
  "payment_terms_days", "default_account_code", "default_tax_code", "notes",
  "is_active", "external_id",
] as const;

export async function listParties(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  let rows = await ctx.db
    .query("parties")
    .withIndex("by_entity", (q) => q.eq("entityId", entity._id))
    .collect();
  if (input.query.kind) {
    const want = input.query.kind;
    rows = rows.filter((p) => p.kind === want || p.kind === "both");
  }
  if (input.query.search) {
    const q = input.query.search.toLowerCase();
    rows = rows.filter((p) => p.name.toLowerCase().includes(q) || (p.email ?? "").toLowerCase().includes(q));
  }
  if (input.query.include_inactive !== "true") rows = rows.filter((p) => p.isActive);
  rows.sort((a, b) => a.name.localeCompare(b.name));
  return pageOf(rows.map(partyOut), readLimit(input.query), input.query.cursor, (p) => p.id);
}

export async function createParty(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const body = asObject(input.body);
  rejectUnknown(body, PARTY_FIELDS, "POST /v1/entities/{entity}/parties");
  return partyOut(await upsertPartyDoc(ctx, entity._id, body));
}

export async function upsertPartyDoc(
  ctx: WriteCtx,
  entityId: import("../_generated/dataModel").Id<"entities">,
  body: Record<string, unknown>,
) {
  const name = str(body, "name", { max: 200 });
  const externalId = optStr(body, "external_id");

  // An external id makes creation idempotent, which matters when the caller is
  // syncing a customer list on every run.
  if (externalId) {
    const existing = await ctx.db
      .query("parties")
      .withIndex("by_entity_external", (q) => q.eq("entityId", entityId).eq("externalId", externalId))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, { name });
      return (await ctx.db.get(existing._id))!;
    }
  }

  const publicId = newId("party");
  const id = await ctx.db.insert("parties", {
    publicId,
    entityId,
    name,
    kind: enumOf(body, "kind", ["customer", "vendor", "both", "employee"] as const, "customer"),
    email: optStr(body, "email"),
    phone: optStr(body, "phone"),
    taxId: optStr(body, "tax_id"),
    address: readAddress(body.address),
    currency: body.currency ? normalizeCurrency(body.currency, "currency") : undefined,
    paymentTermsDays: optNum(body, "payment_terms_days"),
    defaultAccountCode: optStr(body, "default_account_code"),
    defaultTaxCode: optStr(body, "default_tax_code"),
    notes: optStr(body, "notes", { max: 4000 }),
    isActive: bool(body, "is_active", true),
    externalId,
    createdAt: ctx.now,
  });

  await audit(ctx, {
    entityId,
    action: "party.create",
    resourceType: "party",
    resourceId: publicId,
    summary: `Created party "${name}".`,
  });
  return (await ctx.db.get(id))!;
}

export async function getParty(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  return partyOut(await resolveParty(ctx, entity._id, input.params.partyRef));
}

export async function updateParty(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const party = await resolveParty(ctx, entity._id, input.params.partyRef);
  const body = asObject(input.body);
  rejectUnknown(body, PARTY_FIELDS, "PATCH on a party");

  const patch: Record<string, unknown> = {};
  if (body.name !== undefined) patch.name = str(body, "name", { max: 200 });
  if (body.kind !== undefined) {
    patch.kind = enumOf(body, "kind", ["customer", "vendor", "both", "employee"] as const);
  }
  for (const [apiField, dbField] of [
    ["email", "email"], ["phone", "phone"], ["tax_id", "taxId"],
    ["default_account_code", "defaultAccountCode"], ["default_tax_code", "defaultTaxCode"],
    ["notes", "notes"], ["external_id", "externalId"],
  ] as const) {
    if (body[apiField] !== undefined) patch[dbField] = optStr(body, apiField, { max: 4000 });
  }
  if (body.address !== undefined) patch.address = readAddress(body.address);
  if (body.currency !== undefined) {
    patch.currency = body.currency ? normalizeCurrency(body.currency, "currency") : undefined;
  }
  if (body.payment_terms_days !== undefined) patch.paymentTermsDays = optNum(body, "payment_terms_days");
  if (body.is_active !== undefined) patch.isActive = bool(body, "is_active", true);

  await ctx.db.patch(party._id, patch);
  await audit(ctx, {
    entityId: entity._id,
    action: "party.update",
    resourceType: "party",
    resourceId: party.publicId,
    summary: `Updated party "${party.name}".`,
  });
  return partyOut((await ctx.db.get(party._id))!);
}
