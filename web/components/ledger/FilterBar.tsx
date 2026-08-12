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
//
// The selection is one pill that TRAVELS to the segment you clicked, measured
// here and animated by `.seg-thumb` in globals.css. That costs a measurement
// pass the obvious version — a background on whichever button is active —
// does not, and buys the one thing it cannot have: a reader who sees where
// their selection went instead of having to find it again.

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

export type FilterOption = { value: string | undefined; label: ReactNode };

// `useLayoutEffect` warns when React renders on the server, where there is no
// layout to read. The environment decides this once and never changes its mind,
// so the hook order is as fixed as if it were written out — and measuring
// BEFORE the browser paints is what keeps the pill from appearing a frame late,
// under the wrong word, on every page that opens with a filter already set.
const useMeasure = typeof window === "undefined" ? useEffect : useLayoutEffect;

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
  const row = useRef<HTMLDivElement>(null);
  const segments = useRef<(HTMLButtonElement | null)[]>([]);
  /** Where the travelling pill is, in the row's own coordinates. Null until the
   *  first measurement, and while `value` names no segment — a filter set from
   *  a URL to something this row doesn't offer shows no selection rather than a
   *  lie about which one is on. */
  const [pill, setPill] = useState<{ left: number; width: number } | null>(null);

  const selected = options.findIndex((option) => option.value === value);

  useMeasure(() => {
    const segment = segments.current[selected];
    if (!segment) {
      setPill(null);
      return;
    }
    const place = () => {
      const left = segment.offsetLeft;
      const width = segment.offsetWidth;
      // Same numbers, same object: a ResizeObserver that fires on every layout
      // must not re-render the row each time it agrees with itself.
      setPill((prev) => (prev && prev.left === left && prev.width === width ? prev : { left, width }));
    };
    place();
    // A segment's width is not settled at first paint — the webfont lands after
    // it, and the row can be squeezed by the header it sits in. Either one
    // leaves the pill sitting off the word it belongs under, so it is measured
    // again whenever the segment or the row changes size rather than once.
    const resize = new ResizeObserver(place);
    resize.observe(segment);
    if (row.current) resize.observe(row.current);
    return () => resize.disconnect();
  }, [selected, options.length]);

  return (
    <div
      ref={row}
      role="radiogroup"
      aria-label={label}
      className="relative inline-flex gap-0.5 p-[3px] rounded-full"
      style={{ background: "rgba(var(--ink-rgb),0.05)", boxShadow: "inset 0 0 0 1px var(--line)" }}
    >
      {pill && (
        <span
          aria-hidden
          // Inset by the row's own padding, so it is the segment's box and not
          // the gap around it that the pill fills. It mounts already at the
          // right place — a transition needs a previous value to animate from,
          // which the first paint doesn't have and shouldn't invent.
          className="seg-thumb absolute left-0 top-[3px] bottom-[3px] rounded-full pointer-events-none"
          style={{
            width: pill.width,
            transform: `translate3d(${pill.left}px, 0, 0)`,
            background: "var(--surface)",
            boxShadow: "var(--glass-edge), var(--sh-sm)",
          }}
        />
      )}
      {options.map((option, index) => {
        const active = option.value === value;
        return (
          <button
            key={option.value ?? "__all"}
            ref={(element) => {
              segments.current[index] = element;
            }}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(option.value)}
            // `relative` puts the label above the pill travelling underneath it.
            className="relative h-[26px] px-3 rounded-full border-none bg-transparent cursor-pointer text-[12.5px] font-medium whitespace-nowrap transition-[color] duration-200"
            style={{ color: active ? "var(--ink)" : "var(--steel)" }}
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
