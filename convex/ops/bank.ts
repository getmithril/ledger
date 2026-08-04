// Bank feeds: import, match, categorize, reconcile.
//
// A bank line is not a transaction — it is evidence that one happened. So an
// imported line starts `unmatched` and stays out of the ledger until it is
// either matched to a document already booked (an invoice payment) or
// categorized into an account (a card purchase nobody entered). That ordering
// is what stops the classic double-count: booking a bill, then booking the bank
// line that paid it, and showing the expense twice.
//
// `suggest` exists because matching is the single most repetitive judgement in
// bookkeeping, and an agent asking "what does this line probably settle?" is
// cheaper than the same agent listing every open invoice and reasoning over it.

import type { Doc, Id } from "../_generated/dataModel";
import { fail } from "../lib/errors";
import { assertDate, daysBetween } from "../lib/dates";
import { newId } from "../lib/ids";
import {
  FX_SCALE, absM, assertInteger, convertMinor, docToBase, formatMinor, normalizeCurrency, taxInGross, taxOnNet, txnToBase,
} from "../lib/money";
import { arr, asObject, bool, num, optNum, optRecord, optStr, rejectUnknown, str } from "../lib/request";
import { audit } from "../model/audit";
import { loadEntity, requireScope, type ReadCtx, type WriteCtx } from "../model/context";
import { findRate, requireRate, settleAcrossCurrencies, settlementIsImplausible } from "../model/fx";
import { pageOf, readLimit } from "../model/paginate";
import { postEntry, reverseEntry, type PostingLine } from "../model/posting";
import { validateDimensions } from "../model/dimensions";
import { requireRole, resolveAccount, resolveParty, resolveTaxCode } from "../model/resolve";
import { bankAccountOut, bankTransactionOut, journalEntryOut } from "../model/serialize";
import { asDoc, asTxn, docDue, raw } from "../model/units";
import { buildPostings, type ParsedLine } from "./lines";
import { loadDoc, refreshDocumentBalance } from "./trade";
import type { OpInput } from "./types";

// ------------------------------------------------------------- bank accounts

const BANK_ACCOUNT_FIELDS = [
  "name", "account", "currency", "institution", "identifier", "opening_balance",
  "is_active", "external_id",
] as const;

export async function createBankAccount(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const body = asObject(input.body);
  rejectUnknown(body, BANK_ACCOUNT_FIELDS, "POST /v1/entities/{entity}/bank-accounts");

  const glAccount = await resolveAccount(ctx, entity._id, optStr(body, "account") ?? "role:bank", "account");
  if (glAccount.type !== "asset" && glAccount.type !== "liability") {
    fail("invalid_field", `Account ${glAccount.code} is a ${glAccount.type} account; a bank account must map to an asset (bank/cash) or a liability (credit card).`, {
      field: "account",
    });
  }

  const publicId = newId("bankAccount");
  const id = await ctx.db.insert("bankAccounts", {
    publicId,
    entityId: entity._id,
    name: str(body, "name", { max: 200 }),
    accountId: glAccount._id,
    accountCode: glAccount.code,
    currency: normalizeCurrency(optStr(body, "currency") ?? glAccount.currency ?? entity.functionalCurrency, "currency"),
    institution: optStr(body, "institution"),
    identifier: optStr(body, "identifier"),
    openingBalance: optNum(body, "opening_balance"),
    isActive: bool(body, "is_active", true),
    externalId: optStr(body, "external_id"),
    createdAt: ctx.now,
  });

  await audit(ctx, {
    entityId: entity._id,
    action: "bank_account.create",
    resourceType: "bank_account",
    resourceId: publicId,
    summary: `Connected bank account "${body.name}" to GL ${glAccount.code}.`,
  });
  return bankAccountOut((await ctx.db.get(id))!);
}

export async function listBankAccounts(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const rows = await ctx.db
    .query("bankAccounts")
    .withIndex("by_entity", (q) => q.eq("entityId", entity._id))
    .collect();
  return { data: rows.map(bankAccountOut) };
}

// --------------------------------------------------------------- transactions

export async function importBankTransactions(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const body = asObject(input.body);
  rejectUnknown(body, ["bank_account", "transactions"], "POST /v1/entities/{entity}/bank-transactions");

  const bankAccount = await loadBankAccount(ctx, entity._id, str(body, "bank_account"));
  const rows = arr(body, "transactions", { min: 1, max: 1000 });

  const imported: unknown[] = [];
  const skipped: unknown[] = [];

  for (let i = 0; i < rows.length; i++) {
    const t = asObject(rows[i], `\`transactions[${i}]\``);
    rejectUnknown(
      t,
      ["date", "amount", "description", "counterparty", "balance_after", "external_id", "currency"],
      `transactions[${i}]`,
    );

    const externalId = optStr(t, "external_id");
    if (externalId) {
      // Re-importing a statement is normal — an agent pulling a bank feed daily
      // will see the same lines repeatedly. Dedupe rather than double-count.
      const existing = await ctx.db
        .query("bankTransactions")
        .withIndex("by_entity_external", (q) => q.eq("entityId", entity._id).eq("externalId", externalId))
        .unique();
      if (existing) {
        skipped.push({ external_id: externalId, reason: "already_imported", id: existing.publicId });
        continue;
      }
    }

    const publicId = newId("bankTransaction");
    await ctx.db.insert("bankTransactions", {
      publicId,
      entityId: entity._id,
      bankAccountId: bankAccount._id,
      date: assertDate(t.date, `transactions[${i}].date`),
      amount: assertInteger(num(t, "amount"), `transactions[${i}].amount`),
      currency: normalizeCurrency(optStr(t, "currency") ?? bankAccount.currency, `transactions[${i}].currency`),
      description: str(t, "description", { max: 1000 }),
      counterparty: optStr(t, "counterparty", { max: 400 }),
      balanceAfter: optNum(t, "balance_after"),
      status: "unmatched",
      externalId,
      importedAt: ctx.now,
    });
    imported.push(publicId);
  }

  await audit(ctx, {
    entityId: entity._id,
    action: "bank_transaction.import",
    resourceType: "bank_account",
    resourceId: bankAccount.publicId,
    summary: `Imported ${imported.length} bank line(s) into ${bankAccount.name}, skipped ${skipped.length} duplicate(s).`,
  });

  return {
    imported: imported.length,
    skipped: skipped.length,
    skipped_details: skipped,
    ids: imported,
    next_step: `GET /v1/entities/${entity.publicId}/bank-transactions?status=unmatched to work through what needs classifying.`,
  };
}

