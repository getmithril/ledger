"use client";

// ONE TABLE, for every list of figures in the product.
//
// A ledger is read by scanning a column, and the things that make that possible
// are all small and all easy to forget one screen at a time: tabular figures so
// the decimal points line up, the number against the right edge of its cell, a
// header that says what the column is without shouting, and a horizontal
// scroller INSIDE the panel so a wide statement never pushes the page sideways.
// Written once here, they cannot drift; written per page, the fourth table
// always forgets one.
//
// The rows fade up in sequence as the page settles — the same `.list-row-enter`
// the sidebar's sub-rows use — so a list arriving anywhere in the app reads as
// one motion. `index` drives the stagger rather than `:nth-child`, because the
// length of a list is data.

import type { ReactNode } from "react";
import Link from "next/link";

export function Table({
  head,
  children,
  /** Rendered under the last row, flush with the table — a totals bar, a "load
   *  more", a note about what was filtered out. Inside the panel, so it reads
   *  as part of the table rather than as the next thing on the page. */
  footer,
  /** Column widths, for a table whose cells hold more than a word. Auto layout
   *  lets one long memo decide the whole table's proportions; a `<colgroup>`
   *  takes that decision back — and passing one switches the table to fixed
   *  layout, because otherwise the widths are only a suggestion and the last
   *  column still gets pushed off the right edge. Cells that may run long need
   *  their own `truncate` or `line-clamp-*`. */
  cols,
  /** Keep the header visible while the rows scroll under it. Worth it on a long
   *  list, noise on a six-row one. */
  sticky,
}: {
  head: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  cols?: (number | string | undefined)[];
  sticky?: boolean;
}) {
  const classes = ["tbl", cols ? "tbl--fixed" : "", sticky ? "tbl--sticky" : ""]
    .filter(Boolean)
    .join(" ");
  // `overflow-clip` rather than `overflow-hidden` under a sticky header:
  // `hidden` makes the panel a scroll container of its own, and a sticky header
  // inside one sticks to THAT box — which scrolls away with the panel. `clip`
  // bounds the corners identically without creating a scroll container.
  return (
    <div className={sticky ? "surface overflow-clip" : "surface overflow-hidden"}>
      <div className={sticky ? "tbl-scroll tbl-scroll--clipped" : "tbl-scroll"}>
        <table className={classes}>
          {cols && (
            <colgroup>
              {cols.map((width, i) => (
                <col key={i} style={width === undefined ? undefined : { width }} />
              ))}
            </colgroup>
          )}
          <thead>
            <tr>{head}</tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>
      {footer && (
        <div className="px-3 py-2.5 border-t border-[var(--rule)] flex items-center gap-3">
          {footer}
        </div>
      )}
    </div>
  );
}

/** A header cell. `num` right-aligns it to sit over a column of figures. */
export function Th({
  children,
  num,
  width,
}: {
  children?: ReactNode;
  num?: boolean;
  width?: number | string;
}) {
  return (
    <th className={num ? "num" : undefined} style={width ? { width } : undefined} scope="col">
      {children}
    </th>
  );
}

/** A body cell. `num` gives it tabular figures and right alignment; `muted`
 *  drops it to secondary ink, for the columns that are context rather than
 *  content (a reference, a memo, a source). */
export function Td({
  children,
  num,
  muted,
  mono,
  colSpan,
  title,
}: {
  children?: ReactNode;
  num?: boolean;
  muted?: boolean;
  mono?: boolean;
  colSpan?: number;
  title?: string;
}) {
  const classes = [num ? "num" : "", mono ? "font-mono" : ""].filter(Boolean).join(" ");
  return (
    <td
      className={classes || undefined}
      colSpan={colSpan}
      title={title}
      style={muted ? { color: "var(--steel)" } : undefined}
    >
      {children}
    </td>
  );
}

/**
 * A body row.
 *
 * `href` makes the WHOLE ROW the link — `.row-link` in globals.css stretches an
 * anchor over the row's box — because a row that goes somewhere has exactly one
 * obvious thing it is for, and a click anywhere on it should do that. The
 * anchor still wraps the row's first meaningful cell, which is what gives it an
 * accessible name; the stretch is decoration on top.
 */
export function Tr({
  index,
  children,
  href,
  /** Draw it as a totals line: heavier rule above, figures in full ink. */
  total,
  /** Draw it as a heading within the table — a balance-sheet section, a P&L
   *  group — which carries no figure of its own. */
  section,
}: {
  index?: number;
  children: ReactNode;
  href?: string;
  total?: boolean;
  section?: boolean;
}) {
  const classes = [
    index === undefined ? "" : "list-row-enter",
    total ? "total" : "",
    section ? "section" : "",
    href ? "group relative cursor-pointer" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <tr
      className={classes || undefined}
      style={index === undefined ? undefined : ({ ["--row-i"]: index } as React.CSSProperties)}
    >
      {children}
    </tr>
  );
}

/**
 * The link inside a row's first cell, stretched over the whole row.
 *
 * Separate from `Tr` rather than folded into it, because `position: absolute`
 * inset over a `<tr>` is not reliable across engines — a table row is not a
 * containing block everywhere — while over a `<td>` it is. So the anchor lives
 * in the cell and the row is given `relative`; the ::after then covers the row.
 */
export function RowLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="row-link no-underline text-[var(--ink)] font-medium">
      {children}
    </Link>
  );
}

/**
 * A table waiting for its first response.
 *
 * Bars rather than a spinner, and at the row height they are replacing, so the
 * page does not jump when the figures land. Only shown when there is nothing
 * cached — a background refresh leaves the old rows up (see
 * `lib/ledger/client.tsx`).
 */
export function TableSkeleton({ rows = 6, cols = 4 }: { rows?: number; cols?: number }) {
  return (
    <div className="surface overflow-hidden" aria-hidden>
      <div className="px-3 py-3">
        {Array.from({ length: rows }, (_, r) => (
          <div key={r} className="flex items-center gap-3 py-2.5">
            {Array.from({ length: cols }, (_, c) => (
              <span
                key={c}
                className="h-[10px] rounded-full bg-[rgba(var(--ink-rgb),0.08)] animate-pulse"
                style={{
                  // The first column is a name and the rest are figures, so the
                  // bars are sized like the content instead of evenly — an even
                  // grid reads as a placeholder, this reads as a table.
                  flex: c === 0 ? 3 : 1,
                  // Staggered, so the block breathes rather than strobing as
                  // one rectangle.
                  animationDelay: `${(r * cols + c) * 40}ms`,
                }}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
