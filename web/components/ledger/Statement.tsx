"use client";

// A financial statement: sections, groups, accounts, totals.
//
// The income statement and the balance sheet are the same shape on the wire —
// `sections[]`, each with `groups[]` of `accounts[]` and a total — so they are
// the same component. The difference between them is entirely in what the
// server put in the array, which is the correct place for it: this app must
// never decide what belongs on a P&L line, because Ledger's jurisdiction packs
// already do and a second opinion here would silently disagree.
//
// TWO KINDS OF SECTION, and telling them apart is the one piece of judgement in
// this file. A section with `groups` is a heading over accounts that sum to it.
// A section with `computed: true` is arithmetic OVER the sections above it —
// gross profit, operating profit, profit before tax — and has no accounts to
// expand. Drawing the second as an expandable heading gives you a row that
// opens to nothing; drawing it as a plain row is what makes a P&L read as a
// running calculation, which is what it is.

import { useState } from "react";
import { CaretRight } from "@phosphor-icons/react";
import type { ReportSection } from "@/lib/ledger/types";
import { humanize, money } from "@/lib/ledger/format";

export function Statement({
  sections,
  currency,
  /** Rendered as the last line, in full ink — net profit, or the balance
   *  check. A statement without its bottom line stated once, unambiguously, is
   *  a table somebody has to add up themselves. */
  bottomLine,
}: {
  sections: ReportSection[];
  currency: string;
  bottomLine?: { label: string; amount: number };
}) {
  return (
    <div className="surface overflow-hidden">
      <div className="tbl-scroll">
        <table className="tbl">
          <thead>
            <tr>
              <th>Line</th>
              <th className="num" style={{ width: 160 }}>
                {currency}
              </th>
            </tr>
          </thead>
          <tbody>
            {sections.map((section, i) =>
              section.computed || !section.groups?.length ? (
                <ComputedRow key={section.key} section={section} currency={currency} index={i} />
              ) : (
                <SectionRows key={section.key} section={section} currency={currency} index={i} />
              ),
            )}
            {bottomLine && (
              <tr className="total">
                <td className="text-[14px]">{bottomLine.label}</td>
                <td className="num text-[14px]">{money(bottomLine.amount, currency)}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** A subtotal computed from the sections above it. No disclosure, because there
 *  is nothing under it. */
function ComputedRow({
  section,
  currency,
  index,
}: {
  section: ReportSection;
  currency: string;
  index: number;
}) {
  return (
    <tr className="list-row-enter total" style={{ ["--row-i" as string]: index }}>
      <td>{section.label}</td>
      <td className="num">{money(section.total, currency)}</td>
    </tr>
  );
}

/**
 * A section, its groups, and the accounts under them.
 *
 * Opens CLOSED. A statement is read at the section level — revenue, cost of
 * sales, operating expenses — and expanding all of it by default buries the six
 * lines somebody came for under ninety they did not. The disclosure is on the
 * section rather than per group because "show me the detail" is one decision,
 * not one per subtype.
 */
function SectionRows({
  section,
  currency,
  index,
}: {
  section: ReportSection;
  currency: string;
  index: number;
}) {
  const [open, setOpen] = useState(false);
  const rows: React.ReactNode[] = [];

  rows.push(
    <tr key={section.key} className="list-row-enter" style={{ ["--row-i" as string]: index }}>
      <td>
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="inline-flex items-center gap-1.5 bg-transparent border-none p-0 cursor-pointer font-semibold text-[13px] text-[var(--ink)]"
        >
          <CaretRight
            weight="bold"
            className={`w-3 h-3 text-[var(--steel)] transition-transform duration-200 ${open ? "rotate-90" : ""}`}
            aria-hidden
          />
          {section.label}
        </button>
      </td>
      <td className="num font-semibold">{money(section.total, currency)}</td>
    </tr>,
  );

  if (open) {
    for (const group of section.groups ?? []) {
      rows.push(
        <tr key={`${section.key}-${group.subtype}`} className="list-row-enter">
          <td style={{ paddingLeft: 34, color: "var(--steel)" }}>{humanize(group.subtype)}</td>
          <td className="num" style={{ color: "var(--steel)" }}>
            {money(group.total, currency)}
          </td>
        </tr>,
      );
      for (const account of group.accounts) {
        rows.push(
          <tr key={`${section.key}-${group.subtype}-${account.account_code}`} className="list-row-enter">
            <td style={{ paddingLeft: 52 }}>
              <span className="font-mono text-[11.5px] text-[var(--steel)] mr-2">
                {account.account_code}
              </span>
              {account.account_name}
            </td>
            <td className="num">{money(account.amount, currency)}</td>
          </tr>,
        );
      }
    }
  }

  return <>{rows}</>;
}