export async function listBankTransactions(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const q = input.query;

  let rows = await ctx.db
    .query("bankTransactions")
    .withIndex("by_entity_date", (qq) => qq.eq("entityId", entity._id))
    .order("desc")
    .collect();

  if (q.bank_account) {
    const ba = await loadBankAccount(ctx, entity._id, q.bank_account);
    rows = rows.filter((t) => t.bankAccountId === ba._id);
  }
  if (q.status) rows = rows.filter((t) => t.status === q.status);
  if (q.from) rows = rows.filter((t) => t.date >= assertDate(q.from, "from"));
  if (q.to) rows = rows.filter((t) => t.date <= assertDate(q.to, "to"));
  if (q.direction === "in") rows = rows.filter((t) => t.amount > 0);
  if (q.direction === "out") rows = rows.filter((t) => t.amount < 0);

  const page = pageOf(rows, readLimit(q), q.cursor, (r) => r.publicId);
  return {
    data: page.data.map(bankTransactionOut),
    page: page.page,
    summary: {
      unmatched: rows.filter((t) => t.status === "unmatched").length,
      total: rows.length,
    },
  };
}

/** What might this line be? Ranked, with reasons, so the caller can decide. */
export async function suggestBankMatches(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const tx = await loadBankTransaction(ctx, entity._id, input.params.bankTransactionId);

  const kind = tx.amount > 0 ? ("invoice" as const) : ("bill" as const);
  const table = kind === "invoice" ? ("invoices" as const) : ("bills" as const);
  const target = Math.abs(tx.amount);

  const open = (await ctx.db
    .query(table)
    .withIndex("by_entity_status", (q) => q.eq("entityId", entity._id).eq("status", "open"))
    .collect()) as Doc<"invoices">[];
  const partial = (await ctx.db
    .query(table)
    .withIndex("by_entity_status", (q) => q.eq("entityId", entity._id).eq("status", "partially_paid"))
    .collect()) as Doc<"invoices">[];

  // The statement line and the document are frequently in different currencies
  // — a card settles a EUR bill in USD — and comparing 7140 EUR against 8367
  // USD finds nothing. Both sides are translated into the entity's functional
  // currency first, at the document's own rate, which is the rate `match` will
  // settle it at. If the line's own rate is unknown, no comparison is made
  // rather than one against a guessed rate.
  const txRate =
    tx.currency === entity.functionalCurrency
      ? FX_SCALE
      : await findRate(ctx, entity._id, tx.currency, entity.functionalCurrency, tx.date);
  const targetBase =
    txRate === null ? null : convertMinor(target, tx.currency, entity.functionalCurrency, txRate);

  const candidates = [...open, ...partial].map((doc) => {
    const reasons: string[] = [];
    let score = 0;
    const sameCurrency = doc.currency === tx.currency;
    const dueBase = convertMinor(
      doc.amountDue,
      doc.currency,
      entity.functionalCurrency,
      doc.fxRate ?? FX_SCALE,
    );
    const [due, want] = sameCurrency ? [doc.amountDue, target] : [dueBase, targetBase];
    const converted = sameCurrency
      ? ""
      : ` (${formatMinor(doc.amountDue, doc.currency)} = ${formatMinor(dueBase, entity.functionalCurrency)})`;

    if (want === null) {
      // No rate on file for the statement line — fall through to the other
      // signals rather than scoring an amount nobody can translate.
    } else if (due === want) {
      score += 60;
      reasons.push(`amount matches exactly${converted}`);
    } else if (Math.abs(due - want) <= Math.max(100, Math.round(want * 0.01))) {
      score += 30;
      // A card settles at the issuer's rate on the settlement date, which is
      // rarely the rate the document was booked at, so a near miss across
      // currencies is the normal case rather than a weak signal.
      reasons.push(`amount matches within 1%${converted}`);
    }
    const gap = Math.abs(daysBetween(doc.issueDate, tx.date));
    if (gap <= 45) {
      score += Math.max(0, 25 - Math.floor(gap / 2));
      reasons.push(`dated ${gap} day(s) from the ${kind}`);
    }
    const haystack = `${tx.description} ${tx.counterparty ?? ""}`.toLowerCase();
    if (doc.partyName && haystack.includes(doc.partyName.toLowerCase())) {
      score += 25;
      reasons.push(`counterparty mentions "${doc.partyName}"`);
    }
    if (haystack.includes(doc.number.toLowerCase())) {
      score += 40;
      reasons.push(`statement text contains the ${kind} number`);
    }
    return { doc, score, reasons, dueBase };
  });

  const ranked = candidates
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);

  return {
    bank_transaction: bankTransactionOut(tx),
    suggestions: ranked.map((c) => ({
      type: kind,
      id: c.doc.publicId,
      number: c.doc.number,
      party: c.doc.partyName,
      amount_due: c.doc.amountDue,
      currency: c.doc.currency,
      // A caller comparing a USD statement line against a EUR bill needs the
      // translation the ranking used, not just the document's own figure.
      ...(c.doc.currency === entity.functionalCurrency
        ? {}
        : { amount_due_base: c.dueBase, base_currency: entity.functionalCurrency }),
      confidence: Math.min(100, c.score),
      reasons: c.reasons,
      apply: {
        method: "POST",
        path: `/v1/entities/${entity.publicId}/bank-transactions/${tx.publicId}/match`,
        body: { [kind]: c.doc.publicId },
      },
    })),
    fallback: {
      note: "If none of these fit, categorize the line into an account instead.",
      method: "POST",
      path: `/v1/entities/${entity.publicId}/bank-transactions/${tx.publicId}/categorize`,
      body: { account: "role:uncategorized_expense", description: tx.description },
    },
  };
}

