"use client";

// Receivables and payables ageing, drawn once.
//
// The two reports are the same computation in opposite directions — Ledger
// implements them as one function with a `kind` — so they are one component
// here for the same reason invoices and bills are: a second copy is where the
// bucket labels start to disagree.
//
// A row per PARTY, expandable to its documents. That nesting is the report: the
// bucket totals tell you how bad it is, and the documents tell you which
// invoice to chase. Flattening to documents makes the first question unanswerable;
// showing only parties makes the second one another screen.

import { useState } from "react";
import { CaretRight } from "@phosphor-icons/react";
import { useEntityId, useLedger } from "@/lib/ledger/client";
import { api } from "@/lib/ledger/paths";
import type { Aging } from "@/lib/ledger/types";
import { day, money } from "@/lib/ledger/format";
import { Empty, Page } from "@/components/shell/Page";
import type { PhosphorIcon } from "@/components/shell/sections";
import { Loaded } from "./Loaded";
import { TableSkeleton } from "./Table";

export function AgingReport({
  kind,
  title,
  icon,
  partyHeading,
  emptyTitle,
  emptyHint,
}: {
  kind: "ar-aging" | "ap-aging";
  title: string;
  icon: PhosphorIcon;
  partyHeading: string;
  emptyTitle: string;
  emptyHint: string;
}) {
  const entityId = useEntityId();
  const result = useLedger<Aging>(entityId ? api(entityId, `/reports/${kind}`) : null);

  return (
    <Page
      title={title}
      icon={icon}
      description={result.data ? `As at ${day(result.data.as_of)} · ${result.data.currency}` : undefined}
      width="full"
    >
      <Loaded result={result} skeleton={<TableSkeleton cols={6} />}>
        {(report) =>
          report.parties.length === 0 ? (
            <Empty title={emptyTitle} hint={emptyHint} />
          ) : (
            <div className="surface overflow-hidden">
              <div className="tbl-scroll">
                <table className="tbl">
                  <thead>
                    <tr>
                      <th>{partyHeading}</th>
                      {report.buckets.map((bucket) => (
                        <th key={bucket.key} className="num" style={{ width: 130 }}>
                          {bucket.label}
                        </th>
                      ))}
                      <th className="num" style={{ width: 140 }}>
                        Total
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.parties.map((party, i) => (
                      <PartyRows
                        key={party.name}
                        party={party}
                        buckets={report.buckets}
                        currency={report.currency}
                        index={i}
                      />
                    ))}
                    <tr className="total">
                      <td>Total</td>
                      {report.buckets.map((bucket) => (
                        <td key={bucket.key} className="num">
                          {money(report.totals[bucket.key] ?? 0, report.currency)}
                        </td>
                      ))}
                      <td className="num">{money(report.totals.total, report.currency)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )
        }
      </Loaded>
    </Page>
  );
}

function PartyRows({
  party,
  buckets,
  currency,
  index,
}: {
  party: Aging["parties"][number];
  buckets: Aging["buckets"];
  currency: string;
  index: number;
}) {
  const [open, setOpen] = useState(false);
  const span = buckets.length + 2;

  return (
    <>
      <tr className="list-row-enter" style={{ ["--row-i" as string]: index }}>
        <td>
          <button
            type="button"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            className="inline-flex items-center gap-1.5 bg-transparent border-none p-0 cursor-pointer text-[13px] text-[var(--ink)] text-left"
          >
            <CaretRight
              weight="bold"
              className={`w-3 h-3 shrink-0 text-[var(--steel)] transition-transform duration-200 ${open ? "rotate-90" : ""}`}
              aria-hidden
            />
            {party.name}
          </button>
        </td>
        {buckets.map((bucket) => {
          const amount = party.buckets[bucket.key] ?? 0;
          return (
            <td key={bucket.key} className="num">
              {/* Only the oldest bucket is tinted. Colouring every overdue
                  column makes the whole table red and stops distinguishing
                  "a week late" from "a quarter late", which is the one
                  distinction this report exists to draw. */}
              {amount === 0 ? (
                <span className="text-[var(--steel)]">—</span>
              ) : bucket.key === "over_90" ? (
                <span className="neg">{money(amount, currency)}</span>
              ) : (
                money(amount, currency)
              )}
            </td>
          );
        })}
        <td className="num font-semibold">{money(party.total, currency)}</td>
      </tr>

      {open &&
        party.documents.map((doc) => (
          <tr key={doc.id} className="list-row-enter">
            <td colSpan={span} style={{ paddingLeft: 32 }}>
              <span className="flex items-baseline gap-3 text-[12.5px] flex-wrap">
                <code className="text-[11.5px]">{doc.number}</code>
                <span className="text-[var(--steel)]">issued {day(doc.issue_date)}</span>
                <span className="text-[var(--steel)]">due {day(doc.due_date)}</span>
                {doc.days_overdue > 0 && (
                  <span className="neg">{doc.days_overdue} days late</span>
                )}
                <span className="tnum ml-auto">
                  {money(doc.amount_due, doc.currency)} {doc.currency}
                </span>
              </span>
            </td>
          </tr>
        ))}
    </>
  );
}
