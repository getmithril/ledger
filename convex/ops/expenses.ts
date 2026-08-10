// Expenses and manual journal entries.
//
// An expense is a bill and its payment collapsed into one document: the money
// has already left, so there is no payable to track. It exists separately
// because forcing "create bill, then create payment" on every card purchase is
// two calls and an intermediate state that never meant anything.
//
// The manual journal entry is the escape hatch. Everything else in this API is
// a convenience over it, and anything the convenience layer cannot express —
// depreciation, accruals, opening balances, a correction — is written here
// directly. It is the one endpoint that accepts raw debits and credits.

import type { Doc, Id } from "../_generated/dataModel";
import { fail } from "../lib/errors";
import { assertDate, resolveRange } from "../lib/dates";
import { newId } from "../lib/ids";
import { assertInteger, formatMinor, normalizeCurrency } from "../lib/money";
import { arr, asObject, enumOf, num, optNum, optRecord, optStr, rejectUnknown, str } from "../lib/request";
import { audit } from "../model/audit";
import { loadEntity, requireScope, type ReadCtx, type WriteCtx } from "../model/context";
import { requireRate } from "../model/fx";
import { matches, pageOf, readLimit } from "../model/paginate";
import { postEntry, reverseEntry, type PostingLine } from "../model/posting";
import { resolveAccount, resolveParty, resolveTaxCode } from "../model/resolve";
import { validateDimensions } from "../model/dimensions";
import { expenseOut, journalEntryOut } from "../model/serialize";
import { buildPostings, documentTotals, parseLines, readDocumentBasics, toStoredLines } from "./lines";
import { upsertPartyDoc } from "./accounts";
import { attachDocuments, documentsFor } from "./documents";
import type { OpInput } from "./types";

const EXPENSE_FIELDS = [
  "date", "vendor", "party", "paid_from", "account", "currency", "fx_rate",
  "lines", "memo", "reference", "external_id", "tax_inclusive",
  "default_tax_code", "create_party_if_missing", "documents",
] as const;

export async function createExpense(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const body = asObject(input.body);
  rejectUnknown(body, EXPENSE_FIELDS, "POST /v1/entities/{entity}/expenses");

  const externalId = optStr(body, "external_id");
  if (externalId) {
    const existing = await ctx.db
      .query("expenses")
      .withIndex("by_entity_external", (q) => q.eq("entityId", entity._id).eq("externalId", externalId))
      .unique();
    if (existing) {
      fail("conflict", `An expense with external_id "${externalId}" already exists (${existing.publicId}).`, {
        field: "external_id",
      });
    }
  }

  const date = assertDate(body.date ?? ctx.today, "date");
  const basics = readDocumentBasics(body, entity);
  const currency = normalizeCurrency(basics.currency, "currency");
  const fxRate = await requireRate(
    ctx, entity._id, entity.publicId, currency, entity.functionalCurrency, date,
    body.fx_rate as number | undefined,
  );

  const paidFrom = await resolveAccount(
    ctx, entity._id, optStr(body, "paid_from") ?? optStr(body, "account") ?? "role:bank", "paid_from",
  );

  const partyRef = optStr(body, "vendor") ?? optStr(body, "party");
  let party: Doc<"parties"> | undefined;
  if (partyRef) {
    if (body.create_party_if_missing === true) {
      const existing = await ctx.db
        .query("parties")
        .withIndex("by_entity_name", (q) => q.eq("entityId", entity._id).eq("name", partyRef))
        .first();
      party = existing ?? (await upsertPartyDoc(ctx, entity._id, { name: partyRef, kind: "vendor" }));
    } else {
      party = await resolveParty(ctx, entity._id, partyRef, "vendor");
    }
  }

  const lines = await parseLines(ctx, entity, arr(body, "lines", { min: 1, max: 500 }), {
    side: "purchases",
    taxInclusive: basics.taxInclusive,
    defaultTaxCode: optStr(body, "default_tax_code") ?? party?.defaultTaxCode,
  });
  const totals = documentTotals(lines);

  const postings = await buildPostings(ctx, entity, lines, {
    side: "purchases",
    currency,
    fxRate,
    partyId: party?._id,
    counterAccount: paidFrom,
    sign: 1,
    descriptionPrefix: party ? `Expense — ${party.name}` : "Expense",
  });

  const { entry, lines: entryLines } = await postEntry(ctx, {
    entity,
    date,
    memo: optStr(body, "memo") ?? (party ? `Expense — ${party.name}` : "Expense"),
    sourceType: "expense",
    lines: postings,
  });

  const publicId = newId("expense");
  const expenseId = await ctx.db.insert("expenses", {
    publicId,
    entityId: entity._id,
    date,
    partyId: party?._id,
    partyPublicId: party?.publicId,
    partyName: party?.name,
    paymentAccountId: paidFrom._id,
    paymentAccountCode: paidFrom.code,
    currency,
    fxRate: currency === entity.functionalCurrency ? undefined : fxRate,
    lines: toStoredLines(lines),
    subtotal: totals.subtotal,
    taxTotal: totals.taxTotal,
    total: totals.total,
    memo: optStr(body, "memo", { max: 4000 }),
    reference: optStr(body, "reference", { max: 200 }),
    status: "posted",
    journalEntryId: entry._id,
    externalId,
    createdAt: ctx.now,
  });
  await ctx.db.patch(entry._id, { sourceId: publicId });

  await audit(ctx, {
    entityId: entity._id,
    action: "expense.create",
    resourceType: "expense",
    resourceId: publicId,
    summary: `Recorded expense of ${formatMinor(totals.total, currency)} paid from ${paidFrom.code}.`,
  });

  return {
    ...expenseOut((await ctx.db.get(expenseId))!),
    journal_entry: journalEntryOut((await ctx.db.get(entry._id))!, entryLines),
    documents: await attachDocuments(ctx, entity._id, body.documents, "expense", publicId),
  };
}

