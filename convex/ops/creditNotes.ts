// Credit notes.
//
// The correct way to undo an invoice that has already been sent and paid, and
// the reason `void` refuses to touch a paid document. A credit note is its own
// document with its own tax effect — reversing output tax on the return for the
// period it is issued in, not the period the original invoice was in — which is
// exactly what a tax authority expects to see and what a silent void destroys.

import type { Doc, Id } from "../_generated/dataModel";
import { fail } from "../lib/errors";
import { assertDate } from "../lib/dates";
import { newId } from "../lib/ids";
import { assertNonNegative, formatMinor, normalizeCurrency } from "../lib/money";
import { arr, asObject, enumOf, num, optStr, rejectUnknown } from "../lib/request";
import { audit } from "../model/audit";
import { loadEntity, requireScope, type ReadCtx, type WriteCtx } from "../model/context";
import { requireRate } from "../model/fx";
import { pageOf, readLimit } from "../model/paginate";
import { postEntry } from "../model/posting";
import { requireRole, resolveParty } from "../model/resolve";
import { creditNoteOut, journalEntryOut } from "../model/serialize";
import { nextNumber } from "./entities";
import { buildPostings, documentTotals, parseLines, readDocumentBasics, toStoredLines } from "./lines";
import { loadDoc, refreshDocumentBalance } from "./trade";
import { attachDocuments } from "./documents";
import type { OpInput } from "./types";

const FIELDS = [
  "direction", "party", "customer", "vendor", "date", "currency", "fx_rate",
  "lines", "reason", "number", "external_id", "tax_inclusive", "apply_to",
  "default_tax_code", "documents",
] as const;

export async function createCreditNote(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const body = asObject(input.body);
  rejectUnknown(body, FIELDS, "POST /v1/entities/{entity}/credit-notes");

  const direction = enumOf(body, "direction", ["customer", "vendor"] as const, "customer");
  const isCustomer = direction === "customer";
  const side = isCustomer ? ("sales" as const) : ("purchases" as const);

  const partyRef = optStr(body, "party") ?? optStr(body, "customer") ?? optStr(body, "vendor");
  if (!partyRef) {
    fail("missing_field", "`party` is required.", { field: "party" });
  }
  const party = await resolveParty(ctx, entity._id, partyRef, "party");

  const date = assertDate(body.date ?? ctx.today, "date");
  const basics = readDocumentBasics(body, entity);
  const currency = normalizeCurrency(basics.currency, "currency");
  const fxRate = await requireRate(
    ctx, entity._id, entity.publicId, currency, entity.functionalCurrency, date,
    body.fx_rate as number | undefined,
  );

  const lines = await parseLines(ctx, entity, arr(body, "lines", { min: 1, max: 500 }), {
    side,
    taxInclusive: basics.taxInclusive,
    defaultTaxCode: optStr(body, "default_tax_code") ?? party.defaultTaxCode,
  });
  const totals = documentTotals(lines);
  if (totals.total <= 0) {
    fail("invalid_field", "A credit note must have a positive total.", {
      field: "lines",
      hint: "State the amount being credited as a positive number; the sign is applied for you.",
    });
  }

  const counterRole = isCustomer ? "accounts_receivable" : "accounts_payable";
  const counter = await requireRole(ctx, entity._id, counterRole, "post a credit note");

  // sign -1 mirrors the original document: revenue is debited back, output tax
  // is reversed, and the receivable falls.
  const postings = await buildPostings(ctx, entity, lines, {
    side,
    currency,
    fxRate,
    partyId: party._id,
    counterAccount: counter,
    sign: -1,
    descriptionPrefix: `Credit note — ${party.name}`,
  });

  const number = optStr(body, "number") ?? (await nextNumber(ctx, entity._id, "credit_note", "CN"));
  const { entry, lines: entryLines } = await postEntry(ctx, {
    entity,
    date,
    memo: `Credit note ${number} — ${party.name}${body.reason ? ` — ${body.reason}` : ""}`,
    sourceType: "credit_note",
    lines: postings,
  });

  const publicId = newId("creditNote");
  const cnId = await ctx.db.insert("creditNotes", {
    publicId,
    entityId: entity._id,
    number,
    direction,
    partyId: party._id,
    partyPublicId: party.publicId,
    partyName: party.name,
    date,
    currency,
    fxRate: currency === entity.functionalCurrency ? undefined : fxRate,
    lines: toStoredLines(lines),
    subtotal: totals.subtotal,
    taxTotal: totals.taxTotal,
    total: totals.total,
    amountApplied: 0,
    amountRemaining: totals.total,
    allocations: [],
    status: "open",
    reason: optStr(body, "reason", { max: 1000 }),
    journalEntryId: entry._id,
    externalId: optStr(body, "external_id"),
    createdAt: ctx.now,
    updatedAt: ctx.now,
  });
  await ctx.db.patch(entry._id, { sourceId: publicId });

  // Optionally apply it straight away to the documents it relates to.
  const applied: unknown[] = [];
  if (body.apply_to !== undefined) {
    const results = await applyCredit(ctx, entity._id, cnId, arr(body, "apply_to", { max: 100 }), isCustomer);
    applied.push(...results);
  }

  await audit(ctx, {
    entityId: entity._id,
    action: "credit_note.create",
    resourceType: "credit_note",
    resourceId: publicId,
    summary: `Issued credit note ${number} to ${party.name} for ${formatMinor(totals.total, currency)}.`,
  });

  return {
    ...creditNoteOut((await ctx.db.get(cnId))!),
    applied,
    journal_entry: journalEntryOut((await ctx.db.get(entry._id))!, entryLines),
    documents: await attachDocuments(ctx, entity._id, body.documents, "credit_note", publicId),
  };
}

