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
import { FX_SCALE, convertMinor, convertMinorInverse } from "../lib/money";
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
 *  its `amountDue` is PHP. A USD bank line that pays it therefore cannot be
 *  subtracted from that balance directly — doing so leaves a payable that never
 *  closes and an aging report denominated in nothing at all. So the money that
 *  moved is translated back at the *document's* rate, not the payment's, which
 *  is what makes the payable extinguish at the value it was booked at and puts
 *  the rate difference where it belongs: in FX gain or loss.
 *
 *  `explicit` is the caller stating the amount themselves, and is always read
 *  in the document's currency. */
export function settleAcrossCurrencies(input: {
  /** What actually moved, in the entity's functional currency. */
  baseAmount: number;
  /** Outstanding on the document, in the document's currency. */
  amountDue: number;
  documentCurrency: string;
  functionalCurrency: string;
  /** Document currency → functional, scaled by 1e8. */
  documentRate: number;
  explicit?: number;
}): { applied: number; appliedBase: number } {
  const { baseAmount, amountDue, documentCurrency, functionalCurrency, documentRate, explicit } = input;

  if (documentCurrency === functionalCurrency) {
    const applied = explicit ?? baseAmount;
    return { applied, appliedBase: applied };
  }
  if (explicit !== undefined) {
    return {
      applied: explicit,
      appliedBase: convertMinor(explicit, documentCurrency, functionalCurrency, documentRate),
    };
  }

  // Paying exactly what the balance is carried at settles it in full. Deriving
  // the amount by inverse conversion instead would leave a rounding crumb
  // outstanding — 2952.00 PLN becomes 807.37 USD becomes 2951.99 PLN — and a
  // bill that is one grosz short of paid is a bill nobody can close.
  const carrying = convertMinor(amountDue, documentCurrency, functionalCurrency, documentRate);
  const applied =
    baseAmount === carrying
      ? amountDue
      : convertMinorInverse(baseAmount, documentCurrency, functionalCurrency, documentRate);

  return {
    applied,
    appliedBase: convertMinor(applied, documentCurrency, functionalCurrency, documentRate),
  };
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
