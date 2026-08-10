// Invoices and bills.
//
// These are the same document seen from two sides — one creates a receivable
// and output tax, the other a payable and input tax — so they share an
// implementation and differ only in a table name and a sign. Keeping them
// together is what guarantees that a Swiss purchase invoice and a Swiss sales
// invoice can never disagree about how VAT is computed.
//
// A document in `draft` has no journal entry. It becomes real — and hits the
// ledger — when it is posted, either by creating it with `status: "open"` (the
// default, since an agent that says "record this invoice" means record it) or
// by POSTing to /post afterwards.

import type { Doc, Id } from "../_generated/dataModel";
import { fail } from "../lib/errors";
import { addDays, assertDate } from "../lib/dates";
import { newId } from "../lib/ids";
import { FX_SCALE, assertInteger, docToBase, formatMinor, normalizeCurrency, sumM } from "../lib/money";
import { arr, asObject, bool, enumOf, num, optStr, rejectUnknown, str } from "../lib/request";
import { audit } from "../model/audit";
import { loadEntity, requireScope, type ReadCtx, type WriteCtx } from "../model/context";
import { requireRate } from "../model/fx";
import { matches, pageOf, readLimit } from "../model/paginate";
import { postEntry, reverseEntry } from "../model/posting";
import { requireRole, resolveAccount, resolveParty } from "../model/resolve";
import { docDue, raw } from "../model/units";
import { billOut, invoiceOut, journalEntryOut } from "../model/serialize";
import { nextNumber } from "./entities";
import { buildPostings, documentTotals, parseLines, readDocumentBasics, toStoredLines } from "./lines";
import { upsertPartyDoc } from "./accounts";
import { attachDocuments, documentsFor } from "./documents";
import type { OpInput } from "./types";

type Kind = "invoice" | "bill";

const CONFIG = {
  invoice: {
    table: "invoices" as const,
    side: "sales" as const,
    partyField: "customer",
    partyKind: "customer" as const,
    counterRole: "accounts_receivable",
    numberPrefix: "INV",
    counterKey: "invoice",
    idKind: "invoice" as const,
    sourceType: "invoice",
    out: invoiceOut,
    defaultTermsDays: 30,
  },
  bill: {
    table: "bills" as const,
    side: "purchases" as const,
    partyField: "vendor",
    partyKind: "vendor" as const,
    counterRole: "accounts_payable",
    numberPrefix: "BILL",
    counterKey: "bill",
    idKind: "invoice" as const,
    sourceType: "bill",
    out: billOut,
    defaultTermsDays: 30,
  },
};

function fields(kind: Kind): readonly string[] {
  return [
    CONFIG[kind].partyField, "party", "issue_date", "due_date", "payment_terms_days",
    "currency", "fx_rate", "lines", "memo", "terms", "reference", "number",
    "external_id", "status", "tax_inclusive", "default_tax_code", "create_party_if_missing",
    "documents",
  ];
}