/** The cash leg of an entry sourced from a bank line must be the money the bank
 *  actually moved — no more, no less.
 *
 *  This is the invariant that the FX defects all violated without anyone
 *  noticing, because violating it still produces a balanced entry: the cash and
 *  the counter-leg were derived from each other, so the trial balance tied while
 *  the bank account was wrong and the reconciliation was permanently out. A
 *  balanced entry is not evidence of a correct one, and this is the check that
 *  tells the two apart. Anything that fails here is a bug in this engine, not a
 *  bad request. */
function assertCashLegMatchesBank(
  postings: PostingLine[],
  bankAccountId: Id<"accounts">,
  txAmount: number,
  txPublicId: string,
): void {
  const cash = postings
    .filter((l) => l.accountId === bankAccountId)
    .reduce((a, l) => a + (l.baseAmount ?? l.amount), 0);
  const expected = postings
    .filter((l) => l.accountId === bankAccountId)
    .reduce((a, l) => a + l.amount, 0);
  if (expected !== txAmount) {
    fail("internal", `Bank line ${txPublicId} moved ${txAmount} but the cash leg posts ${expected}.`, {
      hint: "This is a bug in Ledger, not in the request — please report it.",
      details: { bank_line: txAmount, cash_leg: expected, cash_leg_base: cash },
    });
  }
}

/**
 * Clear a bank line against an entry that is already in the books.
 *
 * `match` posts a payment and `categorize` posts a categorization, and both
 * assume the movement is not booked yet. Plenty of movements are: payroll run
 * as a manual journal, an expense recorded with `paid_from`, an opening
 * balance, anything a previous accountant left behind. Those already credited
 * the bank account, so posting again would double-count — and there was no
 * third option, so the line stayed `unmatched` for ever and
 * `POST /periods/{key}/close` refused the month on account of it. The only way
 * through was to void the correct entry and re-derive it from the feed.
 *
 * So this one posts nothing. It states that the line and the entry are the
 * same event, and the proof is that the entry moves this bank account by
 * exactly what the statement says — which is checked, not taken on trust.
 */
