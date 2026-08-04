// The posting engine.
//
// One function writes to the ledger — `postEntry` — and every document type in
// this API goes through it. Invoices, bills, payments, expenses, bank
// categorizations and manual journals all reduce to "here are some signed
// amounts against some accounts on some date", and the guarantees below are
// therefore guarantees about the whole system, not about one endpoint:
//
//   - debits equal credits, in the entity's functional currency, always;
//   - nothing posts into a closed period;
//   - a foreign-currency line always carries both its own amount and the
//     translated one, so no report ever has to know about FX;
//   - the line rows carry a denormalized date/period/status, so a trial
//     balance over a year is one index scan and not a join.
//
// The balance check is on the BASE amounts. Checking transaction-currency
// amounts would reject a legitimate entry that buys EUR with USD, and checking
// nothing at all is how a ledger stops being a ledger.

import type { Doc, Id } from "../_generated/dataModel";
import { fail } from "../lib/errors";
import { monthKey } from "../lib/dates";
import { FX_SCALE, convertMinor, formatMinor } from "../lib/money";
import { newId } from "../lib/ids";
import type { WriteCtx, ReadCtx } from "./context";

export type PostingLine = {
  accountId: Id<"accounts">;
  accountCode: string;
  accountRole?: string;
  description?: string;
  /** Signed, in `currency`. Positive = debit, negative = credit. */
  amount: number;
  currency: string;
  /** Optional override; otherwise derived from `fxRate`. */
  baseAmount?: number;
  fxRate?: number;
  taxCodeId?: Id<"taxCodes">;
  taxCode?: string;
  taxableBase?: number;
  taxDirection?: "output" | "input";
  partyId?: Id<"parties">;
  dimensions?: Record<string, string>;
};

export type PostEntryInput = {
  entity: Doc<"entities">;
  date: string;
  memo?: string;
  sourceType: string;
  sourceId?: string;
  externalId?: string;
  status?: "draft" | "posted";
  lines: PostingLine[];
  /** Skip the period lock. Only period-reopening and closing entries do this. */
  allowClosedPeriod?: boolean;
};

export type PostedEntry = {
  entry: Doc<"journalEntries">;
  lines: Doc<"journalLines">[];
};

export async function postEntry(ctx: WriteCtx, input: PostEntryInput): Promise<PostedEntry> {
  const { entity, date } = input;
  const period = monthKey(date);
  const status = input.status ?? "posted";

  if (status === "posted" && !input.allowClosedPeriod) {
    await assertPeriodOpen(ctx, entity._id, period, date);
  }

  if (input.lines.length === 0) {
    fail("invalid_field", "A journal entry needs at least one line.", { field: "lines" });
  }

  // Translate every line into the functional currency before checking balance.
  const resolved = input.lines.map((line, i) => {
    const base =
      line.baseAmount !== undefined
        ? line.baseAmount
        : line.currency === entity.functionalCurrency
          ? line.amount
          : line.fxRate !== undefined
            ? convertMinor(line.amount, line.currency, entity.functionalCurrency, line.fxRate)
            : missingRate(line, entity, i);
    return { ...line, baseAmount: base };
  });

  const debits = resolved.filter((l) => l.baseAmount > 0).reduce((a, l) => a + l.baseAmount, 0);
  const credits = -resolved.filter((l) => l.baseAmount < 0).reduce((a, l) => a + l.baseAmount, 0);

  if (debits !== credits) {
    fail("unbalanced_entry", "Debits and credits do not balance.", {
      field: "lines",
      hint:
        `Debits total ${formatMinor(debits, entity.functionalCurrency)}, credits ` +
        `${formatMinor(credits, entity.functionalCurrency)} — a difference of ` +
        `${formatMinor(debits - credits, entity.functionalCurrency)}. ` +
        "Positive `amount` is a debit, negative is a credit; every entry must sum to zero.",
      details: {
        debit_total: debits,
        credit_total: credits,
        difference: debits - credits,
        currency: entity.functionalCurrency,
        lines: resolved.map((l, i) => ({
          index: i,
          account: l.accountCode,
          amount: l.amount,
          currency: l.currency,
          base_amount: l.baseAmount,
        })),
      },
    });
  }

  if (debits === 0 && resolved.every((l) => l.baseAmount === 0)) {
    fail("invalid_field", "Every line on this entry is zero — there is nothing to post.", {
      field: "lines",
    });
  }

  const publicId = newId("journalEntry");
  const entryId = await ctx.db.insert("journalEntries", {
    publicId,
    entityId: entity._id,
    date,
    periodKey: period,
    memo: input.memo,
    status,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    currency: entity.functionalCurrency,
    totalBase: debits,
    externalId: input.externalId,
    createdBy: ctx.actor,
    createdAt: ctx.now,
    postedAt: status === "posted" ? ctx.now : undefined,
  });

  const lineIds: Id<"journalLines">[] = [];
  for (let i = 0; i < resolved.length; i++) {
    const l = resolved[i];
    lineIds.push(
      await ctx.db.insert("journalLines", {
        entityId: entity._id,
        journalEntryId: entryId,
        journalEntryPublicId: publicId,
        lineNo: i + 1,
        accountId: l.accountId,
        accountCode: l.accountCode,
        accountRole: l.accountRole,
        description: l.description,
        amount: l.amount,
        currency: l.currency,
        baseAmount: l.baseAmount,
        fxRate: l.currency === entity.functionalCurrency ? undefined : (l.fxRate ?? FX_SCALE),
        taxCodeId: l.taxCodeId,
        taxCode: l.taxCode,
        taxableBase: l.taxableBase,
        taxDirection: l.taxDirection,
        partyId: l.partyId,
        ...(await partyNaming(ctx, l.partyId)),
        dimensions: l.dimensions,
        date,
        periodKey: period,
        status,
      }),
    );
  }

  const entry = (await ctx.db.get(entryId))!;
  const lines = await Promise.all(lineIds.map(async (id) => (await ctx.db.get(id))!));
  return { entry, lines };
}

