"use client";

import { useState } from "react";
import { useOrganization, useEntityId, useLedger, useLedgerPages, qs } from "@/lib/ledger/client";
import { api } from "@/lib/ledger/paths";
import type { Account, JournalEntry, Page as PageEnvelope } from "@/lib/ledger/types";
import { count, money } from "@/lib/ledger/format";
import { Empty, Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { TableSkeleton } from "@/components/ledger/Table";
import { JournalTable, accountNames } from "@/components/ledger/JournalTable";
import { CurrencyFlag } from "@/components/ledger/CurrencyFlag";
import { FilterBar, PERIODS } from "@/components/ledger/FilterBar";

type JournalList = PageEnvelope<JournalEntry> & {
  range: { from: string; to: string; label: string };
};

/**
 * Every entry that hit the ledger, in date order — with its postings.
 *
 * This is the screen that makes the rest of the app checkable. Reports are
 * computed from journal lines only — never from the documents that produced
 * them — so when a balance sheet says something surprising, this is where the
 * surprise actually is. Which is exactly why the LINES are on this page: a
 * journal that shows only totals answers "how much" and leaves "into what"
 * behind a click, and nobody checks a month one entry at a time.
 *
 * So the list is fetched expanded, and the page is smaller in exchange — 50
 * entries rather than 100, because each one now carries its postings and a
 * heavier response is the price of a readable one. The chart of accounts comes
 * alongside it, once, to turn the codes in those postings into names.
 *
 * Which makes the page a slice, and a slice has to say so and be escapable:
 * `useLedgerPages` follows `page.next_cursor` on demand, so a period with 341
 * entries is 50 rows and a button rather than 50 rows and a wrong total.
 */
const PAGE = 50;

export default function JournalPage() {
  const entityId = useEntityId();
  const organization = useOrganization();
  const [period, setPeriod] = useState<string | undefined>("this_month");

  const result = useLedgerPages<JournalEntry, JournalList>(
    entityId ? api(entityId, `/journal-entries${qs({ period, limit: PAGE })}`) : null,
  );
  // Separate request on purpose: the chart is the same for every period, so it
  // is fetched once and served from cache while the entries refetch.
  const chart = useLedger<PageEnvelope<Account>>(
    entityId ? api(entityId, `/accounts${qs({ limit: 500 })}`) : null,
  );
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;

  return (
    <Page
      title="Journal"
      icon={SECTION_ICONS.journal}
      width="full"
      description={result.first?.range.label}
      actions={<FilterBar options={PERIODS} value={period} onChange={setPeriod} label="Period" />}
    >
      {/* The three states are resolved over the FIRST page — that is what
          "nothing yet" and "it failed" are about — while the table renders
          every page loaded since. */}
      <Loaded
        result={{
          data: result.first,
          error: result.error,
          loading: result.loading,
          reload: result.reload,
        }}
        skeleton={<TableSkeleton cols={6} />}
      >
        {() =>
          result.rows.length === 0 ? (
            <Empty
              title="Nothing posted in this period"
              hint="Every invoice, bill, payment and expense posts an entry here. Try a wider period."
            />
          ) : (
            <JournalTable
              entries={result.rows}
              scope={scope}
              accounts={accountNames(chart.data?.data)}
              footer={
                <Totals
                  entries={result.rows}
                  hasMore={result.hasMore}
                  loadingMore={result.loadingMore}
                  onMore={result.loadMore}
                />
              }
            />
          )
        }
      </Loaded>
    </Page>
  );
}

/**
 * What is loaded, and what it comes to, under the last row.
 *
 * The sum is only shown when every entry is in ONE currency. `total` is each
 * entry's figure in its own currency, and adding francs to euros because they
 * are both integers is the kind of number that gets believed. Void entries are
 * left out of it for the same reason they are greyed: they were undone.
 *
 * Every figure here is qualified while pages remain, because both of them are
 * about the rows in hand and neither is about the period. This footer used to
 * read `{n} entries` and then, on `has_more`, ` of {page.count}` — but
 * `page.count` is the size of the page it arrived in, so a truncated list
 * announced itself as "50 entries of 50": complete, at the exact moment it was
 * not. It is the lie the old comment here promised to prevent, told in the line
 * meant to prevent it. The count now says "so far", the total says "posted so
 * far", and the button next to them is how the reader gets the rest.
 */
function Totals({
  entries,
  hasMore,
  loadingMore,
  onMore,
}: {
  entries: JournalEntry[];
  hasMore: boolean;
  loadingMore: boolean;
  onMore: () => void;
}) {
  const live = entries.filter((e) => e.status !== "void");
  const currencies = new Set(live.map((e) => e.currency));
  const one = currencies.size === 1 ? [...currencies][0] : undefined;
  const sum = one ? live.reduce((a, e) => a + e.total, 0) : undefined;

  return (
    <>
      <span className="subtle">
        {count(entries.length, "entry", "entries")}
        {hasMore && " so far"}
      </span>
      {hasMore && (
        <button
          type="button"
          onClick={onMore}
          disabled={loadingMore}
          className="btn-ghost inline-flex items-center h-7 px-2.5 ml-2 rounded-lg text-[12.5px] font-medium cursor-pointer disabled:opacity-50 disabled:cursor-default"
        >
          {loadingMore ? "Loading…" : `Show ${PAGE} more`}
        </button>
      )}
      {sum !== undefined && one && (
        <span className="ml-auto flex items-center gap-2 text-[13px] tabular-nums">
          <span className="eyebrow">{hasMore ? "Posted so far" : "Posted"}</span>
          <span className="font-medium">{money(sum, one)}</span>
          <CurrencyFlag code={one} size={13} />
        </span>
      )}
    </>
  );
}
