"use client";

import { Suspense, useState, type ReactNode } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useOrganization, useEntityId, useLedger, qs } from "@/lib/ledger/client";
import { api, href } from "@/lib/ledger/paths";
import type { Account, GeneralLedger, Page as PageEnvelope } from "@/lib/ledger/types";
import { day, money } from "@/lib/ledger/format";
import { Empty, Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { Table, TableSkeleton, Td, Th, Tr } from "@/components/ledger/Table";
import { FilterBar, PERIODS } from "@/components/ledger/FilterBar";
import {
  DimensionFilter,
  DimensionTags,
  describeDimensionFilter,
  useDimensionAxes,
} from "@/components/ledger/Dimensions";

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
 *
 * THE DIMENSION FILTER IS ALSO A DESTINATION, which is why this screen reads
 * the address. `cost_center:__unallocated` over an exact window is the answer
 * to "which lines did nobody tag", and the dimensional P&L links straight to
 * it — a filter that only existed in local state could not be linked to.
 */
export default function GeneralLedgerPage() {
  return (
    <Suspense fallback={<Frame>{null}</Frame>}>
      <Report />
    </Suspense>
  );
}

function Frame({ children, description }: { children: ReactNode; description?: ReactNode }) {
  return (
    <Page
      title="General ledger"
      icon={SECTION_ICONS.generalLedger}
      description={description}
      width="full"
    >
      {children}
    </Page>
  );
}

function Report() {
  const entityId = useEntityId();
  const organization = useOrganization();
  const params = useSearchParams();

  // An exact window, when something linked here with one. `period` expressions
  // do not round-trip — "2025 YTD" is a label, not an expression Ledger parses
  // — so a caller that means "this report's period" sends its two dates.
  const linked = params.get("from") && params.get("to")
    ? { from: params.get("from")!, to: params.get("to")! }
    : null;

  const [range, setRange] = useState<{ from: string; to: string } | null>(linked);
  const [period, setPeriod] = useState<string | undefined>(linked ? undefined : "this_month");
  const [account, setAccount] = useState<string>("");
  const [dimension, setDimension] = useState<string | undefined>(
    params.get("dimension") ?? undefined,
  );

  const accounts = useLedger<PageEnvelope<Account>>(
    entityId ? api(entityId, `/accounts${qs({ limit: 500 })}`) : null,
  );
  const axes = useDimensionAxes();
  const result = useLedger<GeneralLedger>(
    entityId
      ? // No `limit` — this endpoint does not take one, and Ledger rejects a
        // query parameter it does not recognise rather than ignoring it. The
        // period is what bounds the result set here.
        api(
          entityId,
          `/reports/general-ledger${qs({
            period: range ? undefined : period,
            from: range?.from,
            to: range?.to,
            account: account || undefined,
            dimension,
          })}`,
        )
      : null,
  );
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;
  const slice = describeDimensionFilter(dimension, axes.data);

  return (
    <Page
      title="General ledger"
      icon={SECTION_ICONS.generalLedger}
      description={
        result.data
          ? `${result.data.period.label} · ${result.data.totals.count} lines · ${result.data.currency}${
              slice ? ` · ${slice}` : ""
            }`
          : undefined
      }
      width="full"
      actions={
        <FilterBar
          options={PERIODS}
          value={range ? undefined : period}
          onChange={(v) => {
            // Choosing a period drops the linked window: two ways of saying
            // when, both applied, is a report nobody can read the date off.
            setRange(null);
            setPeriod(v);
          }}
          label="Period"
        />
      }
    >
      <div className="mb-4 grid gap-3 grid-cols-1 sm:grid-cols-2 max-w-[860px]">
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

        <DimensionFilter value={dimension} onChange={setDimension} />
      </div>

      <Loaded result={result} skeleton={<TableSkeleton cols={6} rows={12} />}>
        {(report) =>
          report.rows.length === 0 ? (
            <Empty
              title="Nothing posted in this period"
              hint={
                dimension
                  ? "Widen the period, or clear the account and dimension filters."
                  : "Widen the period, or clear the account filter."
              }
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
                    {/* What the line was tagged with. Shown even when the report
                        is filtered to one value, because a line usually carries
                        more than one axis and the others are the context. */}
                    <DimensionTags dimensions={row.dimensions} />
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