export async function createTradeDocument(ctx: WriteCtx, input: OpInput, kind: Kind) {
  requireScope(ctx, "write");
  const cfg = CONFIG[kind];
  const entity = await loadEntity(ctx, input.params.entityId);
  const body = asObject(input.body);
  rejectUnknown(body, fields(kind), `POST /v1/entities/{entity}/${kind}s`);

  const externalId = optStr(body, "external_id");
  if (externalId) {
    const existing = await ctx.db
      .query(cfg.table)
      .withIndex("by_entity_external", (q) => q.eq("entityId", entity._id).eq("externalId", externalId))
      .unique();
    if (existing) {
      fail("conflict", `A ${kind} with external_id "${externalId}" already exists.`, {
        field: "external_id",
        hint: `It is ${existing.publicId}. Use GET to read it, or PATCH to change it.`,
        details: { [`${kind}_id`]: existing.publicId },
      });
    }
  }

  const partyRef = optStr(body, cfg.partyField) ?? optStr(body, "party");
  if (!partyRef) {
    fail("missing_field", `\`${cfg.partyField}\` is required.`, {
      field: cfg.partyField,
      hint: `Give a party id, an exact name, or an external id. Pass \`create_party_if_missing: true\` to create it on the fly.`,
    });
  }

  let party: Doc<"parties">;
  if (bool(body, "create_party_if_missing", false)) {
    party = await findOrCreateParty(ctx, entity._id, partyRef, cfg.partyKind);
  } else {
    party = await resolveParty(ctx, entity._id, partyRef, cfg.partyField);
  }

  const issueDate = assertDate(body.issue_date ?? ctx.today, "issue_date");
  const termsDays = (body.payment_terms_days as number | undefined) ?? party.paymentTermsDays ?? cfg.defaultTermsDays;
  const dueDate = body.due_date ? assertDate(body.due_date, "due_date") : addDays(issueDate, termsDays);
  if (dueDate < issueDate) {
    fail("invalid_field", "`due_date` is before `issue_date`.", { field: "due_date" });
  }

  const basics = readDocumentBasics(body, entity);
  const currency = normalizeCurrency(basics.currency, "currency");
  const fxRate = await requireRate(
    ctx,
    entity._id,
    entity.publicId,
    currency,
    entity.functionalCurrency,
    issueDate,
    body.fx_rate as number | undefined,
  );

  const rawLines = arr(body, "lines", { min: 1, max: 500 });
  const lines = await parseLines(ctx, entity, rawLines, {
    side: cfg.side,
    taxInclusive: basics.taxInclusive,
    defaultTaxCode: optStr(body, "default_tax_code") ?? party.defaultTaxCode,
  });
  const totals = documentTotals(lines);

  if (totals.total < 0) {
    fail("invalid_field", `A ${kind} cannot have a negative total.`, {
      field: "lines",
      hint: `Record a credit note instead: POST /v1/entities/${entity.publicId}/credit-notes.`,
      details: { total: totals.total },
    });
  }

  const status = enumOf(body, "status", ["draft", "open"] as const, "open");
  const number = optStr(body, "number") ?? (await nextNumber(ctx, entity._id, cfg.counterKey, cfg.numberPrefix));

  const publicId = newId(kind === "invoice" ? "invoice" : "bill");
  const docId = await ctx.db.insert(cfg.table, {
    publicId,
    entityId: entity._id,
    number,
    partyId: party._id,
    partyPublicId: party.publicId,
    partyName: party.name,
    issueDate,
    dueDate,
    currency,
    fxRate: currency === entity.functionalCurrency ? undefined : fxRate,
    lines: toStoredLines(lines),
    subtotal: totals.subtotal,
    taxTotal: totals.taxTotal,
    total: totals.total,
    amountPaid: 0,
    amountCredited: 0,
    amountDue: status === "draft" ? 0 : totals.total,
    status,
    memo: optStr(body, "memo", { max: 4000 }),
    terms: optStr(body, "terms", { max: 1000 }),
    reference: optStr(body, "reference", { max: 200 }),
    externalId,
    createdAt: ctx.now,
    updatedAt: ctx.now,
  } as never);

  let posted = null;
  if (status === "open") {
    posted = await postTradeDocument(ctx, entity, kind, docId as Id<"invoices">);
  }

  await audit(ctx, {
    entityId: entity._id,
    action: `${kind}.create`,
    resourceType: kind,
    resourceId: publicId,
    summary: `${status === "open" ? "Posted" : "Drafted"} ${kind} ${number} for ${party.name}, ${formatMinor(totals.total, currency)}.`,
  });

  // Attaching the evidence in the same call as the entry is the point: a
  // second call to link them is a call that gets skipped under load, and a
  // bill with no document behind it is the thing an auditor asks about.
  const attached = await attachDocuments(ctx, entity._id, body.documents, kind, publicId);

  const doc = (await ctx.db.get(docId))!;
  return {
    ...(cfg.out as (d: never) => Record<string, unknown>)(doc as never),
    journal_entry: posted,
    documents: attached,
  };
}

