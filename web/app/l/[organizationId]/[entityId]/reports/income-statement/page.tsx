"use client";

import { useState } from "react";
import { useEntityId, useLedger, qs } from "@/lib/ledger/client";
import { api } from "@/lib/ledger/paths";
import type { IncomeStatement } from "@/lib/ledger/types";
import { humanize } from "@/lib/ledger/format";
import { Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { Statement } from "@/components/ledger/Statement";
import { TableSkeleton } from "@/components/ledger/Table";
import { FilterBar, PERIODS } from "@/components/ledger/FilterBar";
import {
  DimensionFilter,
  describeDimensionFilter,
  useDimensionAxes,
} from "@/components/ledger/Dimensions";

/**
 * Profit and loss for a period.
 *
 * The heading uses the JURISDICTION'S name for it — Ledger sends `title` from
 * the entity's pack, which is "Income statement" on a US entity and
 * "Erfolgsrechnung" on a Swiss one — because a Swiss accountant reading a
 * report labelled with the American term has to translate before they can trust
 * it. The nav row keeps the neutral English label; the document uses its own.
 */
export default function IncomeStatementPage() {
  const entityId = useEntityId();
  const [period, setPeriod] = useState<string | undefined>("ytd");
  const [dimension, setDimension] = useState<string | undefined>(undefined);

  const axes = useDimensionAxes();
  const result = useLedger<IncomeStatement>(
    entityId ? api(entityId, `/reports/income-statement${qs({ period, dimension })}`) : null,
  );
  const slice = describeDimensionFilter(dimension, axes.data);

  return (
    <Page
      title={result.data?.title ?? "Income statement"}
      icon={SECTION_ICONS.incomeStatement}
      description={
        result.data
          ? `${result.data.period.label} · ${humanize(result.data.basis)} basis · ${result.data.currency}${
              // Said in the description rather than only in the control,
              // because this is the line that gets read out of a screenshot —
              // and a P&L for one cost centre that does not say so is a P&L
              // somebody will take for the whole company.
              slice ? ` · ${slice}` : ""
            }`
          : undefined
      }
      actions={<FilterBar options={PERIODS} value={period} onChange={setPeriod} label="Period" />}
    >
      <div className="mb-4 max-w-[420px]">
        <DimensionFilter value={dimension} onChange={setDimension} />
      </div>

      <Loaded result={result} skeleton={<TableSkeleton cols={2} rows={9} />}>
        {(report) => (
          <Statement
            sections={report.sections}
            currency={report.currency}
            bottomLine={{ label: "Net profit", amount: report.net_profit }}
          />
        )}
      </Loaded>
    </Page>
  );
}
