"use client";

// Invoices and bills, drawn once.
//
// They are the same document seen from two sides — one creates a receivable and
// output tax, the other a payable and input tax — and Ledger implements them
// that way for a reason: it is what guarantees a sales invoice and a purchase
// invoice can never disagree about how tax is computed. A UI that draws them as
// two screens re-introduces exactly the drift the API design removed, one
// column at a time.
//
// The only real differences on the wire are the party's field name (`customer`
// vs `vendor`) and what "overdue" means to the reader, so those are the only
// two things this component takes.

import { useState } from "react";
import { useOrganization, useEntityId, useLedger, qs } from "@/lib/ledger/client";
import { api, href } from "@/lib/ledger/paths";
import type { Page as PageEnvelope, TradeDocument } from "@/lib/ledger/types";
import { day, money, overdueBy, today } from "@/lib/ledger/format";
import { Empty, Page } from "@/components/shell/Page";
import type { PhosphorIcon } from "@/components/shell/sections";
import { Loaded } from "./Loaded";
import { OverdueChip, StatusChip } from "./Status";
import { RowLink, Table, TableSkeleton, Td, Th, Tr } from "./Table";
import { FilterBar, type FilterOption } from "./FilterBar";

/** The document list's summary block, which only these two endpoints return. */
type TradeList = PageEnvelope<TradeDocument> & {
  summary?: { count: number; total_outstanding: number; currency?: string };
};

const FILTERS: FilterOption[] = [
  { value: undefined, label: "All" },
  // `unpaid` and `overdue` are Ledger's own query flags, not a client-side
  // filter over the page — which matters, because filtering here would only
  // ever search the fifty rows already fetched and quietly lie about the rest.
  { value: "unpaid", label: "Unpaid" },
  { value: "overdue", label: "Overdue" },
  { value: "draft", label: "Drafts" },
  { value: "void", label: "Void" },
];

export function TradeDocuments({
  kind,
  title,
  icon,
  partyHeading,
  emptyHint,
}: {
  kind: "invoices" | "bills";
  title: string;
  icon: PhosphorIcon;
  partyHeading: string;
  emptyHint: string;
}) {
  const entityId = useEntityId();
  const organization = useOrganization();
  const [filter, setFilter] = useState<string | undefined>(undefined);

  // The three filters are not the same KIND of parameter — two are booleans
  // Ledger evaluates itself, one is a status match — so the mapping is explicit
  // rather than `{ [filter]: true }`, which would send `?draft=true` and get a
  // 400 telling us the field does not exist.
  const query = qs({
    limit: 100,
    unpaid: filter === "unpaid" ? "true" : undefined,
    overdue: filter === "overdue" ? "true" : undefined,
    status: filter === "draft" ? "draft" : filter === "void" ? "void" : undefined,
  });

  const result = useLedger<TradeList>(entityId ? api(entityId, `/${kind}${query}`) : null);
  const now = today();
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;

  return (
    <Page
      title={title}
      icon={icon}
      description={
        result.data?.summary
          ? `${result.data.summary.count} in total · ${money(
              result.data.summary.total_outstanding,
              result.data.summary.currency ?? "",
            )} outstanding`
          : undefined
      }
      actions={<FilterBar options={FILTERS} value={filter} onChange={setFilter} />}
    >
      <Loaded result={result} skeleton={<TableSkeleton cols={5} />}>
        {(data) =>
          data.data.length === 0 ? (
            <Empty
              title={filter ? "Nothing matches that filter" : `No ${kind} yet`}
              hint={filter ? "Clear the filter to see everything." : emptyHint}
            />
          ) : (
            <Table
              head={
                <>
                  <Th width={110}>Number</Th>
                  <Th>{partyHeading}</Th>
                  <Th width={110}>Issued</Th>
                  <Th width={110}>Due</Th>
                  <Th num width={130}>
                    Total
                  </Th>
                  <Th num width={130}>
                    Outstanding
                  </Th>
                  <Th width={150} />
                </>
              }
              footer={
                data.page.has_more ? (
                  // Honest rather than silent. A list that stops at 100 rows
                  // without saying so reads as "that is all of them", and on a
                  // ledger that is the kind of wrong that costs somebody an
                  // afternoon.
                  <span className="subtle">
                    Showing the first {data.data.length}. Narrow it with a filter to see the rest.
                  </span>
                ) : undefined
              }
            >
              {data.data.map((doc, i) => {
                const party = doc.customer ?? doc.vendor;
                const late =
                  doc.amount_due > 0 && doc.status !== "void" && doc.status !== "draft"
                    ? overdueBy(doc.due_date, now)
                    : 0;
                return (
                  <Tr key={doc.id} index={i} href={scope ? href(scope, `/${kind}/${doc.id}`) : undefined}>
                    <Td mono>
                      {scope ? (
                        <RowLink href={href(scope, `/${kind}/${doc.id}`)}>{doc.number}</RowLink>
                      ) : (
                        doc.number
                      )}
                    </Td>
                    <Td>{party?.name ?? "—"}</Td>
                    <Td muted>{day(doc.issue_date)}</Td>
                    <Td muted>{day(doc.due_date)}</Td>
                    <Td num>{money(doc.total, doc.currency)}</Td>
                    <Td num>
                      {/* Zero outstanding is a dash rather than "0.00": on a
                          settled row the figure is not information, and forty
                          zeroes down a column bury the four that are not. */}
                      {doc.amount_due === 0 ? (
                        <span className="text-[var(--steel)]">—</span>
                      ) : (
                        money(doc.amount_due, doc.currency)
                      )}
                    </Td>
                    <Td>
                      <span className="flex items-center gap-1.5 justify-end">
                        <OverdueChip days={late} />
                        <StatusChip status={doc.status} />
                      </span>
                    </Td>
                  </Tr>
                );
              })}
            </Table>
          )
        }
      </Loaded>
    </Page>
  );
}