async function findOrCreateParty(
  ctx: WriteCtx,
  entityId: Id<"entities">,
  ref: string,
  kind: "customer" | "vendor",
): Promise<Doc<"parties">> {
  const byName = await ctx.db
    .query("parties")
    .withIndex("by_entity_name", (q) => q.eq("entityId", entityId).eq("name", ref))
    .first();
  if (byName) return byName;
  if (ref.startsWith("pty_")) {
    const byId = await ctx.db
      .query("parties")
      .withIndex("by_public_id", (q) => q.eq("publicId", ref))
      .unique();
    if (byId && byId.entityId === entityId) return byId;
  }
  return upsertPartyDoc(ctx, entityId, { name: ref, kind });
}

/** Post (or re-post) the ledger entry behind a trade document. */
async function postTradeDocument(
  ctx: WriteCtx,
  entity: Doc<"entities">,
  kind: Kind,
  docId: Id<"invoices"> | Id<"bills">,
) {
  const cfg = CONFIG[kind];
  const doc = (await ctx.db.get(docId as Id<"invoices">))! as Doc<"invoices">;
  const counter = await requireRole(ctx, entity._id, cfg.counterRole, `post ${kind} ${doc.number}`);

  // Re-hydrate the tax code docs the stored lines only reference by id.
  const lines = await Promise.all(
    doc.lines.map(async (l) => ({
      ...l,
      accountRole: undefined as string | undefined,
      taxCodeDoc: l.taxCodeId ? ((await ctx.db.get(l.taxCodeId)) ?? undefined) : undefined,
    })),
  );

  const postings = await buildPostings(ctx, entity, lines, {
    side: cfg.side,
    currency: doc.currency,
    fxRate: doc.fxRate ?? 100_000_000,
    partyId: doc.partyId,
    counterAccount: counter,
    sign: 1,
    descriptionPrefix: `${kind === "invoice" ? "Invoice" : "Bill"} ${doc.number} — ${doc.partyName}`,
  });

  const { entry, lines: entryLines } = await postEntry(ctx, {
    entity,
    date: doc.issueDate,
    memo: `${kind === "invoice" ? "Invoice" : "Bill"} ${doc.number} — ${doc.partyName}`,
    sourceType: cfg.sourceType,
    sourceId: doc.publicId,
    lines: postings,
  });

  await ctx.db.patch(docId as Id<"invoices">, { journalEntryId: entry._id });
  return journalEntryOut(entry, entryLines);
}

export async function postTradeDocumentOp(ctx: WriteCtx, input: OpInput, kind: Kind) {
  requireScope(ctx, "write");
  const cfg = CONFIG[kind];
  const entity = await loadEntity(ctx, input.params.entityId);
  const doc = await loadDoc(ctx, entity._id, kind, input.params.docId);

  if (doc.status !== "draft") {
    fail("already_posted", `${cfg.numberPrefix} ${doc.number} is already ${doc.status}.`, {
      hint: "Only a draft can be posted.",
    });
  }

  await ctx.db.patch(doc._id, { status: "open", amountDue: doc.total, updatedAt: ctx.now });
  const entry = await postTradeDocument(ctx, entity, kind, doc._id);
  await audit(ctx, {
    entityId: entity._id,
    action: `${kind}.post`,
    resourceType: kind,
    resourceId: doc.publicId,
    summary: `Posted ${kind} ${doc.number}.`,
  });

  return { ...(cfg.out as (d: never) => Record<string, unknown>)((await ctx.db.get(doc._id))! as never), journal_entry: entry };
}