async function applyCredit(
  ctx: WriteCtx,
  entityId: Id<"entities">,
  creditNoteId: Id<"creditNotes">,
  raw: unknown[],
  isCustomer: boolean,
) {
  const kind = isCustomer ? ("invoice" as const) : ("bill" as const);
  const cn = (await ctx.db.get(creditNoteId))!;
  let remaining = cn.amountRemaining;
  const allocations = [...cn.allocations];
  const results: unknown[] = [];

  for (let i = 0; i < raw.length; i++) {
    const a = asObject(raw[i], `\`apply_to[${i}]\``);
    rejectUnknown(a, [kind, "document", "amount"], `apply_to[${i}]`);
    const ref = optStr(a, kind) ?? optStr(a, "document");
    if (!ref) {
      fail("missing_field", `\`apply_to[${i}].${kind}\` is required.`, { field: `apply_to[${i}].${kind}` });
    }
    const doc = await loadDoc(ctx, entityId, kind, ref);
    if (doc.status === "void" || doc.status === "draft") {
      fail("document_not_open", `${kind} ${doc.number} is ${doc.status}; a credit cannot be applied to it.`, {
        field: `apply_to[${i}].${kind}`,
      });
    }
    // Both balances below are counted in their own currency, so applying across
    // a currency boundary would relieve the wrong amount — CHF 500.00 taken off
    // a EUR invoice as if it were EUR 500.00. Which rate should apply is a
    // judgement (issue date? credit date?) with a real effect on the receivable,
    // so it is the caller's to make, explicitly, by raising the credit note in
    // the document's currency.
    if (doc.currency !== cn.currency) {
      fail("currency_mismatch", `Credit note ${cn.number} is in ${cn.currency}; ${kind} ${doc.number} is in ${doc.currency}.`, {
        field: `apply_to[${i}].${kind}`,
        hint:
          `Raise the credit note in ${doc.currency} to apply it to this ${kind}. ` +
          "Applying across currencies would have to invent an exchange rate, and the rate chosen changes what the customer still owes.",
        details: { credit_note_currency: cn.currency, document_currency: doc.currency },
      });
    }
    const requested = a.amount !== undefined
      ? assertNonNegative(num(a, "amount"), `apply_to[${i}].amount`)
      : Math.min(remaining, doc.amountDue);

    if (requested > doc.amountDue) {
      fail("overallocated", `Applying ${requested} to ${kind} ${doc.number}, which only has ${doc.amountDue} outstanding.`, {
        field: `apply_to[${i}].amount`,
        details: { amount_due: doc.amountDue },
      });
    }
    if (requested > remaining) {
      fail("overallocated", `The credit note has only ${remaining} left to apply.`, {
        field: `apply_to[${i}].amount`,
        details: { remaining },
      });
    }

    await ctx.db.patch(doc._id, { amountCredited: doc.amountCredited + requested });
    const updated = await refreshDocumentBalance(ctx, kind, doc._id);
    allocations.push({ documentType: kind, documentId: doc.publicId, amount: requested });
    remaining -= requested;
    results.push({
      id: updated.publicId,
      number: updated.number,
      amount_applied: requested,
      amount_due: updated.amountDue,
      status: updated.status,
    });
  }

  const applied = cn.total - remaining;
  await ctx.db.patch(creditNoteId, {
    allocations,
    amountApplied: applied,
    amountRemaining: remaining,
    status: remaining === 0 ? "applied" : applied > 0 ? "partially_applied" : "open",
    updatedAt: ctx.now,
  });
  return results;
}

