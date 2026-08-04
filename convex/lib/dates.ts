// Dates and periods.
//
// Dates are plain `YYYY-MM-DD` strings, not timestamps. A bookkeeping date is a
// calendar fact — an invoice dated 2025-03-31 is in March no matter which
// timezone the caller runs in — and storing it as an epoch millisecond is how
// entries end up in the wrong VAT quarter. String dates also sort correctly and
// compare with `<`, so every range query below is a plain index scan.
//
// Ranges accept the shorthand an agent would naturally reach for: "2025-03",
// "2025-Q1", "2025", "this_month", "last_quarter", "ytd", or an explicit
// {from, to}. Making the model construct exact ISO boundaries for "last
// quarter" is a needless place to be wrong.

import { fail } from "./errors";

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const MONTH_RE = /^\d{4}-\d{2}$/;
const QUARTER_RE = /^(\d{4})-?Q([1-4])$/i;
const YEAR_RE = /^\d{4}$/;

export type DateRange = { from: string; to: string; label: string };

export function assertDate(raw: unknown, field: string): string {
  if (typeof raw !== "string" || !DATE_RE.test(raw)) {
    fail("invalid_field", `\`${field}\` must be a calendar date formatted YYYY-MM-DD.`, {
      field,
      hint: 'For example "2025-03-31". Do not send timestamps or locale formats.',
    });
  }
  const [y, m, d] = (raw as string).split("-").map(Number);
  if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) {
    fail("invalid_field", `\`${field}\` is not a real calendar date.`, { field });
  }
  return raw as string;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function monthKey(date: string): string {
  return date.slice(0, 7);
}

export function quarterKey(date: string): string {
  const y = date.slice(0, 4);
  const m = Number(date.slice(5, 7));
  return `${y}-Q${Math.ceil(m / 3)}`;
}

export function endOfMonth(monthKeyStr: string): string {
  const [y, m] = monthKeyStr.split("-").map(Number);
  return `${monthKeyStr}-${String(daysInMonth(y, m)).padStart(2, "0")}`;
}

export function addDays(date: string, days: number): string {
  const t = Date.parse(date + "T00:00:00Z") + days * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round(
    (Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86_400_000,
  );
}

/**
 * Resolve a period expression into a concrete inclusive date range.
 * `today` is passed in rather than read from the clock so report output is
 * reproducible and testable.
 */
export function resolveRange(
  expr: string | undefined,
  opts: { today: string; from?: string; to?: string; fiscalYearEndMonth?: number },
): DateRange {
  const { today } = opts;

  if (opts.from || opts.to) {
    const from = opts.from ? assertDate(opts.from, "from") : "0001-01-01";
    const to = opts.to ? assertDate(opts.to, "to") : "9999-12-31";
    if (from > to) {
      fail("invalid_date_range", "`from` is after `to`.", {
        field: "from",
        hint: "Swap them, or omit one to leave that side unbounded.",
      });
    }
    return { from, to, label: `${from}..${to}` };
  }

  const p = (expr ?? "this_month").trim();

  if (MONTH_RE.test(p)) return { from: `${p}-01`, to: endOfMonth(p), label: p };
  if (YEAR_RE.test(p)) return { from: `${p}-01-01`, to: `${p}-12-31`, label: p };

  const q = QUARTER_RE.exec(p);
  if (q) {
    const year = Number(q[1]);
    const quarter = Number(q[2]);
    const startMonth = (quarter - 1) * 3 + 1;
    const endMonth = startMonth + 2;
    return {
      from: `${year}-${pad2(startMonth)}-01`,
      to: endOfMonth(`${year}-${pad2(endMonth)}`),
      label: `${year}-Q${quarter}`,
    };
  }

  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));

  switch (p.toLowerCase()) {
    case "today":
      return { from: today, to: today, label: "today" };
    case "this_month":
      return { from: `${today.slice(0, 7)}-01`, to: endOfMonth(today.slice(0, 7)), label: today.slice(0, 7) };
    case "last_month": {
      const key = m === 1 ? `${y - 1}-12` : `${y}-${pad2(m - 1)}`;
      return { from: `${key}-01`, to: endOfMonth(key), label: key };
    }
    case "this_quarter":
      return resolveRange(`${y}-Q${Math.ceil(m / 3)}`, opts);
    case "last_quarter": {
      const cq = Math.ceil(m / 3);
      return cq === 1 ? resolveRange(`${y - 1}-Q4`, opts) : resolveRange(`${y}-Q${cq - 1}`, opts);
    }
    case "this_year":
      return resolveRange(String(y), opts);
    case "last_year":
      return resolveRange(String(y - 1), opts);
    case "ytd":
      return { from: `${y}-01-01`, to: today, label: `${y} YTD` };
    case "all_time":
      return { from: "0001-01-01", to: "9999-12-31", label: "all time" };
    default:
      fail("invalid_period", `Could not understand the period "${p}".`, {
        field: "period",
        hint:
          'Use "2025-03", "2025-Q1", "2025", or one of: today, this_month, last_month, ' +
          "this_quarter, last_quarter, this_year, last_year, ytd, all_time. " +
          "Or pass explicit `from` and `to` dates.",
      });
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Tax periods for a filing cadence, as the keys a return is filed against. */
export function taxPeriodKey(
  date: string,
  frequency: "monthly" | "quarterly" | "semiannual" | "annual",
): string {
  switch (frequency) {
    case "monthly":
      return monthKey(date);
    case "quarterly":
      return quarterKey(date);
    case "semiannual":
      return `${date.slice(0, 4)}-H${Number(date.slice(5, 7)) <= 6 ? 1 : 2}`;
    case "annual":
      return date.slice(0, 4);
  }
}

/** Inverse of taxPeriodKey: the inclusive range a filing period covers. */
export function taxPeriodRange(key: string, today: string): DateRange {
  const h = /^(\d{4})-H([12])$/.exec(key);
  if (h) {
    const year = h[1];
    return h[2] === "1"
      ? { from: `${year}-01-01`, to: `${year}-06-30`, label: key }
      : { from: `${year}-07-01`, to: `${year}-12-31`, label: key };
  }
  return resolveRange(key, { today });
}
