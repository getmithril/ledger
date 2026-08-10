"use client";

import { use } from "react";
import Link from "next/link";
import { useOrganization, useEntityId, useLedger } from "@/lib/ledger/client";
import { api, href } from "@/lib/ledger/paths";
import type { JournalEntry } from "@/lib/ledger/types";
import { day, humanize, instant } from "@/lib/ledger/format";
import { Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { StatusChip } from "@/components/ledger/Status";
import { TableSkeleton } from "@/components/ledger/Table";
import { BackLink, Fact, Facts, PostedEntry } from "@/components/ledger/DocumentDetail";

/**
 * One entry, in full.
 *
 * The `source` is a link wherever it points at something this app can open —
 * an entry did not appear from nowhere, and "which invoice caused this" is the
 * question that brings people here. A source type with no screen (an opening
 * balance, a manual entry) shows as plain text rather than a dead link.
 */
const SOURCE_ROUTES: Record<string, string> = {
  invoice: "invoices",
  bill: "bills",
  payment: "payments",
  expense: "expenses",
};

export default function JournalEntryPage({ params }: { params: Promise<{ entryId: string }> }) {
  const { entryId } = use(params);
  const entityId = useEntityId();
  const organization = useOrganization();
  const result = useLedger<JournalEntry>(
    entityId ? api(entityId, `/journal-entries/${entryId}`) : null,
  );
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;

  const sourceRoute = result.data ? SOURCE_ROUTES[result.data.source.type] : undefined;

  return (
    <Page
      title={result.data?.id ?? "…"}
      icon={SECTION_ICONS.journal}
      description={result.data ? `${day(result.data.date)} · ${result.data.period}` : undefined}
      actions={result.data && <StatusChip status={result.data.status} />}
    >
      {scope && <BackLink href={href(scope, "/journal")}>All entries</BackLink>}

      <Loaded result={result} skeleton={<TableSkeleton cols={4} />}>
        {(entry) => (
          <div className="flex flex-col gap-6">
            <Facts>
              <Fact label="Date">{day(entry.date)}</Fact>
              <Fact label="Period">{entry.period}</Fact>
              <Fact label="Source">
                {sourceRoute && entry.source.id && scope ? (
                  <Link
                    href={href(scope, `/${sourceRoute}/${entry.source.id}`)}
                    className="link underline underline-offset-2"
                  >
                    {humanize(entry.source.type)} {entry.source.id}
                  </Link>
                ) : (
                  humanize(entry.source.type)
                )}
              </Fact>
              <Fact label="Posted">{instant(entry.posted_at ?? entry.created_at)}</Fact>
              {entry.created_by && <Fact label="By">{entry.created_by}</Fact>}
              {entry.memo && <Fact label="Memo">{entry.memo}</Fact>}
              {/* A reversal pair is the only way an entry is ever undone —
                  nothing in this ledger is edited in place — so both directions
                  are stated, and both are links. */}
              {entry.reversal_of && scope && (
                <Fact label="Reverses">
                  <Link
                    href={href(scope, `/journal/${entry.reversal_of}`)}
                    className="link underline underline-offset-2"
                  >
                    {entry.reversal_of}
                  </Link>
                </Fact>
              )}
              {entry.reversed_by && scope && (
                <Fact label="Reversed by">
                  <Link
                    href={href(scope, `/journal/${entry.reversed_by}`)}
                    className="link underline underline-offset-2"
                  >
                    {entry.reversed_by}
                  </Link>
                </Fact>
              )}
            </Facts>

            <section>
              <h2 className="eyebrow mb-2">Lines</h2>
              <PostedEntry entry={entry} />
            </section>
          </div>
        )}
      </Loaded>
    </Page>
  );
}
