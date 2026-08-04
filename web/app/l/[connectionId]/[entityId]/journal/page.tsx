"use client";

import { useState } from "react";
import { useConnection, useEntityId, useLedger, qs } from "@/lib/ledger/client";
import { api, href } from "@/lib/ledger/paths";
import type { JournalEntry, Page as PageEnvelope } from "@/lib/ledger/types";
import { day, humanize, money } from "@/lib/ledger/format";
import { Empty, Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { StatusChip } from "@/components/ledger/Status";
import { RowLink, Table, TableSkeleton, Td, Th, Tr } from "@/components/ledger/Table";
import { FilterBar, PERIODS } from "@/components/ledger/FilterBar";

type JournalList = PageEnvelope<JournalEntry> & {
  range: { from: string; to: string; label: string };
};

/**
 * Every entry that hit the ledger, in date order.
 *
 * This is the screen that makes the rest of the app checkable. Reports are
 * computed from journal lines only — never from the documents that produced
 * them — so when a balance sheet says something surprising, this is where the
 * surprise actually is.
 *
 * `expand=false` is sent deliberately: the list needs each entry's total and
 * source, not its lines, and expanding a hundred entries fetches thousands of
 * rows to render none of them. The lines are one click away on the entry.
 */
export default function JournalPage() {
  const entityId = useEntityId();
  const connection = useConnection();
  const [period, setPeriod] = useState<string | undefined>("this_month");

  const result = useLedger<JournalList>(
    entityId
      ? api(entityId, `/journal-entries${qs({ period, limit: 100, expand: "false" })}`)
      : null,
  );
  const scope = connection && entityId ? { connectionId: connection._id, entityId } : null;

  return (
    <Page
      title="Journal"
      icon={SECTION_ICONS.journal}
      description={result.data?.range.label}
      actions={<FilterBar options={PERIODS} value={period} onChange={setPeriod} label="Period" />}
    >
      <Loaded result={result} skeleton={<TableSkeleton cols={5} />}>
        {(data) =>
          data.data.length === 0 ? (
            <Empty
              title="Nothing posted in this period"
              hint="Every invoice, bill, payment and expense posts an entry here. Try a wider period."
            />
          ) : (
            <Table
              head={
                <>
                  <Th width={110}>Date</Th>
                  <Th width={130}>Entry</Th>
                  <Th>Memo</Th>
                  <Th width={120}>Source</Th>
                  <Th num width={130}>
                    Total
                  </Th>
                  <Th width={80} />
                </>
              }
            >
              {data.data.map((entry, i) => (
                <Tr
                  key={entry.id}
                  index={i}
                  href={scope ? href(scope, `/journal/${entry.id}`) : undefined}
                >
                  <Td>{day(entry.date)}</Td>
                  <Td mono>
                    {scope ? (
                      <RowLink href={href(scope, `/journal/${entry.id}`)}>{entry.id}</RowLink>
                    ) : (
                      entry.id
                    )}
                  </Td>
                  <Td muted title={entry.memo}>
                    <span className="block max-w-[320px] truncate">{entry.memo ?? "—"}</span>
                  </Td>
                  <Td muted>{humanize(entry.source.type)}</Td>
                  <Td num>{money(entry.total, entry.currency)}</Td>
                  <Td>
                    <span className="flex justify-end">
                      {/* Only `void` is worth a pill. Nearly every row is
                          `posted`, and a column of identical green chips is a
                          column that has stopped saying anything. */}
                      {entry.status === "void" && <StatusChip status={entry.status} />}
                    </span>
                  </Td>
                </Tr>
              ))}
            </Table>
          )
        }
      </Loaded>
    </Page>
  );
}
