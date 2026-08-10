"use client";

import { useState } from "react";
import { useEntityId, useLedger, qs } from "@/lib/ledger/client";
import { api } from "@/lib/ledger/paths";
import type { TrialBalance } from "@/lib/ledger/types";
import { day, humanize, money } from "@/lib/ledger/format";
import { Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { BalanceCheck } from "@/components/ledger/BalanceCheck";
import { Table, TableSkeleton, Td, Th, Tr } from "@/components/ledger/Table";
import { FilterBar, PERIODS } from "@/components/ledger/FilterBar";

/**
 * Every account with a balance, in debits and credits.
 *
 * The report accountants check the others against, which is why it is the one
 * page in the app that shows both columns rather than a signed figure: the
 * whole exercise is confirming that one total equals the other.
 *
 * Cumulative to the end of the chosen period, not a movement over it — a trial
 * balance is a position. The period control therefore means "as at the end
 * of", the same as on the balance sheet.
 */
export default function TrialBalancePage() {
  const entityId = useEntityId();
  const [period, setPeriod] = useState<string | undefined>("ytd");

  const result = useLedger<TrialBalance>(
    entityId ? api(entityId, `/reports/trial-balance${qs({ period })}`) : null,
  );

  return (
    <Page
      title="Trial balance"
      icon={SECTION_ICONS.trialBalance}
      description={
        result.data ? `As at ${day(result.data.as_of)} · ${result.data.currency}` : undefined
      }
      width="full"
      actions={<FilterBar options={PERIODS} value={period} onChange={setPeriod} label="Period" />}
    >
      <Loaded result={result} skeleton={<TableSkeleton cols={4} rows={10} />}>
        {(report) => (
          <div className="flex flex-col gap-4">
            <Table
              head={
                <>
                  <Th width={90}>Code</Th>
                  <Th>Account</Th>
                  <Th width={120}>Type</Th>
                  <Th num width={150}>
                    Debit
                  </Th>
                  <Th num width={150}>
                    Credit
                  </Th>
                </>
              }
            >
              {report.rows.map((row, i) => (
                <Tr key={row.account_code} index={i}>
                  <Td mono>{row.account_code}</Td>
                  <Td>{row.account_name}</Td>
                  <Td muted>{humanize(row.type)}</Td>
                  {/* An empty cell rather than a zero. Every row has a figure in
                      exactly one of these two columns, and forty zeroes down the
                      other is what makes a trial balance unreadable on paper. */}
                  <Td num>{row.debit ? money(row.debit, report.currency) : ""}</Td>
                  <Td num>{row.credit ? money(row.credit, report.currency) : ""}</Td>
                </Tr>
              ))}
              <Tr total>
                <Td colSpan={3}>Totals</Td>
                <Td num>{money(report.totals.debit, report.currency)}</Td>
                <Td num>{money(report.totals.credit, report.currency)}</Td>
              </Tr>
            </Table>

            <BalanceCheck
              balanced={report.totals.balanced}
              detail={
                report.totals.balanced
                  ? `Debits and credits both total ${money(report.totals.debit, report.currency)}.`
                  : `Debits exceed credits by ${money(report.totals.difference, report.currency)}.`
              }
            />
          </div>
        )}
      </Loaded>
    </Page>
  );
}
