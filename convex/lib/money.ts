// Money. Integers in minor units, always, with the currency alongside.
//
// Floats are the classic bookkeeping bug and they are worse with agents than
// with humans: a model that writes `19.99` into a JSON body has no way to know
// whether the far side kept it exact. So the wire format is integer minor units
// (cents, Rappen) plus an ISO-4217 code, and the exponent table below is the
// only place that knows how many minor units a currency has.
//
// Tax rates are parts per million of the taxable amount, for the same reason:
// Switzerland's 8.1% is 81000 ppm exactly; 0.081 is not exact in binary.
//
// Parts per million rather than basis points because US combined sales tax
// rates carry three decimal places. San Francisco's rate is 8.625% — 862.5 bp,
// which is not an integer, so basis points cannot express the rate a Californian
// entity actually pays. Every quarter- and eighth-percent district rate has the
// same problem, and those are the norm rather than the exception. One more
// factor of 100 covers all of them: 8.625% is 86250 ppm exactly.

import { fail } from "./errors";

/** ISO 4217 minor-unit exponents for currencies that are not the 2-decimal default. */
const EXPONENTS: Record<string, number> = {
  BHD: 3, BIF: 0, CLP: 0, DJF: 0, GNF: 0, IQD: 3, ISK: 0, JOD: 3, JPY: 0,
  KMF: 0, KRW: 0, KWD: 3, LYD: 3, OMR: 3, PYG: 0, RWF: 0, TND: 3, UGX: 0,
  UYI: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0,
};

const CURRENCY_RE = /^[A-Z]{3}$/;

export function normalizeCurrency(raw: unknown, field = "currency"): string {
  if (typeof raw !== "string" || !CURRENCY_RE.test(raw.toUpperCase())) {
    fail("invalid_field", `\`${field}\` must be a 3-letter ISO 4217 currency code.`, {
      field,
      hint: 'For example "USD", "CHF", "EUR". Case is normalized for you.',
    });
  }
  return (raw as string).toUpperCase();
}

export function minorUnitExponent(currency: string): number {
  return EXPONENTS[currency] ?? 2;
}

/** Human-readable rendering — used in report output and error details only.
 *  Never round-trip this back into a request; send minor units. */
export function formatMinor(amount: number, currency: string): string {
  const exp = minorUnitExponent(currency);
  const neg = amount < 0;
  const abs = Math.abs(amount).toString().padStart(exp + 1, "0");
  const whole = abs.slice(0, abs.length - exp) || "0";
  const frac = exp > 0 ? "." + abs.slice(abs.length - exp) : "";
  return `${neg ? "-" : ""}${whole}${frac} ${currency}`;
}

export function assertInteger(
  value: unknown,
  field: string,
  // Not every integer on the wire is money. A rate told to describe itself in
  // cents explains nothing, so callers that are not amounts say what they are.
  opts: { message?: string; hint?: string } = {},
): number {
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
    fail("invalid_field", opts.message ?? `\`${field}\` must be an integer amount in minor units.`, {
      field,
      hint:
        opts.hint ??
        "Amounts are integers in the currency's smallest unit — 19.99 USD is 1999, " +
          "10.00 CHF is 1000. Never send decimals.",
    });
  }
  if (!Number.isSafeInteger(value)) {
    fail("invalid_field", `\`${field}\` exceeds the safe integer range.`, { field });
  }
  return value;
}

export function assertNonNegative(value: unknown, field: string): number {
  const n = assertInteger(value, field);
  if (n < 0) {
    fail("invalid_field", `\`${field}\` must not be negative.`, { field });
  }
  return n;
}

/** Parts per million of the taxable amount: 81000 = 8.1%, 86250 = 8.625%. */
export function assertRatePpm(value: unknown, field: string): number {
  const n = assertInteger(value, field, {
    message: `\`${field}\` must be a whole number of parts per million.`,
    hint: "Tax rates are parts per million: 8.1% is 81000, 8.625% is 86250, 0% is 0.",
  });
  if (n < 0 || n > 100_000_000) {
    fail("invalid_field", `\`${field}\` must be between 0 and 100000000 parts per million.`, {
      field,
      hint: "8.1% is 81000 ppm. 0% is 0. The ceiling is 10000%.",
    });
  }
  return n;
}

/** Basis points are still accepted on the wire; they are exactly 100 ppm each. */
export function bpToPpm(bp: number): number {
  return bp * 100;
}

/** For display only — never round-trip this back in. */
export function ppmToPercent(ppm: number): number {
  return ppm / 10_000;
}

/** Half-up away from zero — the convention every tax authority in scope uses. */
export function roundHalfUp(value: number): number {
  return value < 0 ? -Math.round(-value) : Math.round(value);
}

/** Tax on a net amount, exclusive of tax. */
export function taxOnNet(net: number, ratePpm: number): number {
  return roundHalfUp((net * ratePpm) / 1_000_000);
}

/** Tax contained inside a gross amount, when a price is quoted tax-inclusive. */
export function taxInGross(gross: number, ratePpm: number): number {
  return roundHalfUp((gross * ratePpm) / (1_000_000 + ratePpm));
}

