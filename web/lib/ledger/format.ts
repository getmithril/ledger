// Turning wire values into things a person reads.
//
// ONE RULE ABOVE ALL: never divide an amount and never build one from a string.
// Ledger's amounts are integers in minor units precisely so that no floating
// point sits between a journal line and a balance sheet, and `123456 / 100`
// re-introduces exactly what that was for. Everything below formats by moving
// the decimal point through STRING arithmetic, the same way `convex/lib/money.ts`
// does on the server — which is why the two agree to the last digit.

import type { Day, Minor } from "./types";

/** Currencies whose minor unit is not 1/100.
 *
 *  The list is short and every entry is a real trap: JPY has no minor unit at
 *  all, so `1000` is one thousand yen and not ten. Kept in step with
 *  `convex/lib/money.ts` in the Ledger repo — a currency missing here formats
 *  two decimals, which is right for every currency not listed. */
const EXPONENTS: Record<string, number> = {
  JPY: 0, KRW: 0, VND: 0, CLP: 0, ISK: 0, HUF: 0, TWD: 0, UGX: 0, PYG: 0, RWF: 0,
  BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3,
};

export function minorUnitExponent(currency: string): number {
  return EXPONENTS[currency.toUpperCase()] ?? 2;
}

/**
 * `123456`, `"USD"` → `"1,234.56"`.
 *
 * The currency code is NOT included: in a table every row is in the same
 * currency and the column header says so, and repeating "USD" 40 times down a
 * column is noise that also breaks the alignment `tabular-nums` buys. Use
 * `money.withCurrency` for the places where it must be stated — a total, a
 * figure standing alone, a foreign-currency line beside a functional one.
 *
 * Grouping separators are inserted here rather than by `Intl.NumberFormat`
 * because that takes a Number, and an amount large enough to matter (a
 * multi-billion-minor-unit figure in a zero-decimal currency) is past
 * `Number.MAX_SAFE_INTEGER` in the worst case. String arithmetic has no such
 * ceiling and no rounding.
 */
export function money(amount: Minor | number, currency: string): string {
  const exp = minorUnitExponent(currency);
  const negative = amount < 0;
  const digits = Math.abs(amount).toString().padStart(exp + 1, "0");
  const whole = digits.slice(0, digits.length - exp) || "0";
  const fraction = exp > 0 ? "." + digits.slice(digits.length - exp) : "";
  return `${negative ? "−" : ""}${group(whole)}${fraction}`;
}

export function moneyWithCurrency(amount: Minor | number, currency: string): string {
  return `${money(amount, currency)} ${currency.toUpperCase()}`;
}

/** Thousands separators, right to left. */
function group(whole: string): string {
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * A figure for a column that reads as movement rather than as position —
 * cash flow, a bank line, a P&L variance.
 *
 * Returns the sign explicitly, because in those columns "no sign" is ambiguous
 * between "positive" and "not applicable". Balance-sheet and trial-balance
 * figures deliberately do NOT use this: a negative liability is ordinary
 * bookkeeping, and decorating it would imply something is wrong.
 */
export function signedMoney(amount: Minor | number, currency: string): string {
  if (amount === 0) return money(0, currency);
  return `${amount > 0 ? "+" : "−"}${money(Math.abs(amount), currency)}`;
}

/** Parts per million → a percentage a person recognises. `81000` → `"8.1%"`.
 *
 *  Trailing zeroes are trimmed so 20% is "20%" and not "20.0000%", but the
 *  three decimals a US combined sales-tax rate needs survive: 8.625% is why
 *  Ledger counts rates in ppm rather than basis points at all. */
export function percent(ppm: number): string {
  const negative = ppm < 0;
  const digits = Math.abs(ppm).toString().padStart(5, "0");
  const whole = digits.slice(0, digits.length - 4) || "0";
  const fraction = digits.slice(digits.length - 4).replace(/0+$/, "");
  return `${negative ? "−" : ""}${whole}${fraction ? "." + fraction : ""}%`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * `"2025-03-09"` → `"9 Mar 2025"`.
 *
 * Parsed by SLICING THE STRING, never with `new Date(day)`. A `YYYY-MM-DD`
 * string is parsed by the browser as midnight UTC and then rendered in the
 * viewer's zone — so a 1 January invoice shows as 31 December to everyone west
 * of Greenwich. A ledger date is a calendar day in the entity's own reckoning
 * and has no time and no zone; treating it as an instant is a bug that only
 * appears for some of your users, which is the worst kind.
 */
export function day(value: Day | undefined): string {
  if (!value) return "—";
  const [y, m, d] = value.split("-");
  const month = MONTHS[Number(m) - 1];
  if (!month) return value;
  return `${Number(d)} ${month} ${y}`;
}

/** The same date without its year, for a column where every row is in the same
 *  one and the year is four characters of noise per row. */
export function dayShort(value: Day | undefined): string {
  if (!value) return "—";
  const [, m, d] = value.split("-");
  const month = MONTHS[Number(m) - 1];
  return month ? `${Number(d)} ${month}` : value;
}

/** An ISO instant — `created_at`, `uploaded_at` — in the viewer's own zone.
 *  Correct here, unlike `day`: those ARE instants. */
export function instant(iso: string | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}, ${String(
    date.getHours(),
  ).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** How overdue, in words, from two calendar days. Compared as strings, which is
 *  valid for `YYYY-MM-DD` and keeps timezones out of it. */
export function overdueBy(dueDate: Day, today: Day): number {
  const days = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${dueDate}T00:00:00Z`)) / 86400000);
  return Number.isFinite(days) ? days : 0;
}

/** Today, as the entity's calendar sees it. The viewer's local date rather than
 *  UTC, because "is this overdue" should agree with the wall clock of the
 *  person asking. */
export function today(): Day {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
    now.getDate(),
  ).padStart(2, "0")}`;
}

/** `snake_case` or `kebab-case` → `Sentence case`. For the enum values that
 *  arrive as identifiers — an account subtype, a bank status, a source type —
 *  and would otherwise be printed at the reader as `long_term_liability`. */
export function humanize(value: string | undefined): string {
  if (!value) return "—";
  const spaced = value.replace(/[_-]+/g, " ").trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** A count with its noun, pluralized. Saves every empty state from writing
 *  `${n} invoice${n === 1 ? "" : "s"}` again. */
export function count(n: number, singular: string, plural = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : plural}`;
}

/** Bytes, as a person reads them. Binary units would be more accurate and less
 *  useful — nobody checks a receipt's size in KiB. */
export function fileSize(bytes: number | undefined): string {
  if (bytes === undefined) return "—";
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}