async function linkBankTransactionToEntry(
  ctx: WriteCtx,
  entity: Doc<"entities">,
  tx: Doc<"bankTransactions">,
  ref: string,
  body: Record<string, unknown>,
) {
  if (body.amount !== undefined) {
    fail("invalid_field", "`amount` does not apply when matching to a journal entry.", {
      field: "amount",
      hint: "The entry is already posted; this only records that it is what the line shows. A part settlement is a second entry, not a smaller link.",
    });
  }

  const entry = await ctx.db
    .query("journalEntries")
    .withIndex("by_public_id", (q) => q.eq("publicId", ref))
    .unique();
  if (!entry || entry.entityId !== entity._id) {
    fail("not_found", `No journal entry matching "${ref}" on this entity.`, {
      field: "journal_entry",
      hint: `Its id, e.g. je_… . Find it with GET /v1/entities/${entity.publicId}/journal-entries?from=${tx.date}&to=${tx.date}.`,
    });
  }
  if (entry.status !== "posted") {
    fail("document_not_open", `Journal entry ${entry.publicId} is ${entry.status}.`, { field: "journal_entry" });
  }

  const existing = await ctx.db
    .query("bankTransactions")
    .withIndex("by_entity_status", (q) => q.eq("entityId", entity._id))
    .filter((q) => q.eq(q.field("journalEntryId"), entry._id))
    .first();
  if (existing) {
    fail("conflict", `Journal entry ${entry.publicId} is already matched to bank line ${existing.publicId}.`, {
      field: "journal_entry",
      hint: "One entry, one statement line. If the entry covers several lines, split it, or categorize this line on its own.",
      details: { bank_transaction: existing.publicId, date: existing.date, amount: existing.amount },
    });
  }

  const bankAccount = (await ctx.db.get(tx.bankAccountId))!;
  const lines = await ctx.db
    .query("journalLines")
    .withIndex("by_entry", (q) => q.eq("journalEntryId", entry._id))
    .collect();
  const onThisAccount = lines.filter((l) => l.accountId === bankAccount.accountId);
  const moved = onThisAccount.reduce((a, l) => a + l.amount, 0);

  if (onThisAccount.length === 0) {
    const glAccount = (await ctx.db.get(bankAccount.accountId))!;
    fail("invalid_field", `Journal entry ${entry.publicId} does not touch ${glAccount.code} ${glAccount.name}.`, {
      field: "journal_entry",
      hint: "An entry can only explain a statement line if it moved the account the statement is for. If this movement is genuinely not booked yet, categorize the line instead.",
      details: { bank_account: bankAccount.name, gl_account: glAccount.code },
    });
  }
  if (moved !== tx.amount) {
    fail("invalid_field", `Journal entry ${entry.publicId} moves ${formatMinor(moved, tx.currency)} on this account; the line is ${formatMinor(tx.amount, tx.currency)}.`, {
      field: "journal_entry",
      hint: "They have to agree exactly, or linking them would leave the bank account reconciled to a number it never held.",
      details: { entry_amount: moved, bank_line: tx.amount, currency: tx.currency },
    });
  }

  await ctx.db.patch(tx._id, {
    status: "matched",
    matchedType: "journal_entry",
    matchedId: entry.publicId,
    journalEntryId: entry._id,
  });
  await audit(ctx, {
    entityId: entity._id,
    action: "bank_transaction.match",
    resourceType: "bank_transaction",
    resourceId: tx.publicId,
    summary: `Matched ${formatMinor(tx.amount, tx.currency)} to journal entry ${entry.publicId}, already posted.`,
  });

  return {
    ...bankTransactionOut((await ctx.db.get(tx._id))!),
    matched: { type: "journal_entry", id: entry.publicId },
    posted: null,
    note: "Nothing was posted — this entry was already in the books.",
    journal_entry: journalEntryOut(entry, lines),
  };
}

