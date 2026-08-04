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
import { FX_SCALE } from "../lib/money";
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
