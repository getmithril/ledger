// Payments — money in and money out, applied to the documents it settles.
//
// A payment has two jobs and it is worth being explicit that they are separate:
// it moves cash in the ledger, and it settles a receivable or payable. The
// second is what makes an aging report mean anything, and it is the part most
// bookkeeping integrations get loose about — a "payment" that only debits the
// bank leaves the invoice open forever.
//
// Allocations here are explicit by default and can be automatic on request
// (`auto_apply: "oldest_first"`), because an agent reconciling a bank feed
// usually knows the customer and the amount but not which of four open
// invoices it settles. Whatever is not allocated stays on the party's account
// as a credit balance rather than being silently absorbed.

import type { Doc, Id } from "../_generated/dataModel";
import { fail } from "../lib/errors";
import { assertDate } from "../lib/dates";
import { newId } from "../lib/ids";
import {
  FX_SCALE, assertNonNegative, convertMinor, convertMinorInverse, formatMinor, normalizeCurrency,
} from "../lib/money";
import { arr, asObject, enumOf, num, optStr, rejectUnknown, str } from "../lib/request";
import { audit } from "../model/audit";
import { loadEntity, requireScope, type ReadCtx, type WriteCtx } from "../model/context";
import { requireRate } from "../model/fx";
import { matches, pageOf, readLimit } from "../model/paginate";
import { postEntry, reverseEntry, type PostingLine } from "../model/posting";
import { requireRole, resolveAccount, resolveParty } from "../model/resolve";
import { journalEntryOut, paymentOut } from "../model/serialize";
import { loadDoc, refreshDocumentBalance } from "./trade";
import type { OpInput } from "./types";

const PAYMENT_FIELDS = [
  "direction", "party", "customer", "vendor", "date", "amount", "currency",
  "fx_rate", "account", "allocations", "auto_apply", "method", "reference",
  "memo", "external_id", "fees",
] as const;