/** A line's party by name, denormalised at post time. The internal id alone is
 *  useless to a caller — this API never puts one on the wire — so a manual
 *  journal that named a party looked, in the response, as if it had dropped it. */
async function partyNaming(ctx: WriteCtx, partyId?: Id<"parties">) {
  if (!partyId) return {};
  const party = await ctx.db.get(partyId);
  return party ? { partyPublicId: party.publicId, partyName: party.name } : {};
}

function missingRate(line: PostingLine, entity: Doc<"entities">, index: number): never {
  fail("missing_fx_rate", `Line ${index + 1} is in ${line.currency} but the books are kept in ${entity.functionalCurrency}.`, {
    field: `lines[${index}].currency`,
    hint:
      `Post an exchange rate first (POST /v1/entities/${entity.publicId}/fx-rates), or send ` +
      "`fx_rate` on the line. Rates are quoted as target-per-source × 100000000.",
    details: { from: line.currency, to: entity.functionalCurrency },
  });
}

/** Reverse an entry by posting its mirror image, rather than deleting it.
 *  A ledger you can delete from is not evidence of anything; the void trail is
 *  the point. */
export async function reverseEntry(
  ctx: WriteCtx,
  entity: Doc<"entities">,
  entryPublicId: string,
  opts: { date?: string; memo?: string; allowClosedPeriod?: boolean } = {},
): Promise<PostedEntry> {
  const original = await ctx.db
    .query("journalEntries")
    .withIndex("by_public_id", (q) => q.eq("publicId", entryPublicId))
    .unique();
  if (!original || original.entityId !== entity._id) {
    fail("not_found", `No journal entry "${entryPublicId}" on this entity.`);
  }
  if (original.status === "void") {
    fail("already_void", `Journal entry ${entryPublicId} is already reversed.`, {
      details: { reversed_by: original.reversedBy },
    });
  }

  const lines = await ctx.db
    .query("journalLines")
    .withIndex("by_entry", (q) => q.eq("journalEntryId", original._id))
    .collect();

  const reversal = await postEntry(ctx, {
    entity,
    date: opts.date ?? original.date,
    memo: opts.memo ?? `Reversal of ${entryPublicId}${original.memo ? ` — ${original.memo}` : ""}`,
    sourceType: original.sourceType,
    sourceId: original.sourceId,
    allowClosedPeriod: opts.allowClosedPeriod,
    lines: lines.map((l) => ({
      accountId: l.accountId,
      accountCode: l.accountCode,
      accountRole: l.accountRole,
      description: l.description,
      amount: -l.amount,
      currency: l.currency,
      baseAmount: -l.baseAmount,
      fxRate: l.fxRate,
      taxCodeId: l.taxCodeId,
      taxCode: l.taxCode,
      taxableBase: l.taxableBase === undefined ? undefined : -l.taxableBase,
      taxDirection: l.taxDirection,
      partyId: l.partyId,
      partyPublicId: l.partyPublicId,
      partyName: l.partyName,
      dimensions: l.dimensions,
    })),
  });

  await ctx.db.patch(reversal.entry._id, { reversalOf: entryPublicId });

  // The HEADER is marked void — it is no longer a live document, and lists hide
  // it by default. Its LINES stay `posted`, deliberately: they really did post,
  // and the reversal above is what undoes them. Flipping the lines to void as
  // well would remove the effect twice — reports would net to the negative of
  // the original entry instead of to zero, and a voided invoice would show up
  // as negative revenue on the tax return.
  await ctx.db.patch(original._id, {
    status: "void",
    voidedAt: ctx.now,
    reversedBy: reversal.entry.publicId,
  });

  return reversal;
}

export async function assertPeriodOpen(
  ctx: ReadCtx,
  entityId: Id<"entities">,
  periodKey: string,
  date: string,
): Promise<void> {
  const period = await ctx.db
    .query("periods")
    .withIndex("by_entity_key", (q) => q.eq("entityId", entityId).eq("key", periodKey))
    .unique();
  if (period?.status === "closed") {
    fail("period_closed", `The accounting period ${periodKey} is closed; ${date} cannot be posted into.`, {
      field: "date",
      hint:
        `Either date the transaction in an open period, or reopen ${periodKey} with ` +
        `POST /v1/entities/{entity}/periods/${periodKey}/reopen (requires the admin scope).`,
      details: { period: periodKey, closed_at: period.closedAt, note: period.note },
    });
  }
}

/** Debit/credit presentation. Stored as one signed number; rendered as the two
 *  columns an accountant expects, on the way out only. */
export function debitCredit(amount: number): { debit: number; credit: number } {
  return amount >= 0 ? { debit: amount, credit: 0 } : { debit: 0, credit: -amount };
}