export async function voidTradeDocument(ctx: WriteCtx, input: OpInput, kind: Kind) {
  requireScope(ctx, "write");
  const cfg = CONFIG[kind];
  const entity = await loadEntity(ctx, input.params.entityId);
  const doc = await loadDoc(ctx, entity._id, kind, input.params.docId);
  const body = asObject(input.body ?? {});
  rejectUnknown(body, ["reason", "date"], `POST .../${kind}s/{id}/void`);

  if (doc.status === "void") {
    fail("already_void", `${cfg.numberPrefix} ${doc.number} is already void.`);
  }
  if (doc.amountPaid !== 0) {
    fail("conflict", `${cfg.numberPrefix} ${doc.number} has payments applied and cannot be voided.`, {
      hint:
        `Void or unapply the payments first, or issue a credit note against it: ` +
        `POST /v1/entities/${entity.publicId}/credit-notes.`,
      details: { amount_paid: doc.amountPaid },
    });
  }

  let reversal = null;
  if (doc.journalEntryId) {
    const je = await ctx.db.get(doc.journalEntryId);
    if (je && je.status !== "void") {
      const r = await reverseEntry(ctx, entity, je.publicId, {
        date: body.date ? assertDate(body.date, "date") : undefined,
        memo: `Void ${kind} ${doc.number}${body.reason ? ` — ${body.reason}` : ""}`,
      });
      reversal = journalEntryOut(r.entry, r.lines);
    }
  }

  await ctx.db.patch(doc._id, { status: "void", amountDue: 0, updatedAt: ctx.now });
  await audit(ctx, {
    entityId: entity._id,
    action: `${kind}.void`,
    resourceType: kind,
    resourceId: doc.publicId,
    summary: `Voided ${kind} ${doc.number}${body.reason ? `: ${body.reason}` : ""}.`,
  });

  return {
    ...(cfg.out as (d: never) => Record<string, unknown>)((await ctx.db.get(doc._id))! as never),
    reversal_journal_entry: reversal,
  };
}

/**
 * Give up on a balance that is never going to be collected or paid.
 *
 * A bad debt is not a credit note and not a void. The sale happened, the
 * revenue was earned and the tax on it was declared; the customer simply went
 * bankrupt. Crediting it would reverse revenue that belongs in the period and
 * reopen a tax return that has already been filed, and voiding it would delete
 * the history of an invoice that was genuinely raised and genuinely chased.
 *
 * The alternative was a manual journal debiting bad debt and crediting the
 * control account, which posts the right numbers to the trial balance and
 * leaves the invoice open — so the ageing report and the control account
 * disagree by the written-off amount, permanently and with no warning. The
 * subledger is what the write-off has to move, so it moves here.
 */