export async function listExpenses(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  let rows = await ctx.db
    .query("expenses")
    .withIndex("by_entity_date", (q) => q.eq("entityId", entity._id))
    .order("desc")
    .collect();
  const q = input.query;
  if (q.from) rows = rows.filter((e) => e.date >= assertDate(q.from, "from"));
  if (q.to) rows = rows.filter((e) => e.date <= assertDate(q.to, "to"));
  if (q.status) rows = rows.filter((e) => e.status === q.status);
  // An expense has no number of its own, so what somebody has to go on is who
  // was paid and what they wrote down about it.
  if (q.search) rows = rows.filter((e) => matches(q.search, e.partyName, e.reference, e.memo));
  const page = pageOf(rows, readLimit(q), q.cursor, (r) => r.publicId);
  return { data: page.data.map(expenseOut), page: page.page };
}

export async function getExpense(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const row = await ctx.db
    .query("expenses")
    .withIndex("by_public_id", (q) => q.eq("publicId", input.params.expenseId))
    .unique();
  if (!row || row.entityId !== entity._id) {
    fail("not_found", `No expense "${input.params.expenseId}" on this entity.`);
  }
  return { ...expenseOut(row), documents: await documentsFor(ctx, entity._id, "expense", row.publicId) };
}

export async function voidExpense(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const row = await ctx.db
    .query("expenses")
    .withIndex("by_public_id", (q) => q.eq("publicId", input.params.expenseId))
    .unique();
  if (!row || row.entityId !== entity._id) {
    fail("not_found", `No expense "${input.params.expenseId}" on this entity.`);
  }
  if (row.status === "void") fail("already_void", "This expense is already void.");

  let reversal = null;
  if (row.journalEntryId) {
    const je = await ctx.db.get(row.journalEntryId);
    if (je && je.status !== "void") {
      const r = await reverseEntry(ctx, entity, je.publicId, { memo: `Void expense ${row.publicId}` });
      reversal = journalEntryOut(r.entry, r.lines);
    }
  }
  await ctx.db.patch(row._id, { status: "void" });
  await audit(ctx, {
    entityId: entity._id,
    action: "expense.void",
    resourceType: "expense",
    resourceId: row.publicId,
    summary: `Voided expense of ${formatMinor(row.total, row.currency)}.`,
  });
  return { ...expenseOut((await ctx.db.get(row._id))!), reversal_journal_entry: reversal };
}