/** Match a bank line to a document — records the payment and clears the line. */
export async function matchBankTransaction(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const tx = await loadBankTransaction(ctx, entity._id, input.params.bankTransactionId);
  const body = asObject(input.body);
  rejectUnknown(body, ["invoice", "bill", "document", "journal_entry", "amount"], "POST .../bank-transactions/{id}/match");

  if (tx.status !== "unmatched") {
    fail("conflict", `This bank line is already ${tx.status}.`, {
      hint: `Unmatch it first if you need to redo it: POST /v1/entities/${entity.publicId}/bank-transactions/${tx.publicId}/unmatch`,
      details: { matched: tx.matchedType ? { type: tx.matchedType, id: tx.matchedId } : undefined },
    });
  }

  const entryRef = optStr(body, "journal_entry");
  if (entryRef) return linkBankTransactionToEntry(ctx, entity, tx, entryRef, body);

  const kind = tx.amount > 0 ? ("invoice" as const) : ("bill" as const);
  const ref = optStr(body, kind) ?? optStr(body, "document");
  if (!ref) {
    fail("missing_field", `\`${kind}\` is required.`, {
      field: kind,
      hint:
        tx.amount > 0
          ? "Money came in, so this settles a sales invoice."
          : "Money went out, so this settles a purchase bill.",
    });
  }

  const doc = await loadDoc(ctx, entity._id, kind, ref);
  if (doc.status === "void" || doc.status === "draft") {
    fail("document_not_open", `${kind} ${doc.number} is ${doc.status}.`, { field: kind });
  }

  const bankAccount = (await ctx.db.get(tx.bankAccountId))!;
  const glAccount = (await ctx.db.get(bankAccount.accountId))!;

  // Three currencies can be in play: the statement line's, the document's, and
  // the entity's own. Translate everything into the functional currency first,
  // then work out how much of the document that clears at the document's rate.
  const txRate = await requireRate(
    ctx,
    entity._id,
    entity.publicId,
    tx.currency,
    entity.functionalCurrency,
    tx.date,
  );
  const documentRate = doc.fxRate ?? FX_SCALE;
  const explicit =
    body.amount !== undefined ? asDoc(assertInteger(num(body, "amount"), "amount")) : undefined;
  const movedBase = txnToBase(
    absM(asTxn(tx.amount)), tx.currency, entity.functionalCurrency, txRate);

  const { applied, appliedBase } = settleAcrossCurrencies({
    baseAmount: movedBase,
    amountDue: docDue(doc),
    documentCurrency: doc.currency,
    functionalCurrency: entity.functionalCurrency,
    documentRate,
    explicit,
  });

  if (applied > docDue(doc)) {
    fail("overallocated", `${kind} ${doc.number} only has ${formatMinor(doc.amountDue, doc.currency)} outstanding.`, {
      field: "amount",
      hint:
        doc.currency === entity.functionalCurrency
          ? undefined
          : `\`amount\` is read in the ${kind}'s own currency (${doc.currency}), not the statement's.`,
      details: { amount_due: doc.amountDue, currency: doc.currency, requested: raw(applied) },
    });
  }

  // Settling a foreign document in full accepts whatever the rate has done
  // since it was issued. It should not accept an arbitrary difference: that is
  // a part payment nobody declared, or the wrong document.
  if (explicit === undefined && doc.currency !== entity.functionalCurrency) {
    const carrying = docToBase(docDue(doc), doc.currency, entity.functionalCurrency, documentRate);
    if (settlementIsImplausible(movedBase, carrying)) {
      fail("implausible_settlement",
        `This line moved ${formatMinor(raw(movedBase), entity.functionalCurrency)} against a ` +
        `${formatMinor(doc.amountDue, doc.currency)} balance carried at ` +
        `${formatMinor(raw(carrying), entity.functionalCurrency)}.`, {
        field: "amount",
        hint:
          `With no \`amount\`, matching settles ${kind} ${doc.number} in full and books the rate ` +
          `difference to exchange gain or loss. That difference would be more than a quarter of the ` +
          `balance here, which usually means this is a part payment — send \`amount\` in ${doc.currency} ` +
          `— or that the line belongs to a different ${kind}.`,
        details: {
          moved_base: raw(movedBase), carrying_base: raw(carrying),
          base_currency: entity.functionalCurrency,
          amount_due: doc.amountDue, currency: doc.currency,
        },
      });
    }
  }

  // The cash leg is always what the bank actually moved. It is not derived from
  // the document, and it is not adjusted to make the entry balance: the whole
  // point of the FX residual below is to absorb the difference between the cash
  // and the carrying value. Booking anything else here understates or overstates
  // the bank account, and the reconciliation is then permanently out by the rate
  // movement while the trial balance still ties.
  const settledBase = movedBase;
  const amountTx = absM(asTxn(tx.amount));

  const counter = await requireRole(
    ctx,
    entity._id,
    kind === "invoice" ? "accounts_receivable" : "accounts_payable",
    "settle a matched bank line",
  );

  const postings: PostingLine[] = [
    {
      accountId: glAccount._id,
      accountCode: glAccount.code,
      accountRole: glAccount.role,
      description: tx.description,
      amount: tx.amount > 0 ? raw(amountTx) : -raw(amountTx),
      baseAmount: tx.amount > 0 ? raw(settledBase) : -raw(settledBase),
      currency: tx.currency,
      fxRate: txRate,
      partyId: doc.partyId,
    },
    {
      accountId: counter._id,
      accountCode: counter.code,
      accountRole: counter.role,
      description: `${doc.partyName} — ${doc.number}`,
      amount: tx.amount > 0 ? -raw(applied) : raw(applied),
      baseAmount: tx.amount > 0 ? -raw(appliedBase) : raw(appliedBase),
      currency: doc.currency,
      fxRate: documentRate,
      partyId: doc.partyId,
    },
  ];

  assertCashLegMatchesBank(postings, glAccount._id, tx.amount, tx.publicId);

  // What the bank moved and what the document was carried at can differ once the
  // rate has moved between issue and settlement. That difference is a realized
  // exchange gain or loss, and it is the only thing that lets the payable close.
  const residual = -postings.reduce((a, l) => a + (l.baseAmount ?? 0), 0);
  if (residual !== 0) {
    const fxAccount = await requireRole(
      ctx,
      entity._id,
      residual > 0 ? "fx_loss" : "fx_gain",
      `book the exchange difference on settling ${kind} ${doc.number}`,
    );
    postings.push({
      accountId: fxAccount._id,
      accountCode: fxAccount.code,
      accountRole: fxAccount.role,
      description: `Exchange difference — ${doc.number} (${doc.currency}/${entity.functionalCurrency})`,
      amount: residual,
      currency: entity.functionalCurrency,
      partyId: doc.partyId,
    });
  }

  const { entry, lines } = await postEntry(ctx, {
    entity,
    date: tx.date,
    memo: `Bank: ${tx.description} → ${kind} ${doc.number}`,
    sourceType: "bank_match",
    sourceId: tx.publicId,
    lines: postings,
  });

  await ctx.db.patch(doc._id, { amountPaid: doc.amountPaid + applied });
  const updated = await refreshDocumentBalance(ctx, kind, doc._id);

  await ctx.db.patch(tx._id, {
    status: "matched",
    matchedType: kind,
    matchedId: doc.publicId,
    journalEntryId: entry._id,
  });

  await audit(ctx, {
    entityId: entity._id,
    action: "bank_transaction.match",
    resourceType: "bank_transaction",
    resourceId: tx.publicId,
    summary: `Matched ${formatMinor(tx.amount, tx.currency)} to ${kind} ${doc.number}.`,
  });

  return {
    ...bankTransactionOut((await ctx.db.get(tx._id))!),
    settled: {
      type: kind,
      id: updated.publicId,
      number: updated.number,
      amount_applied: applied,
      currency: updated.currency,
      ...(updated.currency === entity.functionalCurrency
        ? {}
        : { amount_applied_base: appliedBase, base_currency: entity.functionalCurrency }),
      amount_due: updated.amountDue,
      status: updated.status,
    },
    journal_entry: journalEntryOut(entry, lines),
  };
}

/** Put a classified bank line back to `unmatched`.
 *
 *  Every other write in this API has an inverse, and this one needs it more
 *  than most: matching is the judgement an agent is most likely to get wrong,
 *  `suggest` hands over a ready-made body to apply, and a line pointed at the
 *  wrong document part-pays it silently. Without this, one bad call stranded
 *  the line and left the document `partially_paid` with nothing to reverse —
 *  the only way back was to abandon the entity.
 *
 *  Nothing is deleted: the original entry is reversed the way a void is, so
 *  the mistake and its correction both stay on the record. */