export async function writeOffTradeDocument(ctx: WriteCtx, input: OpInput, kind: Kind) {
  requireScope(ctx, "write");
  const cfg = CONFIG[kind];
  const entity = await loadEntity(ctx, input.params.entityId);
  const doc = await loadDoc(ctx, entity._id, kind, input.params.docId);
  const body = asObject(input.body ?? {});
  rejectUnknown(body, ["amount", "account", "date", "reason"], `POST .../${kind}s/{id}/write-off`);

  if (doc.status === "void" || doc.status === "draft") {
    fail("document_not_open", `${cfg.numberPrefix} ${doc.number} is ${doc.status}.`, {
      hint: "Only a posted document carries a balance there is anything to write off.",
    });
  }
  if (doc.amountDue === 0) {
    fail("conflict", `${cfg.numberPrefix} ${doc.number} is settled — there is nothing outstanding.`, {
      details: { amount_due: 0, amount_paid: doc.amountPaid, currency: doc.currency },
    });
  }

  const amount = body.amount === undefined ? doc.amountDue : assertInteger(num(body, "amount"), "amount");
  if (amount <= 0) {
    fail("invalid_field", "`amount` must be positive.", { field: "amount" });
  }
  if (amount > doc.amountDue) {
    fail("overallocated", `${cfg.numberPrefix} ${doc.number} only has ${formatMinor(doc.amountDue, doc.currency)} outstanding.`, {
      field: "amount",
      hint: `\`amount\` is read in the ${kind}'s own currency (${doc.currency}). Omit it to write off the whole balance.`,
      details: { amount_due: doc.amountDue, currency: doc.currency, requested: amount },
    });
  }

  const date = body.date ? assertDate(body.date, "date") : ctx.today;
  const expense = body.account
    ? await resolveAccount(ctx, entity._id, str(body, "account"), "account")
    : await requireRole(ctx, entity._id, "bad_debt", `write off ${kind} ${doc.number}`);
  const counter = await requireRole(ctx, entity._id, cfg.counterRole, `write off ${kind} ${doc.number}`);

  // A receivable written off is an expense; a payable written off is income the
  // business no longer has to pay. Same shape, opposite sign.
  const receivable = kind === "invoice";
  const rate = doc.fxRate ?? FX_SCALE;
  const { entry, lines } = await postEntry(ctx, {
    entity,
    date,
    memo:
      `Write off ${kind} ${doc.number} — ${formatMinor(amount, doc.currency)}` +
      `${body.reason ? ` — ${body.reason}` : ""}`,
    sourceType: `${kind}_write_off`,
    sourceId: doc.publicId,
    lines: [
      {
        accountId: expense._id,
        accountCode: expense.code,
        accountRole: expense.role,
        description: `${doc.partyName} — ${doc.number}`,
        amount: receivable ? amount : -amount,
        currency: doc.currency,
        fxRate: rate,
        partyId: doc.partyId,
      },
      {
        accountId: counter._id,
        accountCode: counter.code,
        accountRole: counter.role,
        description: `${doc.partyName} — ${doc.number}`,
        amount: receivable ? -amount : amount,
        currency: doc.currency,
        fxRate: rate,
        partyId: doc.partyId,
      },
    ],
  });

  await ctx.db.patch(doc._id, { amountWrittenOff: (doc.amountWrittenOff ?? 0) + amount, updatedAt: ctx.now });
  const updated = await refreshDocumentBalance(ctx, kind, doc._id);
  await audit(ctx, {
    entityId: entity._id,
    action: `${kind}.write_off`,
    resourceType: kind,
    resourceId: doc.publicId,
    summary:
      `Wrote off ${formatMinor(amount, doc.currency)} on ${kind} ${doc.number} to ${expense.code}` +
      `${body.reason ? `: ${body.reason}` : "."}`,
  });

  return {
    ...(cfg.out as (d: never) => Record<string, unknown>)(updated as never),
    written_off: {
      amount,
      currency: doc.currency,
      amount_formatted: formatMinor(amount, doc.currency),
      account: expense.code,
      date,
    },
    journal_entry: journalEntryOut(entry, lines),
  };
}

export async function getTradeDocument(ctx: ReadCtx, input: OpInput, kind: Kind) {
  requireScope(ctx, "read");
  const cfg = CONFIG[kind];
  const entity = await loadEntity(ctx, input.params.entityId);
  const doc = await loadDoc(ctx, entity._id, kind, input.params.docId);

  let journalEntry = null;
  if (doc.journalEntryId && input.query.expand !== "false") {
    const je = await ctx.db.get(doc.journalEntryId);
    if (je) {
      const lines = await ctx.db
        .query("journalLines")
        .withIndex("by_entry", (q) => q.eq("journalEntryId", je._id))
        .collect();
      journalEntry = journalEntryOut(je, lines);
    }
  }
  return {
    ...(cfg.out as (d: never) => Record<string, unknown>)(doc as never),
    journal_entry: journalEntry,
    documents: await documentsFor(ctx, entity._id, kind, doc.publicId),
  };
}