export async function applyCreditNoteOp(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const cn = await loadCreditNote(ctx, entity._id, input.params.creditNoteId);
  const body = asObject(input.body);
  rejectUnknown(body, ["apply_to"], "POST .../credit-notes/{id}/apply");

  if (cn.status === "void") {
    fail("already_void", `Credit note ${cn.number} is void.`);
  }
  if (cn.amountRemaining === 0) {
    fail("conflict", `Credit note ${cn.number} is fully applied.`, {
      details: { amount_applied: cn.amountApplied },
    });
  }

  const applied = await applyCredit(
    ctx, entity._id, cn._id, arr(body, "apply_to", { min: 1, max: 100 }), cn.direction === "customer",
  );
  await audit(ctx, {
    entityId: entity._id,
    action: "credit_note.apply",
    resourceType: "credit_note",
    resourceId: cn.publicId,
    summary: `Applied credit note ${cn.number} to ${applied.length} document(s).`,
  });
  return { ...creditNoteOut((await ctx.db.get(cn._id))!), applied };
}

export async function listCreditNotes(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  let rows = await ctx.db
    .query("creditNotes")
    .withIndex("by_entity_date", (q) => q.eq("entityId", entity._id))
    .order("desc")
    .collect();
  const q = input.query;
  if (q.status) rows = rows.filter((c) => c.status === q.status);
  if (q.direction) rows = rows.filter((c) => c.direction === q.direction);
  if (q.from) rows = rows.filter((c) => c.date >= assertDate(q.from, "from"));
  if (q.to) rows = rows.filter((c) => c.date <= assertDate(q.to, "to"));
  const page = pageOf(rows, readLimit(q), q.cursor, (r) => r.publicId);
  return { data: page.data.map(creditNoteOut), page: page.page };
}

export async function getCreditNote(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  return creditNoteOut(await loadCreditNote(ctx, entity._id, input.params.creditNoteId));
}

async function loadCreditNote(ctx: ReadCtx, entityId: Id<"entities">, ref: string): Promise<Doc<"creditNotes">> {
  const byId = await ctx.db
    .query("creditNotes")
    .withIndex("by_public_id", (q) => q.eq("publicId", ref))
    .unique();
  if (byId && byId.entityId === entityId) return byId;
  const byExternal = await ctx.db
    .query("creditNotes")
    .withIndex("by_entity_external", (q) => q.eq("entityId", entityId).eq("externalId", ref))
    .unique();
  if (byExternal) return byExternal;
  fail("not_found", `No credit note matching "${ref}" on this entity.`);
}