export async function unmatchBankTransaction(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const tx = await loadBankTransaction(ctx, entity._id, input.params.bankTransactionId);
  const body = asObject(input.body ?? {});
  rejectUnknown(body, ["reason", "date"], "POST .../bank-transactions/{id}/unmatch");

  if (tx.status === "unmatched") {
    fail("conflict", "This bank line is already unmatched.", {
      hint: "Nothing to undo. Match or categorize it to classify it.",
    });
  }

  // Reverse the posting first, then unwind what it settled, so a refusal to
  // post into a closed period stops the whole thing rather than half of it.
  // A line linked to an entry it did not create is the exception: that entry
  // was posted by someone else and is not this line's to reverse. Undoing the
  // link only says they are no longer believed to be the same event.
  const linkedOnly = tx.matchedType === "journal_entry";
  let reversal = null;
  let applied = 0;
  if (tx.journalEntryId && !linkedOnly) {
    const je = await ctx.db.get(tx.journalEntryId);
    if (je && je.status !== "void") {
      const originalLines = await ctx.db
        .query("journalLines")
        .withIndex("by_entry", (q) => q.eq("journalEntryId", je._id))
        .collect();
      // How much of the document this line cleared is on the AR/AP leg, in the
      // document's own currency — the same number `match` allocated.
      const settleRole = tx.matchedType === "invoice" ? "accounts_receivable" : "accounts_payable";
      applied = Math.abs(originalLines.find((l) => l.accountRole === settleRole)?.amount ?? 0);

      const r = await reverseEntry(ctx, entity, je.publicId, {
        date: body.date ? assertDate(body.date, "date") : undefined,
        memo: `Unmatch bank line ${tx.publicId}${body.reason ? ` — ${body.reason}` : ""}`,
      });
      reversal = journalEntryOut(r.entry, r.lines);
    }
  }

  let reopened = null;
  if (tx.matchedType && tx.matchedId && applied > 0) {
    const kind = tx.matchedType === "invoice" ? ("invoice" as const) : ("bill" as const);
    const doc = await loadDoc(ctx, entity._id, kind, tx.matchedId);
    await ctx.db.patch(doc._id, { amountPaid: Math.max(0, doc.amountPaid - applied) });
    const updated = await refreshDocumentBalance(ctx, kind, doc._id);
    reopened = {
      type: kind,
      id: updated.publicId,
      number: updated.number,
      amount_unapplied: applied,
      amount_due: updated.amountDue,
      currency: updated.currency,
      status: updated.status,
    };
  }

  await ctx.db.patch(tx._id, {
    status: "unmatched",
    matchedType: undefined,
    matchedId: undefined,
    journalEntryId: undefined,
  });

  await audit(ctx, {
    entityId: entity._id,
    action: "bank_transaction.unmatch",
    resourceType: "bank_transaction",
    resourceId: tx.publicId,
    summary:
      `Unmatched ${formatMinor(tx.amount, tx.currency)}` +
      (reopened ? ` from ${reopened.type} ${reopened.number}` : "") +
      `${body.reason ? `: ${body.reason}` : "."}`,
  });

  return {
    ...bankTransactionOut((await ctx.db.get(tx._id))!),
    reopened,
    reversal_journal_entry: reversal,
    next_step:
      `GET /v1/entities/${entity.publicId}/bank-transactions/${tx.publicId}/suggest ` +
      "to pick the right document, or categorize the line into an account.",
  };
}