export async function createPayment(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const body = asObject(input.body);
  rejectUnknown(body, PAYMENT_FIELDS, "POST /v1/entities/{entity}/payments");

  const direction = enumOf(body, "direction", ["received", "made"] as const);
  const isReceipt = direction === "received";

  const externalId = optStr(body, "external_id");
  if (externalId) {
    const existing = await ctx.db
      .query("payments")
      .withIndex("by_entity_external", (q) => q.eq("entityId", entity._id).eq("externalId", externalId))
      .unique();
    if (existing) {
      fail("conflict", `A payment with external_id "${externalId}" already exists (${existing.publicId}).`, {
        field: "external_id",
      });
    }
  }

  const date = assertDate(body.date ?? ctx.today, "date");
  const amount = assertNonNegative(num(body, "amount"), "amount");
  if (amount === 0) {
    fail("invalid_field", "`amount` must be greater than zero.", { field: "amount" });
  }

  const currency = normalizeCurrency(
    optStr(body, "currency") ?? entity.functionalCurrency,
    "currency",
  );
  const fxRate = await requireRate(
    ctx,
    entity._id,
    entity.publicId,
    currency,
    entity.functionalCurrency,
    date,
    body.fx_rate as number | undefined,
  );

  const cashAccount = await resolveAccount(
    ctx,
    entity._id,
    optStr(body, "account") ?? "role:bank",
    "account",
  );

  const partyRef = optStr(body, "party") ?? optStr(body, "customer") ?? optStr(body, "vendor");
  const party = partyRef ? await resolveParty(ctx, entity._id, partyRef, "party") : undefined;

  // --- work out what this payment settles
  const docKind = isReceipt ? ("invoice" as const) : ("bill" as const);
  const amountBase = convertMinor(amount, currency, entity.functionalCurrency, fxRate);
  let allocations = await readAllocations(ctx, entity, body, docKind, amountBase);

  const autoApply = optStr(body, "auto_apply");
  if (autoApply) {
    if (autoApply !== "oldest_first") {
      fail("invalid_field", '`auto_apply` currently supports only "oldest_first".', {
        field: "auto_apply",
      });
    }
    if (!party) {
      fail("missing_field", "`auto_apply` needs a `party` so it knows whose documents to settle.", {
        field: "party",
      });
    }
    if (allocations.length > 0) {
      fail("invalid_field", "Send either `allocations` or `auto_apply`, not both.", {
        field: "auto_apply",
      });
    }
    allocations = await autoAllocate(ctx, entity, party._id, docKind, amount, currency);
  }

  const allocatedBase = allocations.reduce((a, x) => a + x.baseAmount, 0);
  if (allocatedBase > amountBase) {
    fail("overallocated", "The allocations add up to more than the payment.", {
      field: "allocations",
      hint:
        `Payment is ${formatMinor(amountBase, entity.functionalCurrency)}, allocations total ` +
        `${formatMinor(allocatedBase, entity.functionalCurrency)}.`,
      details: { payment_amount: amountBase, allocated: allocatedBase, currency: entity.functionalCurrency },
    });
  }
  // Whatever the allocations did not clear stays as a credit on the party, in
  // the currency the money actually arrived in.
  const unappliedBase = amountBase - allocatedBase;
  const unappliedAmount = convertMinorInverse(unappliedBase, currency, entity.functionalCurrency, fxRate);

  // --- post it
  const counterRole = isReceipt ? "accounts_receivable" : "accounts_payable";
  const counter = await requireRole(ctx, entity._id, counterRole, `settle a ${direction} payment`);

  // One receivable/payable line per document, each at that document's own rate,
  // so a foreign-currency balance is relieved at the value it was booked at.
  const postings: PostingLine[] = [
    {
      accountId: cashAccount._id,
      accountCode: cashAccount.code,
      accountRole: cashAccount.role,
      description: `Payment ${direction}${party ? ` — ${party.name}` : ""}`,
      amount: isReceipt ? amount : -amount,
      baseAmount: isReceipt ? amountBase : -amountBase,
      currency,
      fxRate,
      partyId: party?._id,
    },
    ...allocations.map((a) => ({
      accountId: counter._id,
      accountCode: counter.code,
      accountRole: counter.role,
      description: `${a.partyName} — ${a.number}`,
      amount: isReceipt ? -a.amount : a.amount,
      baseAmount: isReceipt ? -a.baseAmount : a.baseAmount,
      currency: a.currency,
      fxRate: a.fxRate,
      partyId: a.partyId,
    })),
  ];
  if (unappliedBase !== 0) {
    postings.push({
      accountId: counter._id,
      accountCode: counter.code,
      accountRole: counter.role,
      description: `${party ? party.name : "Unapplied"} — on account`,
      amount: isReceipt ? -unappliedAmount : unappliedAmount,
      baseAmount: isReceipt ? -unappliedBase : unappliedBase,
      currency,
      fxRate,
      partyId: party?._id,
    });
  }

  const { entry, lines } = await postEntry(ctx, {
    entity,
    date,
    memo: optStr(body, "memo") ?? `Payment ${direction}${party ? ` — ${party.name}` : ""}`,
    sourceType: "payment",
    lines: postings,
  });

  const publicId = newId("payment");
  const paymentId = await ctx.db.insert("payments", {
    publicId,
    entityId: entity._id,
    direction,
    partyId: party?._id,
    partyPublicId: party?.publicId,
    partyName: party?.name,
    date,
    currency,
    fxRate: currency === entity.functionalCurrency ? undefined : fxRate,
    amount,
    accountId: cashAccount._id,
    accountCode: cashAccount.code,
    allocations: allocations.map((a) => ({
      documentType: docKind,
      documentId: a.documentPublicId,
      amount: a.amount,
    })),
    unappliedAmount,
    method: optStr(body, "method"),
    reference: optStr(body, "reference"),
    memo: optStr(body, "memo", { max: 4000 }),
    status: "posted",
    journalEntryId: entry._id,
    externalId,
    createdAt: ctx.now,
  });
  await ctx.db.patch(entry._id, { sourceId: publicId });

  // --- update what it settled
  const settled: unknown[] = [];
  for (const a of allocations) {
    const doc = (await ctx.db.get(a.documentId))! as Doc<"invoices">;
    await ctx.db.patch(a.documentId as Id<"invoices">, { amountPaid: doc.amountPaid + a.amount });
    const updated = await refreshDocumentBalance(ctx, docKind, a.documentId);
    settled.push({
      id: updated.publicId,
      number: updated.number,
      amount_applied: a.amount,
      currency: updated.currency,
      ...(updated.currency === entity.functionalCurrency
        ? {}
        : { amount_applied_base: a.baseAmount, base_currency: entity.functionalCurrency }),
      amount_due: updated.amountDue,
      status: updated.status,
    });
  }

  await audit(ctx, {
    entityId: entity._id,
    action: "payment.create",
    resourceType: "payment",
    resourceId: publicId,
    summary:
      `Recorded ${formatMinor(amount, currency)} ${direction}` +
      `${party ? ` ${isReceipt ? "from" : "to"} ${party.name}` : ""}, ` +
      `applied to ${allocations.length} ${docKind}(s).`,
  });

  const payment = (await ctx.db.get(paymentId))!;
  return {
    ...paymentOut(payment),
    settled,
    journal_entry: journalEntryOut((await ctx.db.get(entry._id))!, lines),
    ...(payment.unappliedAmount > 0
      ? {
          notice:
            `${formatMinor(payment.unappliedAmount, currency)} is unapplied and sits as a credit on ` +
            `${party ? party.name : "the account"}. Apply it to a document later, or it will show as a ` +
            `credit balance on the aging report.`,
        }
      : {}),
  };
}

