// Money. Integers in minor units, always, with the currency alongside.
//
// Floats are the classic bookkeeping bug and they are worse with agents than
// with humans: a model that writes `19.99` into a JSON body has no way to know
// whether the far side kept it exact. So the wire format is integer minor units
// (cents, Rappen) plus an ISO-4217 code, and the exponent table below is the
// only place that knows how many minor units a currency has.
//
// Tax rates are basis points (1/100th of a percent) for the same reason:
// Switzerland's 8.1% is 810 bp exactly; 0.081 is not exact in binary.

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

export function assertInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
    fail("invalid_field", `\`${field}\` must be an integer amount in minor units.`, {
      field,
      hint:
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

/** Basis points: 810 = 8.10%. */
export function assertBasisPoints(value: unknown, field: string): number {
  const n = assertInteger(value, field);
  if (n < 0 || n > 1_000_000) {
    fail("invalid_field", `\`${field}\` must be basis points between 0 and 1000000.`, {
      field,
      hint: "8.1% is 810 basis points. 0% is 0.",
    });
  }
  return n;
}

/** Half-up away from zero — the convention every tax authority in scope uses. */
export function roundHalfUp(value: number): number {
  return value < 0 ? -Math.round(-value) : Math.round(value);
}

/** Tax on a net amount, exclusive of tax. */
export function taxOnNet(net: number, rateBp: number): number {
  return roundHalfUp((net * rateBp) / 10_000);
}

/** Tax contained inside a gross amount, when a price is quoted tax-inclusive. */
export function taxInGross(gross: number, rateBp: number): number {
  return roundHalfUp((gross * rateBp) / (10_000 + rateBp));
}

/** Convert an amount into the entity's functional currency.
 *  `rate` is units of target per 1 unit of source, scaled by 1e8 to stay integral
 *  on the wire while still expressing e.g. 0.00000123. */
export const FX_SCALE = 100_000_000;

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
