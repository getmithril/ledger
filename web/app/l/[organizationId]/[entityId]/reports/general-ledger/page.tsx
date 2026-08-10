"use client";

import { useState } from "react";
import Link from "next/link";
import { useOrganization, useEntityId, useLedger, qs } from "@/lib/ledger/client";
import { api, href } from "@/lib/ledger/paths";
import type { Account, GeneralLedger, Page as PageEnvelope } from "@/lib/ledger/types";
import { day, money } from "@/lib/ledger/format";
import { Empty, Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { Table, TableSkeleton, Td, Th, Tr } from "@/components/ledger/Table";
import { FilterBar, PERIODS } from "@/components/ledger/FilterBar";

/**
 * Every posting, optionally down one account.
 *
 * PICKING AN ACCOUNT CHANGES WHAT THIS REPORT IS. Unfiltered it is a list of
 * movements; filtered to one account it becomes a reconcilable extract, with an
 * opening balance, a running balance down the rows, and a closing figure that
 * must equal the trial balance. Ledger only computes those three when an
 * account is named — a running balance over mixed accounts would be arithmetic
 * on unrelated things — so the column appears and disappears with the filter.
 *
 * The account list is fetched for the picker, and the picker is a `<select>`
 * rather than segments because a chart has hundreds of accounts. Every select
 * in this app is styled once in globals.css on the bare element, so there is
 * nothing to do here but render one.
 */
export default function GeneralLedgerPage() {
  const entityId = useEntityId();
  const organization = useOrganization();
  const [period, setPeriod] = useState<string | undefined>("this_month");
  const [account, setAccount] = useState<string>("");

  const accounts = useLedger<PageEnvelope<Account>>(
    entityId ? api(entityId, `/accounts${qs({ limit: 500 })}`) : null,
  );
  const result = useLedger<GeneralLedger>(
    entityId
      ? // No `limit` — this endpoint does not take one, and Ledger rejects a
        // query parameter it does not recognise rather than ignoring it. The
        // period is what bounds the result set here.
        api(entityId, `/reports/general-ledger${qs({ period, account: account || undefined })}`)
      : null,
  );
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;

  return (
    <Page
      title="General ledger"
      icon={SECTION_ICONS.generalLedger}
      description={
        result.data
          ? `${result.data.period.label} · ${result.data.totals.count} lines · ${result.data.currency}`
          : undefined
      }
      width="full"
      actions={<FilterBar options={PERIODS} value={period} onChange={setPeriod} label="Period" />}
    >
      <div className="mb-4 max-w-[420px]">
        <label className="block">
          <span className="eyebrow">Account</span>
          <select
            className="mt-1.5 w-full"
            value={account}
            onChange={(e) => setAccount(e.target.value)}
          >
            <option value="">All accounts</option>
            {(accounts.data?.data ?? [])
              .slice()
              .sort((a, b) => a.code.localeCompare(b.code))
              .map((a) => (
                // Addressed by CODE rather than id, because Ledger resolves
                // either and a code is what the reader would type themselves.
                <option key={a.id} value={a.code}>
                  {a.code} — {a.name}
                </option>
              ))}
          </select>
        </label>
      </div>

      <Loaded result={result} skeleton={<TableSkeleton cols={6} rows={12} />}>
        {(report) =>
          report.rows.length === 0 ? (
            <Empty
              title="Nothing posted in this period"
              hint="Widen the period, or clear the account filter."
            />
          ) : (
            <Table
              head={
                <>
                  <Th width={110}>Date</Th>
                  <Th width={130}>Entry</Th>
                  {!report.account && <Th width={200}>Account</Th>}
                  <Th>Description</Th>
                  <Th num width={130}>
                    Debit
                  </Th>
                  <Th num width={130}>
                    Credit
                  </Th>
                  {report.account && (
                    <Th num width={150}>
                      Balance
                    </Th>
                  )}
                </>
              }
            >
              {report.account && report.opening_balance !== undefined && (
                <Tr>
                  <Td colSpan={4} muted>
                    Opening balance
                  </Td>
                  <Td num muted>
                    {money(report.opening_balance, report.currency)}
                  </Td>
                </Tr>
              )}

              {report.rows.map((row, i) => (
                <Tr key={`${row.journal_entry_id}-${i}`} index={i}>
                  <Td>{day(row.date)}</Td>
                  <Td mono>
                    {scope ? (
                      <Link
                        href={href(scope, `/journal/${row.journal_entry_id}`)}
                        className="link underline underline-offset-2"
                      >
                        {row.journal_entry_id}
                      </Link>
                    ) : (
                      row.journal_entry_id
                    )}
                  </Td>
                  {!report.account && (
                    <Td muted>
                      <span className="font-mono text-[11.5px] mr-1.5">{row.account_code}</span>
                      {row.account_name}
                    </Td>
                  )}
                  <Td muted title={row.description}>
                    <span className="block max-w-[300px] truncate">{row.description ?? "—"}</span>
                    {/* A line booked in another currency states the transaction
                        amount too. The debit/credit columns are always in the
                        entity's functional currency, and without this the two
                        figures look like a mistake. */}
                    {row.transaction_currency && (
                      <span className="block text-[11px] text-[var(--steel)]">
                        {money(row.transaction_amount ?? 0, row.transaction_currency)}{" "}
                        {row.transaction_currency}
                      </span>
                    )}
                  </Td>
                  <Td num>{row.debit ? money(row.debit, report.currency) : ""}</Td>
                  <Td num>{row.credit ? money(row.credit, report.currency) : ""}</Td>
                  {report.account && (
                    <Td num muted>
                      {row.running_balance === undefined
                        ? ""
                        : money(row.running_balance, report.currency)}
                    </Td>
                  )}
                </Tr>
              ))}

              <Tr total>
                <Td colSpan={report.account ? 3 : 4}>
                  {report.account ? `${report.account.code} ${report.account.name}` : "Totals"}
                </Td>
                <Td num>{money(report.totals.debit, report.currency)}</Td>
                <Td num>{money(report.totals.credit, report.currency)}</Td>
                {report.account && (
                  <Td num>
                    {report.closing_balance === undefined
                      ? ""
                      : money(report.closing_balance, report.currency)}
                  </Td>
                )}
              </Tr>
            </Table>
          )
        }
      </Loaded>
    </Page>
  );
}