type ResolvedAllocation = {
  documentId: Id<"invoices"> | Id<"bills">;
  documentPublicId: string;
  partyId: Id<"parties">;
  partyName: string;
  number: string;
  /** In the document's own currency. */
  amount: number;
  currency: string;
  /** Document currency → functional, scaled. */
  fxRate: number;
  /** `amount` in the functional currency, at the document's rate. */
  baseAmount: number;
};

async function readAllocations(
  ctx: ReadCtx,
  entity: Doc<"entities">,
  body: Record<string, unknown>,
  kind: "invoice" | "bill",
  paymentBase: number,
): Promise<ResolvedAllocation[]> {
  if (body.allocations === undefined) return [];
  const raw = arr(body, "allocations", { max: 200 });
  const out: ResolvedAllocation[] = [];

  for (let i = 0; i < raw.length; i++) {
    const a = asObject(raw[i], `\`allocations[${i}]\``);
    rejectUnknown(a, [kind, "document", "amount"], `allocations[${i}]`);
    const ref = optStr(a, kind) ?? optStr(a, "document");
    if (!ref) {
      fail("missing_field", `\`allocations[${i}].${kind}\` is required.`, {
        field: `allocations[${i}].${kind}`,
        hint: `Give the ${kind} id or its document number.`,
      });
    }
    const doc = await loadDoc(ctx, entity._id, kind, ref);
    if (doc.status === "void" || doc.status === "draft") {
      fail("document_not_open", `${kind} ${doc.number} is ${doc.status} and cannot take a payment.`, {
        field: `allocations[${i}].${kind}`,
        hint: doc.status === "draft" ? `Post it first: POST .../${kind}s/${doc.publicId}/post.` : undefined,
      });
    }
    // An allocation is always stated in the document's own currency — what is
    // being cleared is a balance on that document, not a slice of the payment.
    const amount = assertNonNegative(num(a, "amount"), `allocations[${i}].amount`);
    if (amount > doc.amountDue) {
      fail(
        "overallocated",
        `Allocating ${formatMinor(amount, doc.currency)} to ${kind} ${doc.number}, ` +
          `which only has ${formatMinor(doc.amountDue, doc.currency)} outstanding.`,
        {
          field: `allocations[${i}].amount`,
          hint:
            doc.currency === entity.functionalCurrency
              ? "Reduce the allocation, or leave the excess unapplied by omitting it."
              : `Allocations are read in the ${kind}'s own currency (${doc.currency}).`,
          details: { amount_due: doc.amountDue, currency: doc.currency, requested: amount },
        },
      );
    }
    const fxRate = doc.fxRate ?? FX_SCALE;
    out.push({
      documentId: doc._id,
      documentPublicId: doc.publicId,
      partyId: doc.partyId,
      partyName: doc.partyName,
      number: doc.number,
      amount,
      currency: doc.currency,
      fxRate,
      baseAmount: convertMinor(amount, doc.currency, entity.functionalCurrency, fxRate),
    });
  }

  // Compared in the functional currency, because the allocations need not all be
  // in the same currency as each other, let alone as the payment.
  const total = out.reduce((a, x) => a + x.baseAmount, 0);
  if (total > paymentBase) {
    fail("overallocated", "Allocations exceed the payment amount.", {
      field: "allocations",
      hint: `Compared in ${entity.functionalCurrency}, the payment's functional currency.`,
      details: { payment_amount: paymentBase, allocated: total, currency: entity.functionalCurrency },
    });
  }
  return out;
}

/** Oldest-first allocation. Deliberately restricted to documents in the
 *  payment's own currency: guessing how much of a PHP bill a USD payment was
 *  meant to clear is a judgement the caller has to make, not one to infer. */
