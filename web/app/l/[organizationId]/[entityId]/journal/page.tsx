"use client";

import { useState } from "react";
import { useOrganization, useEntityId, useLedger, qs } from "@/lib/ledger/client";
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
 */
export default function JournalPage() {
  const entityId = useEntityId();
  const organization = useOrganization();
  const [period, setPeriod] = useState<string | undefined>("this_month");

  const result = useLedger<JournalList>(
    entityId ? api(entityId, `/journal-entries${qs({ period, limit: 50 })}`) : null,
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
      description={result.data?.range.label}
      actions={<FilterBar options={PERIODS} value={period} onChange={setPeriod} label="Period" />}
    >
      <Loaded result={result} skeleton={<TableSkeleton cols={6} />}>
        {(data) =>
          data.data.length === 0 ? (
            <Empty
              title="Nothing posted in this period"
              hint="Every invoice, bill, payment and expense posts an entry here. Try a wider period."
            />
          ) : (
            <JournalTable
              entries={data.data}
              scope={scope}
              accounts={accountNames(chart.data?.data)}
              footer={<Totals data={data} />}
            />
          )
        }
      </Loaded>
    </Page>
  );
}

/**
 * What the period comes to, under the last row.
 *
 * The sum is only shown when every entry is in ONE currency. `total` is each
 * entry's figure in its own currency, and adding francs to euros because they
 * are both integers is the kind of number that gets believed. Void entries are
 * left out of it for the same reason they are greyed: they were undone.
 *
 * `has_more` is stated rather than hidden. A footer that says "50 entries" over
 * a period that had 300 is a lie the reader has no way to catch.
 */
function Totals({ data }: { data: JournalList }) {
  const live = data.data.filter((e) => e.status !== "void");
  const currencies = new Set(live.map((e) => e.currency));
  const one = currencies.size === 1 ? [...currencies][0] : undefined;
  const sum = one ? live.reduce((a, e) => a + e.total, 0) : undefined;

  return (
    <>
      <span className="subtle">
        {count(data.data.length, "entry", "entries")}
        {data.page.has_more && ` of ${data.page.count}`}
      </span>
      {sum !== undefined && one && (
        <span className="ml-auto flex items-center gap-2 text-[13px] tabular-nums">
          <span className="eyebrow">Posted</span>
          <span className="font-medium">{money(sum, one)}</span>
          <CurrencyFlag code={one} size={13} />
        </span>
      )}
    </>
  );
}
