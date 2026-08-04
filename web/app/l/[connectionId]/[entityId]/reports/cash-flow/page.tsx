"use client";

import { useState } from "react";
import { useEntityId, useLedger, qs } from "@/lib/ledger/client";
import { api } from "@/lib/ledger/paths";
import type { CashFlow } from "@/lib/ledger/types";
import { money, signedMoney } from "@/lib/ledger/format";
import { Page, Stat } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { Table, TableSkeleton, Td, Th, Tr } from "@/components/ledger/Table";
import { FilterBar, PERIODS } from "@/components/ledger/FilterBar";

/**
 * Where the cash actually went.
 *
 * Signed figures throughout, unlike every other statement in the app. A cash
 * flow is entirely about direction — an unsigned "12,400" in the operating
 * section is the one number on this screen that could mean either thing — so
 * `signedMoney` is used deliberately here and nowhere else.
 *
 * Ledger computes this by the DIRECT method, from the cash movements
 * themselves, so each row is a real account that cash moved through rather than
 * a reconciling adjustment to profit. That is why the rows are readable at all;
 * an indirect statement would be six lines of add-backs.
 */
export default function CashFlowPage() {
  const entityId = useEntityId();
  const [period, setPeriod] = useState<string | undefined>("ytd");

  const result = useLedger<CashFlow>(
    entityId ? api(entityId, `/reports/cash-flow${qs({ period })}`) : null,
  );

  return (
    <Page
      title="Cash flow"
      icon={SECTION_ICONS.cashFlow}
      description={
        result.data ? `${result.data.period.label} · ${result.data.currency}` : undefined
      }
      actions={<FilterBar options={PERIODS} value={period} onChange={setPeriod} label="Period" />}
    >
      <Loaded result={result} skeleton={<TableSkeleton cols={2} rows={10} />}>
        {(report) => (
          <div className="flex flex-col gap-5">
            <div className="grid gap-3 grid-cols-1 sm:grid-cols-3">
              <Stat label="Opening cash" value={money(report.opening_cash, report.currency)} />
              <Stat
                label="Net movement"
                value={signedMoney(report.net_change, report.currency)}
                tone={report.net_change >= 0 ? "positive" : "negative"}
              />
              <Stat label="Closing cash" value={money(report.closing_cash, report.currency)} />
            </div>

            <Table
              head={
                <>
                  <Th>Line</Th>
                  <Th num width={170}>
                    {report.currency}
                  </Th>
                </>
              }
            >
              {report.sections.flatMap((section) => [
                <Tr key={section.key} section>
                  <Td colSpan={2}>{section.label}</Td>
                </Tr>,
                ...section.rows.map((row, i) => (
                  <Tr key={`${section.key}-${row.label}`} index={i}>
                    <Td>{row.label}</Td>
                    <Td num>{signedMoney(row.amount, report.currency)}</Td>
                  </Tr>
                )),
                <Tr key={`${section.key}-total`} total>
                  <Td>Net from {section.label.toLowerCase()}</Td>
                  <Td num>{signedMoney(section.total, report.currency)}</Td>
                </Tr>,
              ])}
            </Table>
          </div>
        )}
      </Loaded>
    </Page>
  );
}
