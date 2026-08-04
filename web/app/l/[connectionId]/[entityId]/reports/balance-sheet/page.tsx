"use client";

import { useState } from "react";
import { useEntityId, useLedger, qs } from "@/lib/ledger/client";
import { api } from "@/lib/ledger/paths";
import type { BalanceSheet } from "@/lib/ledger/types";
import { day, money } from "@/lib/ledger/format";
import { Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { Statement } from "@/components/ledger/Statement";
import { TableSkeleton } from "@/components/ledger/Table";
import { FilterBar, PERIODS } from "@/components/ledger/FilterBar";
import { BalanceCheck } from "@/components/ledger/BalanceCheck";

/**
 * What the entity owns and owes, at a date.
 *
 * A period filter on a report that is `as_of` a single day looks odd until you
 * know Ledger resolves a period expression to its END date — so "Quarter" here
 * means "as at the last day of this quarter", which is exactly how a balance
 * sheet is asked for in practice.
 *
 * The equity section carries a synthetic line for the period's result, because
 * Ledger rolls the P&L into equity rather than requiring a year-end closing
 * entry to have been posted. That is what makes assets = liabilities + equity
 * hold on any day of the year, and it is why the check below is meaningful
 * rather than decorative.
 */
export default function BalanceSheetPage() {
  const entityId = useEntityId();
  const [period, setPeriod] = useState<string | undefined>("ytd");

  const result = useLedger<BalanceSheet>(
    entityId ? api(entityId, `/reports/balance-sheet${qs({ period })}`) : null,
  );

  return (
    <Page
      title={result.data?.title ?? "Balance sheet"}
      icon={SECTION_ICONS.balanceSheet}
      description={
        result.data ? `As at ${day(result.data.as_of)} · ${result.data.currency}` : undefined
      }
      actions={<FilterBar options={PERIODS} value={period} onChange={setPeriod} label="Period" />}
    >
      <Loaded result={result} skeleton={<TableSkeleton cols={2} rows={8} />}>
        {(report) => (
          <div className="flex flex-col gap-4">
            <Statement sections={report.sections} currency={report.currency} />
            <BalanceCheck
              balanced={report.check.balanced}
              detail={
                report.check.balanced
                  ? `Assets ${money(report.check.assets, report.currency)} = liabilities and equity.`
                  : `Assets are out by ${money(report.check.difference, report.currency)}.`
              }
            />
          </div>
        )}
      </Loaded>
    </Page>
  );
}
