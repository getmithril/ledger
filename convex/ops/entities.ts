// Entities — a set of books.
//
// Creating one is the only place in the API where a lot happens implicitly, and
// that is on purpose. A new entity arrives with a complete chart of accounts and
// a complete set of tax codes for its jurisdiction, so the very next call can be
// `POST /invoices` and it will post correctly. The alternative — make the caller
// build a chart of accounts first — means every agent that ever onboards a
// company invents its own account numbering, and no two sets of books are
// comparable. The seed is a starting point, not a cage: every account and tax
// code is editable afterwards, and new ones can be added freely.

import { assertDate } from "../lib/dates";
import { fail } from "../lib/errors";
import { newId } from "../lib/ids";
import { normalizeCurrency } from "../lib/money";
import { asObject, bool, enumOf, optStr, rejectUnknown, str, readAddress } from "../lib/request";
import { getJurisdiction, listJurisdictions } from "../jurisdictions";
import { audit } from "../model/audit";
import { loadEntity, requireCapability, requireScope, type ReadCtx, type WriteCtx } from "../model/context";
import { pageOf, readLimit } from "../model/paginate";
import { accountOut, entityOut, taxCodeOut } from "../model/serialize";
import type { OpInput } from "./types";

const CREATE_FIELDS = [
  "name", "legal_name", "jurisdiction", "subdivision", "functional_currency",
  "fiscal_year_end", "accounting_basis", "tax_id", "tax_registered",
  "tax_filing_frequency", "tax_scheme", "mandate_start_date", "address", "external_id",
  "seed_chart_of_accounts",
] as const;

