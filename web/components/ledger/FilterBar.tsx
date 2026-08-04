"use client";

// The filter above a list: a row of segments, one selected.
//
// Segments rather than a `<select>` because there are never more than about
// five and they are the page's main verb — "show me the unpaid ones" is why
// somebody opened the invoices screen at all, and burying it in a dropdown
// costs a click and a read every single time. A filter with more options than
// this is a search box, not a segmented control.
//
// `undefined` is a REAL VALUE here and means "no filter". It has to be, because
// `lib/ledger/client.ts:qs` drops undefined parameters and Ledger rejects an
// empty one — `?status=` is a 400, not "everything".

import type { ReactNode } from "react";

export type FilterOption = { value: string | undefined; label: ReactNode };

export function FilterBar({
  options,
  value,
  onChange,
  label = "Filter",
}: {
  options: FilterOption[];
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  label?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex gap-0.5 p-[3px] rounded-full"
      style={{ background: "rgba(var(--ink-rgb),0.05)", boxShadow: "inset 0 0 0 1px var(--line)" }}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value ?? "__all"}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(option.value)}
            className="h-[26px] px-3 rounded-full border-none cursor-pointer text-[12.5px] font-medium whitespace-nowrap transition-[color,background] duration-150"
            style={{
              color: active ? "var(--ink)" : "var(--steel)",
              background: active ? "var(--surface)" : "transparent",
              boxShadow: active ? "var(--glass-edge), var(--sh-sm)" : "none",
            }}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The period a report covers.
 *
 * Ledger accepts `2025-03`, `2025-Q1`, `2025`, `this_month`, `last_quarter`,
 * `ytd`, or an explicit `from`/`to` — so the control offers the named ones it
 * understands and sends the string through untouched. Parsing a date range here
 * and sending `from`/`to` instead would throw away exactly what makes those
 * expressions useful: `last_quarter` is resolved against the ENTITY's fiscal
 * calendar, which this app does not know and should not guess.
 */
export const PERIODS: FilterOption[] = [
  { value: "this_month", label: "Month" },
  { value: "this_quarter", label: "Quarter" },
  { value: "ytd", label: "YTD" },
  { value: "this_year", label: "Year" },
  { value: "last_year", label: "Last year" },
];