/** Categorize a bank line straight into the ledger — no document involved. */
export async function categorizeBankTransaction(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const tx = await loadBankTransaction(ctx, entity._id, input.params.bankTransactionId);
  const body = asObject(input.body);
  rejectUnknown(body, ["account", "splits", "description", "tax_code", "party", "memo", "dimensions"], "POST .../categorize");

  if (tx.status !== "unmatched") {
    fail("conflict", `This bank line is already ${tx.status}.`, {
      hint: `Unmatch it first if you need to redo it: POST /v1/entities/${entity.publicId}/bank-transactions/${tx.publicId}/unmatch`,
      details: { matched: tx.matchedType ? { type: tx.matchedType, id: tx.matchedId } : undefined },
    });
  }

  const bankAccount = (await ctx.db.get(tx.bankAccountId))!;
  const glAccount = (await ctx.db.get(bankAccount.accountId))!;
  const partyRef = optStr(body, "party");
  const party = partyRef ? await resolveParty(ctx, entity._id, partyRef, "party") : undefined;

  // The categorization is the mirror of the bank movement, so a single account
  // or a set of splits that must add up to it.
  type Split = {
    accountId: Id<"accounts">; code: string; role?: string; amount: number;
    taxCode?: Doc<"taxCodes">; description?: string; dimensions?: Record<string, string>;
  };
  const splits: Split[] = [];

  if (body.splits !== undefined) {
    const raw = arr(body, "splits", { min: 1, max: 100 });
    for (let i = 0; i < raw.length; i++) {
      const s = asObject(raw[i], `\`splits[${i}]\``);
      rejectUnknown(s, ["account", "amount", "description", "tax_code", "dimensions"], `splits[${i}]`);
      const acc = await resolveAccount(ctx, entity._id, str(s, "account"), `splits[${i}].account`);
      const taxRef = optStr(s, "tax_code");
      splits.push({
        accountId: acc._id,
        code: acc.code,
        role: acc.role,
        amount: assertInteger(num(s, "amount"), `splits[${i}].amount`),
        taxCode: taxRef ? await resolveTaxCode(ctx, entity._id, taxRef, `splits[${i}].tax_code`) : undefined,
        description: optStr(s, "description", { max: 1000 }),
        dimensions: await validateDimensions(ctx, entity._id, optRecord(s, "dimensions"), `splits[${i}].dimensions`),
      });
    }
    const sum = splits.reduce((a, s) => a + s.amount, 0);
    if (sum !== Math.abs(tx.amount)) {
      fail("invalid_field", "The splits do not add up to the bank line.", {
        field: "splits",
        hint:
          `Splits total ${sum}, the line is ${Math.abs(tx.amount)}. Amounts are signed against the ` +
          `line's own direction: positive is the ordinary side, negative is the opposite one. A ` +
          `${Math.abs(tx.amount)} payroll debit splits into gross wages positive and withheld ` +
          `deductions negative; a net payout splits into sales positive and fees negative.`,
        details: { splits_total: sum, transaction_amount: Math.abs(tx.amount) },
      });
    }
  } else {
    const accRef = optStr(body, "account");
    if (!accRef) {
      fail("missing_field", "`account` is required (or `splits` for more than one).", {
        field: "account",
        hint:
          tx.amount < 0
            ? 'Money out — an expense account, e.g. "6300" or "role:uncategorized_expense".'
            : 'Money in — an income account, e.g. "role:sales" or "role:uncategorized_income".',
      });
    }
    const acc = await resolveAccount(ctx, entity._id, accRef, "account");
    const taxRef = optStr(body, "tax_code");
    splits.push({
      accountId: acc._id,
      code: acc.code,
      role: acc.role,
      amount: Math.abs(tx.amount),
      taxCode: taxRef ? await resolveTaxCode(ctx, entity._id, taxRef, "tax_code") : undefined,
      dimensions: await validateDimensions(ctx, entity._id, optRecord(body, "dimensions"), "dimensions"),
    });
  }

  const description = optStr(body, "description") ?? tx.description;
  const outflow = tx.amount < 0;

  // A statement line is gross and a category split is a document line, so this
  // is `parseLines` + `buildPostings` with the bank account standing in for
  // AR/AP — the same path an expense takes. It used to derive the tax postings
  // here instead, which meant every rule that lives in `buildPostings` had to
  // be repeated and one was not: a reverse-charge code produced only the input
  // leg, so the tax owed never reached the return and the expense was booked
  // net of a tax the vendor never charged.
  for (const s of splits) {
    const t = s.taxCode;
    if (t && t.appliesTo !== "both" && t.appliesTo !== (outflow ? "purchases" : "sales")) {
      fail("invalid_field", `Tax code ${t.code} applies to ${t.appliesTo}, but this line is money ${outflow ? "out" : "in"}.`, {
        field: "tax_code",
        hint: `Pick a code whose applies_to is "${outflow ? "purchases" : "sales"}" or "both". List them with GET /v1/entities/${entity.publicId}/tax-codes?applies_to=${outflow ? "purchases" : "sales"}.`,
      });
    }
  }

  const parsed: ParsedLine[] = splits.map((s, i) => {
    const ratePpm = s.taxCode?.ratePpm ?? 0;
    // Reverse charge is a purchase-side rule; the guard above has already
    // refused the code on a money-in line, so this cannot disagree with the
    // side `buildPostings` is given.
    const reverseCharge = outflow && s.taxCode?.kind === "reverse_charge";
    // Reverse-charge tax is not inside the payment — the vendor did not charge
    // it — so the statement amount is the net, not the gross.
    const taxAmount = ratePpm === 0 ? 0 : reverseCharge ? taxOnNet(s.amount, ratePpm) : taxInGross(s.amount, ratePpm);
    const netAmount = reverseCharge ? s.amount : s.amount - taxAmount;
    return {
      lineNo: i + 1,
      description: s.description ?? description,
      accountId: s.accountId,
      accountCode: s.code,
      accountRole: s.role,
      netAmount,
      taxCodeId: s.taxCode?._id,
      taxCode: s.taxCode?.code,
      taxCodeDoc: s.taxCode,
      taxAmount,
      taxRatePpm: s.taxCode ? ratePpm : undefined,
      grossAmount: netAmount + taxAmount,
      dimensions: s.dimensions,
    };
  });

  const postings = await buildPostings(ctx, entity, parsed, {
    side: outflow ? "purchases" : "sales",
    currency: tx.currency,
    fxRate: await requireRate(
      ctx, entity._id, entity.publicId, tx.currency, entity.functionalCurrency, tx.date,
    ),
    partyId: party?._id,
    counterAccount: glAccount,
    sign: 1,
  });
  // `buildPostings` derives the counter leg from what the counterparty is owed,
  // which on a bank line is the money that moved — including the reverse-charge
  // case, where the tax is excluded from both because it never left the account.
  // That equality is the whole reason this can share the document path, so it is
  // asserted rather than assumed.
  const cashLeg = postings.filter((l) => l.accountId === glAccount._id);
  for (const l of cashLeg) l.description = description;
  assertCashLegMatchesBank(postings, glAccount._id, tx.amount, tx.publicId);

  const { entry, lines } = await postEntry(ctx, {
    entity,
    date: tx.date,
    memo: optStr(body, "memo") ?? `Bank: ${description}`,
    sourceType: "bank_categorization",
    sourceId: tx.publicId,
    lines: postings,
  });

  await ctx.db.patch(tx._id, { status: "categorized", journalEntryId: entry._id });
  await audit(ctx, {
    entityId: entity._id,
    action: "bank_transaction.categorize",
    resourceType: "bank_transaction",
    resourceId: tx.publicId,
    summary: `Categorized ${formatMinor(tx.amount, tx.currency)} to ${splits.map((s) => s.code).join(", ")}.`,
  });

  return {
    ...bankTransactionOut((await ctx.db.get(tx._id))!),
    journal_entry: journalEntryOut(entry, lines),
  };
}