export async function listTradeDocuments(ctx: ReadCtx, input: OpInput, kind: Kind) {
  requireScope(ctx, "read");
  const cfg = CONFIG[kind];
  const entity = await loadEntity(ctx, input.params.entityId);

  let rows = (await ctx.db
    .query(cfg.table)
    .withIndex("by_entity_date", (q) => q.eq("entityId", entity._id))
    .order("desc")
    .collect()) as Doc<"invoices">[];

  const q = input.query;
  if (q.status) {
    const wanted = q.status.split(",").map((s) => s.trim());
    rows = rows.filter((r) => wanted.includes(r.status));
  }
  if (q.party) {
    const party = await resolveParty(ctx, entity._id, q.party, "party");
    rows = rows.filter((r) => r.partyId === party._id);
  }
  if (q.search) {
    // The party's name is on the row rather than behind a join, so "acme" finds
    // Acme's bills for the same reason "BILL-0007" finds one bill: both are
    // things somebody has in front of them when they go looking.
    rows = rows.filter((r) => matches(q.search, r.number, r.partyName, r.reference, r.memo));
  }
  if (q.from) rows = rows.filter((r) => r.issueDate >= assertDate(q.from, "from"));
  if (q.to) rows = rows.filter((r) => r.issueDate <= assertDate(q.to, "to"));
  if (q.overdue === "true") {
    rows = rows.filter((r) => r.amountDue > 0 && r.dueDate < ctx.today && r.status !== "void");
  }
  if (q.unpaid === "true") {
    rows = rows.filter((r) => r.amountDue > 0 && r.status !== "void");
  }

  const page = pageOf(rows, readLimit(q), q.cursor, (r) => r.publicId);
  return {
    data: page.data.map((r) => (cfg.out as (d: never) => Record<string, unknown>)(r as never)),
    page: page.page,
    summary: {
      count: rows.length,
      // Translated, because the label says functional currency. Summing
      // document balances raw and calling the result CHF was the same defect
      // the ageing reports had; it survived here because nothing typed the
      // difference between a document amount and a functional one.
      total_outstanding: raw(
        sumM(
          rows
            .filter((r) => r.status !== "void")
            .map((r) => docToBase(docDue(r), r.currency, entity.functionalCurrency, r.fxRate ?? FX_SCALE)),
        ),
      ),
      currency: entity.functionalCurrency,
    },
  };
}

export async function loadDoc(
  ctx: ReadCtx,
  entityId: Id<"entities">,
  kind: Kind,
  ref: string,
): Promise<Doc<"invoices">> {
  const cfg = CONFIG[kind];
  const byId = (await ctx.db
    .query(cfg.table)
    .withIndex("by_public_id", (q) => q.eq("publicId", ref))
    .unique()) as Doc<"invoices"> | null;
  if (byId && byId.entityId === entityId) return byId;

  const byNumber = (await ctx.db
    .query(cfg.table)
    .withIndex("by_entity_number", (q) => q.eq("entityId", entityId).eq("number", ref))
    .first()) as Doc<"invoices"> | null;
  if (byNumber) return byNumber;

  const byExternal = (await ctx.db
    .query(cfg.table)
    .withIndex("by_entity_external", (q) => q.eq("entityId", entityId).eq("externalId", ref))
    .unique()) as Doc<"invoices"> | null;
  if (byExternal) return byExternal;

  fail("not_found", `No ${kind} matching "${ref}" on this entity.`, {
    hint: `Accepts the ${kind} id, its document number (e.g. ${cfg.numberPrefix}-0001), or its external id.`,
  });
}

/** Recompute paid/credited/due and the resulting status. Called by anything
 *  that applies money or credit to a document, so the state machine lives in
 *  exactly one place. */
export async function refreshDocumentBalance(
  ctx: WriteCtx,
  kind: Kind,
  docId: Id<"invoices"> | Id<"bills">,
): Promise<Doc<"invoices">> {
  const doc = (await ctx.db.get(docId as Id<"invoices">))! as Doc<"invoices">;
  if (doc.status === "void" || doc.status === "draft") return doc;

  const writtenOff = doc.amountWrittenOff ?? 0;
  const due = doc.total - doc.amountPaid - doc.amountCredited - writtenOff;
  // A balance given up on is closed but was not paid, and saying "paid" would
  // put money in the sentence that never arrived.
  const status: Doc<"invoices">["status"] =
    due <= 0
      ? writtenOff > 0
        ? "written_off"
        : "paid"
      : doc.amountPaid > 0 || doc.amountCredited > 0 || writtenOff > 0
        ? "partially_paid"
        : "open";

  await ctx.db.patch(docId as Id<"invoices">, { amountDue: due, status, updatedAt: ctx.now });
  return (await ctx.db.get(docId as Id<"invoices">))! as Doc<"invoices">;
}

export { CONFIG as TRADE_CONFIG };
