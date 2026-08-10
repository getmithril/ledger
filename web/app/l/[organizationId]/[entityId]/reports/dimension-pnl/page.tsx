"use client";

// The income statement, split into a column per cost centre.
//
// THE UNALLOCATED COLUMN IS WHY THIS REPORT CAN BE TRUSTED. Every income and
// expense line lands in exactly one column — its value on the axis, or
// Unallocated if it carries none — so the columns add up to the entity's own
// result and this report reconciles to the plain P&L for the same period. A
// dimensional report that quietly dropped untagged movement would look tidier
// and would be a lie, because the untagged lines are precisely the ones
// somebody has to go and fix.
//
// So the screen states the allocated share above the table and links to the
// untagged lines themselves. Ledger writes that link's query for you; this page
// puts it on a button.

import { Suspense, useState, type ReactNode } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowSquareOut } from "@phosphor-icons/react";
import { useOrganization, useEntityId, useLedger, qs } from "@/lib/ledger/client";
import { api, href } from "@/lib/ledger/paths";
import type { DimensionPnl } from "@/lib/ledger/types";
import { money, signedMoney } from "@/lib/ledger/format";
import { Empty, Page, Stat } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { Table, TableSkeleton, Td, Th, Tr } from "@/components/ledger/Table";
import { FilterBar, PERIODS } from "@/components/ledger/FilterBar";
import { UNALLOCATED, useDimensionAxes } from "@/components/ledger/Dimensions";

export default function DimensionPnlPage() {
  // `useSearchParams` needs a boundary above it, and the axis genuinely belongs
  // in the address: the dimension's own page links here, and a report somebody
  // sends a colleague has to arrive on the same axis they were looking at.
  return (
    <Suspense fallback={<Frame>{null}</Frame>}>
      <Report />
    </Suspense>
  );
}