/** Reconcile a statement: does the ledger agree with the bank on a given date? */
export async function reconcileBankAccount(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const body = asObject(input.body);
  rejectUnknown(body, ["bank_account", "statement_date", "statement_balance"], "POST .../reconciliations");

  const bankAccount = await loadBankAccount(ctx, entity._id, str(body, "bank_account"));
  const statementDate = assertDate(body.statement_date, "statement_date");
  const statementBalance = assertInteger(num(body, "statement_balance"), "statement_balance");

  const lines = await ctx.db
    .query("journalLines")
    .withIndex("by_entity_account_date", (q) =>
      q.eq("entityId", entity._id).eq("accountId", bankAccount.accountId).lte("date", statementDate),
    )
    .collect();
  const ledgerBalance = lines.filter((l) => l.status === "posted").reduce((a, l) => a + l.baseAmount, 0);
  const difference = statementBalance - ledgerBalance;

  const unmatched = (
    await ctx.db
      .query("bankTransactions")
      .withIndex("by_account_date", (q) => q.eq("bankAccountId", bankAccount._id).lte("date", statementDate))
      .collect()
  ).filter((t) => t.status === "unmatched");

  const publicId = newId("reconciliation");
  await ctx.db.insert("reconciliations", {
    publicId,
    entityId: entity._id,
    bankAccountId: bankAccount._id,
    statementDate,
    statementBalance,
    ledgerBalance,
    difference,
    clearedCount: lines.filter((l) => l.status === "posted").length,
    status: difference === 0 ? "balanced" : "out_of_balance",
    createdAt: ctx.now,
  });

  await audit(ctx, {
    entityId: entity._id,
    action: "bank_account.reconcile",
    resourceType: "bank_account",
    resourceId: bankAccount.publicId,
    summary: `Reconciled ${bankAccount.name} at ${statementDate}: difference ${difference}.`,
  });

  return {
    id: publicId,
    object: "reconciliation",
    bank_account: bankAccount.name,
    statement_date: statementDate,
    statement_balance: statementBalance,
    ledger_balance: ledgerBalance,
    difference,
    difference_formatted: formatMinor(difference, bankAccount.currency),
    status: difference === 0 ? "balanced" : "out_of_balance",
    unmatched_transactions: unmatched.length,
    ...(difference !== 0
      ? {
          hint:
            `The ledger and the statement disagree by ${formatMinor(difference, bankAccount.currency)}. ` +
            (unmatched.length > 0
              ? `${unmatched.length} imported bank line(s) up to this date are still unmatched — classify those first.`
              : "Every imported line is classified, so the gap is a transaction that never reached the bank feed, or a duplicate."),
          unmatched: unmatched.slice(0, 20).map(bankTransactionOut),
        }
      : {}),
  };
}

async function loadBankAccount(ctx: ReadCtx, entityId: Id<"entities">, ref: string): Promise<Doc<"bankAccounts">> {
  const byId = await ctx.db
    .query("bankAccounts")
    .withIndex("by_public_id", (q) => q.eq("publicId", ref))
    .unique();
  if (byId && byId.entityId === entityId) return byId;
  const all = await ctx.db
    .query("bankAccounts")
    .withIndex("by_entity", (q) => q.eq("entityId", entityId))
    .collect();
  const byName = all.filter((b) => b.name.toLowerCase() === ref.toLowerCase());
  if (byName.length === 1) return byName[0];
  const byExternal = all.filter((b) => b.externalId === ref);
  if (byExternal.length === 1) return byExternal[0];
  fail("not_found", `No bank account matching "${ref}" on this entity.`, {
    field: "bank_account",
    hint: all.length
      ? `Available: ${all.map((b) => `${b.name} (${b.publicId})`).join(", ")}.`
      : `Create one first: POST /v1/entities/{entity}/bank-accounts.`,
  });
}

async function loadBankTransaction(
  ctx: ReadCtx,
  entityId: Id<"entities">,
  ref: string,
): Promise<Doc<"bankTransactions">> {
  const byId = await ctx.db
    .query("bankTransactions")
    .withIndex("by_public_id", (q) => q.eq("publicId", ref))
    .unique();
  if (byId && byId.entityId === entityId) return byId;
  const byExternal = await ctx.db
    .query("bankTransactions")
    .withIndex("by_entity_external", (q) => q.eq("entityId", entityId).eq("externalId", ref))
    .unique();
  if (byExternal) return byExternal;
  fail("not_found", `No bank transaction matching "${ref}" on this entity.`);
}