export async function createEntity(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  requireCapability(ctx, "entities.create");
  const body = asObject(input.body);
  rejectUnknown(body, CREATE_FIELDS, "POST /v1/entities");

  const jurisdictionCode = str(body, "jurisdiction").toUpperCase();
  const pack = getJurisdiction(jurisdictionCode);

  const name = str(body, "name", { max: 200 });
  const currency = body.functional_currency
    ? normalizeCurrency(body.functional_currency, "functional_currency")
    : pack.defaultCurrency;

  const subdivision = optStr(body, "subdivision")?.toUpperCase();
  if (subdivision && !pack.subdivisions.some((s) => s.code === subdivision)) {
    fail("invalid_field", `"${subdivision}" is not a ${pack.subdivisionLabel} of ${pack.name}.`, {
      field: "subdivision",
      hint: `Valid codes: ${pack.subdivisions.map((s) => s.code).join(", ")}.`,
    });
  }

  const taxId = optStr(body, "tax_id");
  if (taxId && !pack.validateTaxId(taxId)) {
    fail("invalid_field", `"${taxId}" is not a valid ${pack.taxIdLabel}.`, {
      field: "tax_id",
      hint: `Expected format like ${pack.taxIdExample}.`,
    });
  }

  const taxScheme = optStr(body, "tax_scheme");
  if (taxScheme && !pack.taxSchemes.some((s) => s.code === taxScheme)) {
    fail("invalid_field", `"${taxScheme}" is not a tax scheme available in ${pack.name}.`, {
      field: "tax_scheme",
      hint: `Available: ${pack.taxSchemes.map((s) => `${s.code} (${s.name})`).join("; ")}.`,
    });
  }

  // The day the books become ours. Optional — see the schema note — but checked
  // when it is given, because the first session acts on it and a date it cannot
  // parse is worse than no date at all.
  const mandateStartDate = body.mandate_start_date
    ? assertDate(body.mandate_start_date, "mandate_start_date")
    : undefined;

  const fiscalYearEnd = optStr(body, "fiscal_year_end") ?? `${String(pack.defaultFiscalYearEnd.month).padStart(2, "0")}-${String(pack.defaultFiscalYearEnd.day).padStart(2, "0")}`;
  const fyMatch = /^(\d{2})-(\d{2})$/.exec(fiscalYearEnd);
  if (!fyMatch) {
    fail("invalid_field", "`fiscal_year_end` must be formatted MM-DD.", {
      field: "fiscal_year_end",
      hint: 'For a calendar year end, "12-31".',
    });
  }

  const externalId = optStr(body, "external_id");
  if (externalId) {
    const existing = await ctx.db
      .query("entities")
      .withIndex("by_org_external", (q) =>
        q.eq("organizationId", ctx.auth.organizationId).eq("externalId", externalId),
      )
      .unique();
    if (existing) {
      fail("conflict", `An entity with external_id "${externalId}" already exists.`, {
        field: "external_id",
        hint: `It is ${existing.publicId}. External ids are unique per organization — use it to make entity creation idempotent.`,
        details: { entity_id: existing.publicId },
      });
    }
  }

  const publicId = newId("entity");
  const entityId = await ctx.db.insert("entities", {
    publicId,
    organizationId: ctx.auth.organizationId,
    name,
    legalName: optStr(body, "legal_name", { max: 200 }),
    jurisdiction: pack.code,
    subdivision,
    functionalCurrency: currency,
    fiscalYearEndMonth: Number(fyMatch![1]),
    fiscalYearEndDay: Number(fyMatch![2]),
    accountingBasis: enumOf(body, "accounting_basis", ["accrual", "cash"] as const, "accrual"),
    taxId,
    taxRegistered: bool(body, "tax_registered", Boolean(taxId)),
    taxFilingFrequency: enumOf(
      body,
      "tax_filing_frequency",
      pack.supportedFilingFrequencies,
      pack.defaultFilingFrequency,
    ),
    taxScheme: taxScheme ?? pack.taxSchemes[0]?.code,
    mandateStartDate,
    address: readAddress(body.address),
    status: "active",
    counters: {},
    externalId,
    createdAt: ctx.now,
  });

  const entity = (await ctx.db.get(entityId))!;

  let seededAccounts = 0;
  let seededTaxCodes = 0;
  if (bool(body, "seed_chart_of_accounts", true)) {
    for (const t of pack.accounts) {
      await ctx.db.insert("accounts", {
        publicId: newId("account"),
        entityId,
        code: t.code,
        name: t.name,
        type: t.type,
        subtype: t.subtype,
        role: t.role,
        parentCode: t.parentCode,
        description: t.description,
        defaultTaxCode: t.defaultTaxCode,
        isActive: true,
        systemLocked: t.systemLocked ?? false,
        createdAt: ctx.now,
      });
      seededAccounts++;
    }
    for (const t of pack.taxCodes({ subdivision })) {
      await ctx.db.insert("taxCodes", {
        publicId: newId("taxCode"),
        entityId,
        code: t.code,
        name: t.name,
        ratePpm: t.ratePpm,
        kind: t.kind,
        appliesTo: t.appliesTo,
        reclaimable: t.reclaimable,
        outputAccountRole: t.outputAccountRole,
        inputAccountRole: t.inputAccountRole,
        reportBox: t.reportBox,
        subdivision,
        note: t.note,
        isActive: true,
        systemLocked: t.systemLocked ?? false,
        createdAt: ctx.now,
      });
      seededTaxCodes++;
    }
  }

  // Seed the agent-facing context so a first session always has somewhere to read.
  await ctx.db.insert("entityStatus", {
    entityId,
    summary: `Books opened for ${name} (${pack.name}, ${currency}). Nothing has been posted yet.`,
    updatedAt: ctx.now,
    updatedBy: ctx.actor,
  });
  await ctx.db.insert("entityDocs", {
    entityId,
    slug: "entity.md",
    content: initialEntityDoc(name, pack.name, currency, pack.taxLabel, mandateStartDate),
    version: 1,
    updatedAt: ctx.now,
    updatedBy: ctx.actor,
    changeNote: "Created with the entity.",
  });

  await audit(ctx, {
    entityId,
    action: "entity.create",
    resourceType: "entity",
    resourceId: publicId,
    summary: `Created entity ${name} (${pack.code}) with ${seededAccounts} accounts and ${seededTaxCodes} tax codes.`,
  });

  return {
    ...entityOut(entity),
    seeded: {
      accounts: seededAccounts,
      tax_codes: seededTaxCodes,
      chart_of_accounts: `${pack.name} default`,
    },
    next_steps: [
      `GET /v1/entities/${publicId}/accounts — review the seeded chart of accounts`,
      `GET /v1/entities/${publicId}/tax-codes — check the tax codes and rates apply to this business`,
      `PUT /v1/entities/${publicId}/entity-doc — write down what you know about the company`,
    ],
  };
}