// ------------------------------------------------------------ journal entries

const JE_FIELDS = ["date", "memo", "lines", "status", "external_id", "currency", "fx_rate", "source_type", "documents"] as const;
const JE_LINE_FIELDS = [
  "account", "description", "amount", "debit", "credit", "currency", "fx_rate",
  "tax_code", "party", "dimensions",
] as const;

export async function createJournalEntry(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const body = asObject(input.body);
  rejectUnknown(body, JE_FIELDS, "POST /v1/entities/{entity}/journal-entries");

  const externalId = optStr(body, "external_id");
  if (externalId) {
    const existing = await ctx.db
      .query("journalEntries")
      .withIndex("by_entity_external", (q) => q.eq("entityId", entity._id).eq("externalId", externalId))
      .unique();
    if (existing) {
      fail("conflict", `A journal entry with external_id "${externalId}" already exists (${existing.publicId}).`, {
        field: "external_id",
      });
    }
  }

  const date = assertDate(body.date ?? ctx.today, "date");
  const defaultCurrency = normalizeCurrency(optStr(body, "currency") ?? entity.functionalCurrency, "currency");
  const rawLines = arr(body, "lines", { min: 2, max: 1000 });

  const postings: PostingLine[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const l = asObject(rawLines[i], `\`lines[${i}]\``);
    rejectUnknown(l, JE_LINE_FIELDS, `lines[${i}]`);

    const account = await resolveAccount(ctx, entity._id, str(l, "account"), `lines[${i}].account`);
    const currency = normalizeCurrency(optStr(l, "currency") ?? defaultCurrency, `lines[${i}].currency`);

    // Accept either the signed form or the accountant's two-column form.
    let amount: number;
    const hasDebit = l.debit !== undefined && l.debit !== null;
    const hasCredit = l.credit !== undefined && l.credit !== null;
    if (l.amount !== undefined) {
      if (hasDebit || hasCredit) {
        fail("invalid_field", `\`lines[${i}]\` sets both \`amount\` and \`debit\`/\`credit\`.`, {
          field: `lines[${i}].amount`,
          hint: "Use one form or the other. `amount` is signed: positive debits, negative credits.",
        });
      }
      amount = assertInteger(num(l, "amount"), `lines[${i}].amount`);
    } else if (hasDebit && hasCredit && num(l, "debit") !== 0 && num(l, "credit") !== 0) {
      fail("invalid_field", `\`lines[${i}]\` has both a debit and a credit.`, {
        field: `lines[${i}].debit`,
        hint: "A line is one or the other. Split it into two lines.",
      });
    } else if (hasDebit) {
      amount = assertInteger(num(l, "debit"), `lines[${i}].debit`);
    } else if (hasCredit) {
      amount = -assertInteger(num(l, "credit"), `lines[${i}].credit`);
    } else {
      fail("missing_field", `\`lines[${i}]\` needs \`amount\`, \`debit\`, or \`credit\`.`, {
        field: `lines[${i}].amount`,
        hint: "`amount` is signed — positive is a debit, negative is a credit.",
      });
    }

    const fxRate = await requireRate(
      ctx, entity._id, entity.publicId, currency, entity.functionalCurrency, date,
      optNum(l, "fx_rate") ?? (body.fx_rate as number | undefined),
    );

    const taxRef = optStr(l, "tax_code");
    const taxCode = taxRef ? await resolveTaxCode(ctx, entity._id, taxRef, `lines[${i}].tax_code`) : undefined;
    const partyRef = optStr(l, "party");
    const party = partyRef ? await resolveParty(ctx, entity._id, partyRef, `lines[${i}].party`) : undefined;

    postings.push({
      accountId: account._id,
      accountCode: account.code,
      accountRole: account.role,
      description: optStr(l, "description", { max: 1000 }),
      amount,
      currency,
      fxRate,
      taxCodeId: taxCode?._id,
      taxCode: taxCode?.code,
      taxDirection: taxCode ? (amount < 0 ? "output" : "input") : undefined,
      partyId: party?._id,
      dimensions: await validateDimensions(ctx, entity._id, optRecord(l, "dimensions"), `lines[${i}].dimensions`),
    });
  }

  const { entry, lines } = await postEntry(ctx, {
    entity,
    date,
    memo: optStr(body, "memo", { max: 4000 }),
    sourceType: optStr(body, "source_type") ?? "manual",
    externalId,
    status: enumOf(body, "status", ["draft", "posted"] as const, "posted"),
    lines: postings,
  });

  await audit(ctx, {
    entityId: entity._id,
    action: "journal_entry.create",
    resourceType: "journal_entry",
    resourceId: entry.publicId,
    summary: `Posted journal entry ${entry.publicId} on ${date} for ${formatMinor(entry.totalBase, entry.currency)}.`,
  });

  return {
    ...journalEntryOut(entry, lines),
    documents: await attachDocuments(ctx, entity._id, body.documents, "journal_entry", entry.publicId),
  };
}