function Frame({ children, description }: { children: ReactNode; description?: string }) {
  return (
    <Page
      title="P&L by dimension"
      icon={SECTION_ICONS.dimensionPnl}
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
  const requested = useSearchParams().get("axis");

  const [period, setPeriod] = useState<string | undefined>("ytd");
  const [chosen, setChosen] = useState<string | undefined>(undefined);

  const axes = useDimensionAxes();
  const available = (axes.data?.data ?? []).filter((a) => a.is_active);
  // The address wins, then whatever was picked, then the first axis defined —
  // which is the only one on most entities, and asking somebody to choose from
  // a list of one is a click that says nothing.
  const axis = chosen ?? requested ?? available[0]?.key;

  const result = useLedger<DimensionPnl>(
    entityId && axis ? api(entityId, `/reports/dimension-pnl${qs({ axis, period })}`) : null,
  );
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;

  if (axes.data && available.length === 0) {
    return (
      <Frame>
        <Empty
          title="No dimensions defined"
          hint="This report splits the P&L by an axis — cost centre, project, department. Define one under Records to use it."
          action={
            scope ? (
              <Link
                href={href(scope, "/dimensions")}
                className="btn-ghost inline-flex items-center h-8 px-3 rounded-lg text-[13px] font-medium no-underline"
              >
                Define a dimension
              </Link>
            ) : undefined
          }
        />
      </Frame>
    );
  }

  return (
    <Page
      title="P&L by dimension"
      icon={SECTION_ICONS.dimensionPnl}
      description={
        result.data
          ? `${result.data.axis.name} · ${result.data.period.label} · ${result.data.currency}`
          : undefined
      }
      width="full"
      actions={<FilterBar options={PERIODS} value={period} onChange={setPeriod} label="Period" />}
    >
      {available.length > 1 && (
        <div className="mb-4 max-w-[420px]">
          <label className="block">
            <span className="eyebrow">Dimension</span>
            <select
              className="mt-1.5 w-full"
              value={axis ?? ""}
              onChange={(e) => setChosen(e.target.value)}
            >
              {available.map((a) => (
                <option key={a.key} value={a.key}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      <Loaded result={result} skeleton={<TableSkeleton cols={5} rows={10} />}>
        {(report) =>
          report.columns.length === 0 ? (
            <Empty
              title="Nothing posted in this period"
              hint="Widen the period, or check that income and expense lines carry this dimension."
            />
          ) : (
            <div className="flex flex-col gap-4">
              <Allocation report={report} scope={scope} />
              <Matrix report={report} />
            </div>
          )
        }
      </Loaded>
    </Page>
  );
}

/**
 * How much of the period was actually tagged, and where to go about the rest.
 *
 * Two figures rather than one: the share allocated says whether the table
 * below can be relied on, and the unallocated result says what it is worth in
 * money. A report that is 60% allocated is not a report; it is a prompt to go
 * and tag the other 40%, which is what the link does.
 */
function Allocation({
  report,
  scope,
}: {
  report: DimensionPnl;
  scope: { organizationId: string; entityId: string } | null;
}) {
  const untagged = report.columns.some((c) => c.unallocated);
  return (
    <div className="grid gap-3 grid-cols-1 sm:grid-cols-3">
      <Stat
        label="Net result"
        value={money(report.totals.entity_net, report.currency)}
        sub={`${report.currency} · equals the income statement for this period`}
        tone={report.totals.entity_net < 0 ? "negative" : "default"}
      />
      <Stat
        label="Allocated"
        value={
          report.allocation.percent_allocated === null
            ? "—"
            : `${report.allocation.percent_allocated}%`
        }
        sub={`of movement carries a ${report.axis.name.toLowerCase()}`}
        tone={
          report.allocation.percent_allocated !== null && report.allocation.percent_allocated < 90
            ? "warn"
            : "positive"
        }
      />
      <Stat
        label="Unallocated"
        value={signedMoney(report.allocation.unallocated_net, report.currency)}
        sub={
          untagged && scope ? (
            <Link
              // The two DATES rather than the period label: "2025 YTD" is
              // something Ledger writes, not something it parses back, so a
              // link built from the label would silently land on a different
              // window than the figure beside it.
              href={href(
                scope,
                `/reports/general-ledger?${new URLSearchParams({
                  from: report.period.from,
                  to: report.period.to,
                  dimension: `${report.axis.key}:${UNALLOCATED}`,
                })}`,
              )}
              className="link inline-flex items-center gap-1 underline underline-offset-2"
            >
              Show the untagged lines
              <ArrowSquareOut className="w-3 h-3" />
            </Link>
          ) : (
            "Every line carries one"
          )
        }
        tone={report.allocation.unallocated_net === 0 ? "default" : "warn"}
      />
    </div>
  );
}

/**
 * The grid itself: accounts down, values across.
 *
 * Revenue first and expenses under it, in the order an income statement is
 * read, rather than in the API's own sort — which is alphabetical by type and
 * therefore puts expenses first. The three totals rows are the whole reason
 * somebody opens this: the per-column net is the number a cost-centre owner is
 * asked about.
 *
 * Wide by nature — one column per value — so the table scrolls inside its own
 * panel and the first column stays where the account names are.
 */
function Matrix({ report }: { report: DimensionPnl }) {
  const columns = report.columns;
  const income = report.rows.filter((r) => r.type === "income");
  const expenses = report.rows.filter((r) => r.type === "expense");
  const money_ = (amount: number) => money(amount, report.currency);

  // The account column takes what it needs; every figure column is the same
  // width, so a row of amounts reads as one comb rather than as columns that
  // happen to sit near each other.
  const cols = [260, ...columns.map(() => 130), 140];

  return (
    <Table
      sticky
      cols={cols}
      head={
        <>
          <Th>Account</Th>
          {columns.map((column) => (
            <Th key={column.code} num>
              <span className="block truncate" title={column.owner ? `${column.name} — ${column.owner}` : column.name}>
                {column.name}
              </span>
              {column.owner && (
                <span className="block truncate text-[10px] font-normal normal-case tracking-normal text-[var(--steel)]">
                  {column.owner}
                </span>
              )}
            </Th>
          ))}
          <Th num>Total</Th>
        </>
      }
      footer={<span className="subtle text-[12px]">{report.allocation.hint}</span>}
    >
      <Section label="Revenue" span={cols.length} />
      {income.map((row, i) => (
        <Row key={row.account_code} row={row} columns={columns} index={i} format={money_} />
      ))}
      <Totals label="Total revenue" cells={report.totals.revenue} columns={columns} format={money_} />

      <Section label="Expenses" span={cols.length} />
      {expenses.map((row, i) => (
        <Row key={row.account_code} row={row} columns={columns} index={i} format={money_} />
      ))}
      <Totals label="Total expenses" cells={report.totals.expenses} columns={columns} format={money_} />

      <Tr total>
        <Td>Net</Td>
        {columns.map((column) => (
          <Td key={column.code} num>
            {money_(report.totals.net[column.code] ?? 0)}
          </Td>
        ))}
        <Td num>{money_(report.totals.entity_net)}</Td>
      </Tr>
    </Table>
  );
}

function Section({ label, span }: { label: string; span: number }) {
  return (
    <Tr section>
      <Td colSpan={span}>{label}</Td>
    </Tr>
  );
}

function Row({
  row,
  columns,
  index,
  format,
}: {
  row: DimensionPnl["rows"][number];
  columns: DimensionPnl["columns"];
  index: number;
  format: (amount: number) => string;
}) {
  return (
    <Tr index={index}>
      <Td>
        <span className="flex items-baseline gap-2 min-w-0">
          <span className="font-mono text-[11.5px] text-[var(--steel)] shrink-0">
            {row.account_code}
          </span>
          <span className="truncate" title={row.account_name}>
            {row.account_name}
          </span>
        </span>
      </Td>
      {columns.map((column) => {
        const amount = row.amounts[column.code] ?? 0;
        return (
          <Td key={column.code} num muted={amount === 0}>
            {/* A zero in a grid this wide is noise — the eye is looking for
                where the money went, and 40 zeroes hide it. */}
            {amount === 0 ? "—" : format(amount)}
          </Td>
        );
      })}
      <Td num>{format(row.total)}</Td>
    </Tr>
  );
}

function Totals({
  label,
  cells,
  columns,
  format,
}: {
  label: string;
  cells: Record<string, number>;
  columns: DimensionPnl["columns"];
  format: (amount: number) => string;
}) {
  const total = columns.reduce((a, c) => a + (cells[c.code] ?? 0), 0);
  return (
    <Tr>
      <Td>
        <span className="font-medium">{label}</span>
      </Td>
      {columns.map((column) => (
        <Td key={column.code} num>
          {format(cells[column.code] ?? 0)}
        </Td>
      ))}
      <Td num>{format(total)}</Td>
    </Tr>
  );
}
