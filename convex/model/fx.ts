// Foreign exchange.
//
// Rates are stored per (base, quote, date) and looked up as "the most recent
// rate on or before the transaction date" — the convention every tax authority
// in scope accepts, and the one that makes a back-dated entry translate the way
// it would have at the time rather than at today's rate.
//
// Rates are integers scaled by 1e8 for the same reason amounts are integers:
// 1 EUR = 0.9312 CHF is 93_120_000, exactly, and stays exactly that after a
// round-trip through JSON.

import type { Id } from "../_generated/dataModel";
import { fail } from "../lib/errors";
import { FX_SCALE, docToBase, sameUnit, type BaseMinor, type DocMinor } from "../lib/money";
import type { ReadCtx } from "./context";

export async function findRate(
  ctx: ReadCtx,
  entityId: Id<"entities">,
  from: string,
  to: string,
  date: string,
): Promise<number | null> {
  if (from === to) return FX_SCALE;

  const direct = await latestOnOrBefore(ctx, entityId, from, to, date);
  if (direct !== null) return direct;

  // An inverse quote is as good as a direct one; storing both is redundant.
  const inverse = await latestOnOrBefore(ctx, entityId, to, from, date);
  if (inverse !== null && inverse !== 0) {
    return Math.round((FX_SCALE * FX_SCALE) / inverse);
  }
  return null;
}

async function latestOnOrBefore(
  ctx: ReadCtx,
  entityId: Id<"entities">,
  base: string,
  quote: string,
  date: string,
): Promise<number | null> {
  const scoped = await ctx.db
    .query("fxRates")
    .withIndex("by_entity_pair_date", (q) =>
      q.eq("entityId", entityId).eq("base", base).eq("quote", quote).lte("date", date),
    )
    .order("desc")
    .first();
  if (scoped) return scoped.scaledRate;

  const shared = await ctx.db
    .query("fxRates")
    .withIndex("by_pair_date", (q) => q.eq("base", base).eq("quote", quote).lte("date", date))
    .order("desc")
    .first();
  return shared ? shared.scaledRate : null;
}

/** How much of a document a payment clears, when the two are not in the same
 *  currency.
 *
 *  A bill raised in PHP is carried in the ledger at the rate on its issue date;
 *  its `amountDue` is PHP. A USD bank line that pays it cannot be subtracted
 *  from that balance directly, so the answer is expressed in the document's own
 *  currency and relieved at the document's own rate — which is what makes the
 *  payable extinguish at the value it was booked at.
 *
 *  What the bank moved and what the document was carried at are then two
 *  different numbers, and the difference is a realised exchange gain or loss.
 *  That is the normal case, not an error: an invoice raised in EUR and settled
 *  six weeks later is almost never settled at the rate it was booked at. So
 *  cash that exceeds the carrying value settles the document **in full** and
 *  leaves the excess to FX, rather than being read as an over-payment.
 *
 *  `explicit` is the caller stating the amount themselves, and is always read
 *  in the document's currency. */
export function settleAcrossCurrencies(input: {
  /** What actually moved, in the entity's functional currency. */
  baseAmount: BaseMinor;
  /** Outstanding on the document, in the document's currency. */
  amountDue: DocMinor;
  documentCurrency: string;
  functionalCurrency: string;
  /** Document currency → functional, scaled by 1e8. */
  documentRate: number;
  explicit?: DocMinor;
}): { applied: DocMinor; appliedBase: BaseMinor } {
  const { baseAmount, amountDue, documentCurrency, functionalCurrency, documentRate, explicit } = input;

  if (documentCurrency === functionalCurrency) {
    // One currency, so the two units coincide and no rate difference exists.
    const applied = explicit ?? sameUnit.baseIsDoc(baseAmount);
    return { applied, appliedBase: sameUnit.docIsBase(applied) };
  }
  if (explicit !== undefined) {
    return { applied: explicit, appliedBase: docToBase(explicit, documentCurrency, functionalCurrency, documentRate) };
  }

  // No stated amount means "this settles the document", so the document is
  // relieved in full at what it was carried at. The cash that moved is a
  // different number and stays a different number; the gap between them is the
  // realised exchange difference, which is the caller's to post and this
  // function's job to expose rather than hide.
  //
  // Deriving the applied amount from the cash instead — inverse-converting what
  // the bank moved — is what used to happen, and it is wrong in both
  // directions: more cash than carrying looked like an over-payment and was
  // refused, less looked like a part payment and left a balance no payment
  // could ever clear. A part payment is a thing the caller says explicitly,
  // with `amount`, because only the caller knows.
  return {
    applied: amountDue,
    appliedBase: docToBase(amountDue, documentCurrency, functionalCurrency, documentRate),
  };
}

/** How far a settlement is from the value the document is carried at.
 *
 *  Rate movement between issue and settlement is normal and small. A gap that
 *  is not small is far more likely to be a part payment the caller forgot to
 *  state, or a line matched to the wrong document, than a currency that moved a
 *  third in six weeks — and closing the document on that basis would be worse
 *  than refusing. */
export function settlementIsImplausible(movedBase: BaseMinor, carrying: BaseMinor): boolean {
  if (carrying === 0) return movedBase !== 0;
  return Math.abs(movedBase - carrying) > Math.abs(carrying) * 0.25;
}

export async function requireRate(
  ctx: ReadCtx,
  entityId: Id<"entities">,
  entityPublicId: string,
  from: string,
  to: string,
  date: string,
  explicit?: number,
): Promise<number> {
  if (explicit !== undefined) {
    if (!Number.isInteger(explicit) || explicit <= 0) {
      fail("invalid_field", "`fx_rate` must be a positive integer, scaled by 100000000.", {
        field: "fx_rate",
        hint: "A rate of 0.9312 is 93120000. A rate of 1.0 is 100000000.",
      });
    }
    return explicit;
  }
  if (from === to) return FX_SCALE;

  const found = await findRate(ctx, entityId, from, to, date);
  if (found === null) {
    fail("missing_fx_rate", `No ${from}→${to} exchange rate is on file for ${date} or earlier.`, {
      field: "currency",
      hint:
        `Post one with POST /v1/entities/${entityPublicId}/fx-rates ` +
        `{"date":"${date}","base":"${from}","quote":"${to}","rate":<rate × 100000000>}, ` +
        "or send `fx_rate` on this request.",
      details: { from, to, date },
    });
  }
  return found;
}