export async function listJournalEntries(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const q = input.query;
  const range = resolveRange(q.period, { today: ctx.today, from: q.from, to: q.to });

  let rows = await ctx.db
    .query("journalEntries")
    .withIndex("by_entity_date", (qq) => qq.eq("entityId", entity._id).gte("date", range.from).lte("date", range.to))
    .order("desc")
    .collect();

  if (q.status) rows = rows.filter((e) => e.status === q.status);
  else rows = rows.filter((e) => e.status !== "void" || q.include_void === "true");
  if (q.source_type) rows = rows.filter((e) => e.sourceType === q.source_type);

  const page = pageOf(rows, readLimit(q), q.cursor, (r) => r.publicId);
  const expand = q.expand !== "false";
  const data = await Promise.all(
    page.data.map(async (e) => {
      const lines = expand
        ? await ctx.db.query("journalLines").withIndex("by_entry", (qq) => qq.eq("journalEntryId", e._id)).collect()
        : [];
      return journalEntryOut(e, lines);
    }),
  );
  return { data, page: page.page, range: { from: range.from, to: range.to, label: range.label } };
}

export async function getJournalEntry(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const entry = await loadEntry(ctx, entity._id, input.params.journalEntryId);
  const lines = await ctx.db
    .query("journalLines")
    .withIndex("by_entry", (q) => q.eq("journalEntryId", entry._id))
    .collect();
  return journalEntryOut(entry, lines);
}

export async function voidJournalEntry(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const entry = await loadEntry(ctx, entity._id, input.params.journalEntryId);
  const body = asObject(input.body ?? {});
  rejectUnknown(body, ["reason", "date"], "POST .../journal-entries/{id}/void");

  if (entry.sourceType !== "manual") {
    fail("conflict", `Journal entry ${entry.publicId} was created by a ${entry.sourceType} and cannot be voided directly.`, {
      hint: `Void the ${entry.sourceType} instead — that reverses this entry and updates the document's status.`,
      details: { source: { type: entry.sourceType, id: entry.sourceId } },
    });
  }

  const r = await reverseEntry(ctx, entity, entry.publicId, {
    date: body.date ? assertDate(body.date, "date") : undefined,
    memo: body.reason ? `Reversal — ${body.reason}` : undefined,
  });
  await audit(ctx, {
    entityId: entity._id,
    action: "journal_entry.void",
    resourceType: "journal_entry",
    resourceId: entry.publicId,
    summary: `Reversed journal entry ${entry.publicId}.`,
  });
  return journalEntryOut(r.entry, r.lines);
}

async function loadEntry(ctx: ReadCtx, entityId: Id<"entities">, ref: string): Promise<Doc<"journalEntries">> {
  const byId = await ctx.db
    .query("journalEntries")
    .withIndex("by_public_id", (q) => q.eq("publicId", ref))
    .unique();
  if (byId && byId.entityId === entityId) return byId;
  const byExternal = await ctx.db
    .query("journalEntries")
    .withIndex("by_entity_external", (q) => q.eq("entityId", entityId).eq("externalId", ref))
    .unique();
  if (byExternal) return byExternal;
  fail("not_found", `No journal entry matching "${ref}" on this entity.`);
}