async function autoAllocate(
  ctx: ReadCtx,
  entity: Doc<"entities">,
  partyId: Id<"parties">,
  kind: "invoice" | "bill",
  amount: number,
  currency: string,
): Promise<ResolvedAllocation[]> {
  const table = kind === "invoice" ? ("invoices" as const) : ("bills" as const);
  const rows = (await ctx.db
    .query(table)
    .withIndex("by_entity_party", (q) => q.eq("entityId", entity._id).eq("partyId", partyId))
    .collect()) as Doc<"invoices">[];

  const open = rows
    .filter((r) => r.amountDue > 0 && r.status !== "void" && r.status !== "draft" && r.currency === currency)
    .sort((a, b) => a.issueDate.localeCompare(b.issueDate) || a.number.localeCompare(b.number));

  const out: ResolvedAllocation[] = [];
  let left = amount;
  for (const doc of open) {
    if (left <= 0) break;
    const take = Math.min(left, doc.amountDue);
    const fxRate = doc.fxRate ?? FX_SCALE;
    out.push({
      documentId: doc._id,
      documentPublicId: doc.publicId,
      partyId: doc.partyId,
      partyName: doc.partyName,
      number: doc.number,
      amount: take,
      currency: doc.currency,
      fxRate,
      baseAmount: convertMinor(take, doc.currency, entity.functionalCurrency, fxRate),
    });
    left -= take;
  }
  return out;
}

export async function listPayments(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  let rows = await ctx.db
    .query("payments")
    .withIndex("by_entity_date", (q) => q.eq("entityId", entity._id))
    .order("desc")
    .collect();

  const q = input.query;
  if (q.direction) rows = rows.filter((p) => p.direction === q.direction);
  if (q.party) {
    const party = await resolveParty(ctx, entity._id, q.party, "party");
    rows = rows.filter((p) => p.partyId === party._id);
  }
  if (q.from) rows = rows.filter((p) => p.date >= assertDate(q.from, "from"));
  if (q.to) rows = rows.filter((p) => p.date <= assertDate(q.to, "to"));
  if (q.unapplied === "true") rows = rows.filter((p) => p.unappliedAmount > 0 && p.status === "posted");
  if (q.search) rows = rows.filter((p) => matches(q.search, p.partyName, p.reference, p.memo));

  const page = pageOf(rows, readLimit(q), q.cursor, (r) => r.publicId);
  return { data: page.data.map(paymentOut), page: page.page };
}

export async function getPayment(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const payment = await loadPayment(ctx, entity._id, input.params.paymentId);
  return paymentOut(payment);
}

export async function voidPayment(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const payment = await loadPayment(ctx, entity._id, input.params.paymentId);
  const body = asObject(input.body ?? {});
  rejectUnknown(body, ["reason", "date"], "POST .../payments/{id}/void");

  if (payment.status === "void") {
    fail("already_void", `Payment ${payment.publicId} is already void.`);
  }

  // Unwind the settlements first, so the documents go back to open.
  const kind = payment.direction === "received" ? ("invoice" as const) : ("bill" as const);
  const restored: unknown[] = [];
  for (const a of payment.allocations) {
    const doc = await loadDoc(ctx, entity._id, kind, a.documentId);
    await ctx.db.patch(doc._id, { amountPaid: doc.amountPaid - a.amount });
    const updated = await refreshDocumentBalance(ctx, kind, doc._id);
    restored.push({ id: updated.publicId, number: updated.number, amount_due: updated.amountDue, status: updated.status });
  }

  let reversal = null;
  if (payment.journalEntryId) {
    const je = await ctx.db.get(payment.journalEntryId);
    if (je && je.status !== "void") {
      const r = await reverseEntry(ctx, entity, je.publicId, {
        date: body.date ? assertDate(body.date, "date") : undefined,
        memo: `Void payment ${payment.publicId}${body.reason ? ` — ${body.reason}` : ""}`,
      });
      reversal = journalEntryOut(r.entry, r.lines);
    }
  }

  await ctx.db.patch(payment._id, { status: "void", allocations: [], unappliedAmount: 0 });
  await audit(ctx, {
    entityId: entity._id,
    action: "payment.void",
    resourceType: "payment",
    resourceId: payment.publicId,
    summary: `Voided payment of ${formatMinor(payment.amount, payment.currency)}${body.reason ? `: ${body.reason}` : ""}.`,
  });

  return {
    ...paymentOut((await ctx.db.get(payment._id))!),
    reopened: restored,
    reversal_journal_entry: reversal,
  };
}

async function loadPayment(ctx: ReadCtx, entityId: Id<"entities">, ref: string): Promise<Doc<"payments">> {
  const byId = await ctx.db
    .query("payments")
    .withIndex("by_public_id", (q) => q.eq("publicId", ref))
    .unique();
  if (byId && byId.entityId === entityId) return byId;
  const byExternal = await ctx.db
    .query("payments")
    .withIndex("by_entity_external", (q) => q.eq("entityId", entityId).eq("externalId", ref))
    .unique();
  if (byExternal) return byExternal;
  fail("not_found", `No payment matching "${ref}" on this entity.`);
}

export { loadPayment };
export { str as _str };