function initialEntityDoc(
  name: string,
  jurisdiction: string,
  currency: string,
  taxLabel: string,
  mandateStartDate?: string,
): string {
  return `# ${name}

## Basics
- Jurisdiction: ${jurisdiction}
- Functional currency: ${currency}
- Indirect tax: ${taxLabel}
- Mandate starts: ${
    mandateStartDate
      ? `${mandateStartDate} — before that date the figures are the previous bookkeeper's, and what crosses the line is an opening balance rather than something to post`
      : "_no date agreed. Ask before treating anything as an opening balance._"
  }

## What this company does
_Not yet known. Fill this in — it is the first thing the next session reads._

## Booking conventions
_Record the decisions that were judgement calls, so they stay consistent across sessions._

## Recurring transactions
_Subscriptions, payroll runs, standing charges: what they are and where they book._

## Open questions
_Things nobody has resolved yet. The ask itself belongs in a thread, where the
client can see it and answer it; what belongs here is what it depends on._

## Learnings
_Anything discovered the hard way. Append, do not overwrite._
`;
}

export async function listEntities(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const limit = readLimit(input.query);
  const rows = await ctx.db
    .query("entities")
    .withIndex("by_org", (q) => q.eq("organizationId", ctx.auth.organizationId))
    .collect();
  const filtered = input.query.status
    ? rows.filter((e) => e.status === input.query.status)
    : rows.filter((e) => e.status === "active");
  return pageOf(filtered.map(entityOut), limit, input.query.cursor, (e) => e.id);
}

export async function getEntity(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const pack = getJurisdiction(entity.jurisdiction);

  const accounts = await ctx.db
    .query("accounts")
    .withIndex("by_entity", (q) => q.eq("entityId", entity._id))
    .collect();
  const open = await ctx.db
    .query("threads")
    .withIndex("by_entity_status", (q) => q.eq("entityId", entity._id).eq("status", "open"))
    .collect();

  return {
    ...entityOut(entity),
    jurisdiction_profile: {
      name: pack.name,
      tax_system: pack.taxSystem,
      tax_label: pack.taxLabel,
      tax_authority: pack.labels.taxAuthority,
      subdivision_label: pack.subdivisionLabel,
    },
    counts: {
      accounts: accounts.filter((a) => a.isActive).length,
      open_threads: open.length,
      // Split by whose move it is, because the two mean different things to
      // whoever is reading: one is a chase, the other is work on your desk.
      waiting_on_client: open.filter((t) => t.waitingOn === "client").length,
      waiting_on_firm: open.filter((t) => t.waitingOn === "firm").length,
    },
  };
}

const PATCH_FIELDS = [
  "name", "legal_name", "subdivision", "accounting_basis", "tax_id",
  "tax_registered", "tax_filing_frequency", "tax_scheme", "mandate_start_date",
  "address", "status",
] as const;

export async function updateEntity(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  requireCapability(ctx, "entities.manage");
  const entity = await loadEntity(ctx, input.params.entityId);
  const body = asObject(input.body);
  rejectUnknown(body, PATCH_FIELDS, "PATCH /v1/entities/{entity}");
  const pack = getJurisdiction(entity.jurisdiction);

  const patch: Record<string, unknown> = {};
  if (body.name !== undefined) patch.name = str(body, "name", { max: 200 });
  if (body.legal_name !== undefined) patch.legalName = optStr(body, "legal_name", { max: 200 });
  if (body.subdivision !== undefined) {
    const sub = str(body, "subdivision").toUpperCase();
    if (!pack.subdivisions.some((s) => s.code === sub)) {
      fail("invalid_field", `"${sub}" is not a ${pack.subdivisionLabel} of ${pack.name}.`, {
        field: "subdivision",
      });
    }
    patch.subdivision = sub;
  }
  if (body.accounting_basis !== undefined) {
    patch.accountingBasis = enumOf(body, "accounting_basis", ["accrual", "cash"] as const);
  }
  if (body.tax_id !== undefined) {
    const taxId = optStr(body, "tax_id");
    if (taxId && !pack.validateTaxId(taxId)) {
      fail("invalid_field", `"${taxId}" is not a valid ${pack.taxIdLabel}.`, {
        field: "tax_id",
        hint: `Expected format like ${pack.taxIdExample}.`,
      });
    }
    patch.taxId = taxId;
  }
  if (body.tax_registered !== undefined) patch.taxRegistered = bool(body, "tax_registered", true);
  if (body.tax_filing_frequency !== undefined) {
    patch.taxFilingFrequency = enumOf(body, "tax_filing_frequency", pack.supportedFilingFrequencies);
  }
  if (body.tax_scheme !== undefined) {
    const scheme = str(body, "tax_scheme");
    if (!pack.taxSchemes.some((s) => s.code === scheme)) {
      fail("invalid_field", `"${scheme}" is not a tax scheme available in ${pack.name}.`, {
        field: "tax_scheme",
        hint: `Available: ${pack.taxSchemes.map((s) => s.code).join(", ")}.`,
      });
    }
    patch.taxScheme = scheme;
  }
  // Patchable, and deliberately so: a handover date agreed in one meeting is
  // renegotiated in the next, and the books have to be able to follow. `null`
  // clears it back to "no date agreed", the same way `tax_id` above clears.
  if (body.mandate_start_date !== undefined) {
    patch.mandateStartDate = body.mandate_start_date
      ? assertDate(body.mandate_start_date, "mandate_start_date")
      : undefined;
  }
  if (body.address !== undefined) patch.address = readAddress(body.address);
  if (body.status !== undefined) patch.status = enumOf(body, "status", ["active", "archived"] as const);

  // The functional currency is deliberately absent from PATCH_FIELDS. Changing
  // it would silently reinterpret every base amount already posted; the only
  // correct way to change it is to open new books.
  await ctx.db.patch(entity._id, patch);
  await audit(ctx, {
    entityId: entity._id,
    action: "entity.update",
    resourceType: "entity",
    resourceId: entity.publicId,
    summary: `Updated ${Object.keys(patch).join(", ") || "nothing"}.`,
  });
  return entityOut((await ctx.db.get(entity._id))!);
}

export async function listJurisdictionsOp(_ctx: ReadCtx, _input: OpInput) {
  return {
    data: listJurisdictions().map((p) => ({
      code: p.code,
      name: p.name,
      default_currency: p.defaultCurrency,
      tax_system: p.taxSystem,
      tax_label: p.taxLabel,
      tax_id_label: p.taxIdLabel,
      subdivision_label: p.subdivisionLabel,
      default_filing_frequency: p.defaultFilingFrequency,
      account_count: p.accounts.length,
    })),
  };
}

export async function getJurisdictionOp(_ctx: ReadCtx, input: OpInput) {
  const pack = getJurisdiction(input.params.code);
  return {
    code: pack.code,
    object: "jurisdiction",
    name: pack.name,
    country_code: pack.countryCode,
    default_currency: pack.defaultCurrency,
    common_currencies: pack.commonCurrencies,
    tax_system: pack.taxSystem,
    tax_label: pack.taxLabel,
    tax_id: { label: pack.taxIdLabel, example: pack.taxIdExample },
    subdivision_label: pack.subdivisionLabel,
    subdivisions: pack.subdivisions,
    filing: {
      default_frequency: pack.defaultFilingFrequency,
      supported_frequencies: pack.supportedFilingFrequencies,
      schemes: pack.taxSchemes,
      authority: pack.labels.taxAuthority,
    },
    default_fiscal_year_end: pack.defaultFiscalYearEnd,
    chart_of_accounts: pack.accounts.map((a) => ({
      code: a.code,
      name: a.name,
      type: a.type,
      subtype: a.subtype,
      role: a.role,
    })),
    tax_codes: pack.taxCodes({ subdivision: input.query.subdivision }).map((t) => ({
      code: t.code,
      name: t.name,
      rate_ppm: t.ratePpm,
      rate_percent: t.ratePpm / 10_000,
      kind: t.kind,
      applies_to: t.appliesTo,
      reclaimable: t.reclaimable,
      report_box: t.reportBox,
      note: t.note,
    })),
    labels: pack.labels,
    guidance: pack.guidance,
  };
}

/** Sequential document numbers (INV-0001). Kept on the entity so two concurrent
 *  invoice creations cannot collide — Convex serializes the transactions. */
export async function nextNumber(ctx: WriteCtx, entityId: import("../_generated/dataModel").Id<"entities">, kind: string, prefix: string): Promise<string> {
  const entity = (await ctx.db.get(entityId))!;
  const counters = { ...(entity.counters ?? {}) };
  const next = (counters[kind] ?? 0) + 1;
  counters[kind] = next;
  await ctx.db.patch(entityId, { counters });
  return `${prefix}-${String(next).padStart(4, "0")}`;
}

export { accountOut, taxCodeOut };