// --------------------------------------------------------------- units
//
// Three different money quantities move through this codebase and they are all
// integers in minor units, so nothing used to stop one being added to another:
//
//   document      the currency the invoice or bill was raised in
//   functional    the entity's own currency, which the ledger is kept in
//   transaction   the currency of the bank line or payment that is settling it
//
// Every currency defect this project has had — and there have been nine — is
// one of those three being used where another belonged: a payment amount
// subtracted from a document balance, a list of balances in different
// currencies summed and labelled functional, a document total compared to a
// bank line. All of them typechecked, because all of them were `number`.
//
// Branding makes them distinct to the compiler at no runtime cost. A branded
// value cannot be assigned to a differently branded one, and arithmetic on two
// of them widens to `number`, which cannot be assigned back — so the only ways
// to combine or cross are the helpers below, and every crossing is visible in
// the source. Raw numbers enter through `model/units.ts` and nowhere else.

declare const unit: unique symbol;

/** An integer count of minor units, tagged with which currency's. */
export type Minor<U extends string> = number & { readonly [unit]: U };

/** In the document's own currency (the invoice/bill/credit note). */
export type DocMinor = Minor<"document">;
/** In the entity's functional currency — what the ledger is kept in. */
export type BaseMinor = Minor<"functional">;
/** In the currency of the bank line or payment doing the settling. */
export type TxnMinor = Minor<"transaction">;

/** Same-unit arithmetic. Mixing units does not compile. */
export const addM = <U extends string>(a: Minor<U>, b: Minor<U>): Minor<U> => (a + b) as Minor<U>;
export const subM = <U extends string>(a: Minor<U>, b: Minor<U>): Minor<U> => (a - b) as Minor<U>;
export const negM = <U extends string>(a: Minor<U>): Minor<U> => -a as Minor<U>;
export const absM = <U extends string>(a: Minor<U>): Minor<U> => Math.abs(a) as Minor<U>;
export const minM = <U extends string>(a: Minor<U>, b: Minor<U>): Minor<U> =>
  (a < b ? a : b) as Minor<U>;
export const sumM = <U extends string>(xs: readonly Minor<U>[]): Minor<U> =>
  xs.reduce((a, b) => a + b, 0) as Minor<U>;
export const zeroM = <U extends string>(): Minor<U> => 0 as Minor<U>;

/** Convert an amount into the entity's functional currency.
 *  `rate` is units of target per 1 unit of source, scaled by 1e8 to stay integral
 *  on the wire while still expressing e.g. 0.00000123. */
export const FX_SCALE = 100_000_000;

/** When a document is already in the entity's functional currency the two units
 *  genuinely coincide — there is no rate and nothing to convert. That is the one
 *  case where reinterpreting is sound, so it is named here rather than left as a
 *  cast at each site that needs it. */
export const sameUnit = {
  docIsBase: (a: DocMinor): BaseMinor => a as unknown as BaseMinor,
  baseIsDoc: (a: BaseMinor): DocMinor => a as unknown as DocMinor,
};

/** The four crossings between units. Each names both currencies so the call
 *  site says which rate it is using and in which direction. */
export const docToBase = (a: DocMinor, docCcy: string, baseCcy: string, rate: number): BaseMinor =>
  convertMinor(a, docCcy, baseCcy, rate) as BaseMinor;
export const baseToDoc = (a: BaseMinor, docCcy: string, baseCcy: string, rate: number): DocMinor =>
  convertMinorInverse(a, docCcy, baseCcy, rate) as DocMinor;
export const txnToBase = (a: TxnMinor, txnCcy: string, baseCcy: string, rate: number): BaseMinor =>
  convertMinor(a, txnCcy, baseCcy, rate) as BaseMinor;
export const baseToTxn = (a: BaseMinor, txnCcy: string, baseCcy: string, rate: number): TxnMinor =>
  convertMinorInverse(a, txnCcy, baseCcy, rate) as TxnMinor;

export function convertMinor(
  amount: number,
  from: string,
  to: string,
  scaledRate: number,
): number {
  if (from === to) return amount;
  const fromExp = minorUnitExponent(from);
  const toExp = minorUnitExponent(to);
  const scaleShift = Math.pow(10, toExp - fromExp);
  return roundHalfUp((amount * scaledRate * scaleShift) / FX_SCALE);
}

/** The inverse of `convertMinor`: how much of `from` an amount already stated
 *  in `to` is worth, at the same rate. Settling a foreign-currency document
 *  from a functional-currency bank account needs this direction — the money
 *  moved in USD, the balance it clears is denominated in PHP. */
export function convertMinorInverse(
  amount: number,
  from: string,
  to: string,
  scaledRate: number,
): number {
  if (from === to) return amount;
  const scaleShift = Math.pow(10, minorUnitExponent(to) - minorUnitExponent(from));
  return roundHalfUp((amount * FX_SCALE) / (scaledRate * scaleShift));
}

/** Split a total across n lines proportionally to weights, with the rounding
 *  remainder pushed onto the largest weight so the parts always sum to the
 *  total. Used for allocating a payment discount or a document-level charge. */
export function allocateProportionally(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum === 0) return weights.map(() => 0);
  const parts = weights.map((w) => Math.trunc((total * w) / sum));
  let remainder = total - parts.reduce((a, b) => a + b, 0);
  // Hand the remainder out one minor unit at a time, largest weight first.
  const order = weights
    .map((w, i) => ({ w, i }))
    .sort((a, b) => b.w - a.w)
    .map((x) => x.i);
  let k = 0;
  const step = remainder < 0 ? -1 : 1;
  while (remainder !== 0 && order.length > 0) {
    parts[order[k % order.length]] += step;
    remainder -= step;
    k++;
  }
  return parts;
}
