"use client";

// What payroll has cost, run by run.
//
// The tiles across the top are the LATEST run rather than a year to date, and
// that is the whole editorial decision on this screen. A payroll list is read
// for one of two reasons — "did this month go out" and "what did it cost" —
// and both are questions about the most recent run. A YTD figure is a report,
// and there is a P&L for that.
//
// TOTAL COST leads, ahead of gross and net, because it is the number that is on
// no payslip and in no bank statement: gross plus the employer's own share of
// AHV, UVG, KTG and BVG. Somebody looking at a 8 500 salary and a 6 900 bank
// payment has seen neither what the company spent nor what it still owes, and
// this is the only screen where the difference is stated.
//
// THERE IS STILL NO "COMPUTE PAYROLL" BUTTON, and there never will be.
// Computing a Swiss payroll is a Swissdec-certified act: AHV/ALV/UVG/KTG rates,
// BVG, Quellensteuer across 26 cantons, recertified every version. Not one
// rappen of it happens in this repo.
//
// What the screens DO now is operate the engine that is certified to do it. The
// month is finished under Periods — recalculate, close, register the payout —
// and every one of those is a call to Ason's own API with the company's own
// token. The only thing that happens in these books is the journal entry, and
// it is posted from figures that arrived already computed.
//
// The distinction is worth keeping in the reader's head, because it is the
// whole architecture: this list is the BOOKS' record of payroll. Everything
// live — what a month currently adds up to, who is not yet payable — is under
// Periods and Employees, read from the engine each time.

import {
  CalendarCheck,
  Plugs,
  SlidersHorizontal,
  UsersThree,
  type Icon as PhosphorIcon,
} from "@phosphor-icons/react";
import type { ReactNode } from "react";
import Link from "next/link";
import { useOrganization, useEntityId, useLedger, qs } from "@/lib/ledger/client";
import { api, href } from "@/lib/ledger/paths";
import { count, day, money } from "@/lib/ledger/format";
import { Empty, Page, Stat } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { StatusChip } from "@/components/ledger/Status";
import { RowLink, Table, TableSkeleton, Td, Th, Tr } from "@/components/ledger/Table";
import { useAsonConnection } from "@/lib/ason/client";
import { NotConnected } from "@/components/payroll/NotConnected";
import type { PayrollRunList } from "@/components/payroll/types";

export default function PayrollPage() {
  const entityId = useEntityId();
  const organization = useOrganization();
  const connection = useAsonConnection();
  const result = useLedger<PayrollRunList>(
    entityId ? api(entityId, `/payroll/runs${qs({ limit: 100 })}`) : null,
  );
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;

  // The newest POSTED run. A voided one is history rather than the state of
  // things, and tiles that describe a run somebody has already reversed are
  // worse than no tiles.
  const latest = result.data?.data.find((run) => run.status === "posted");

  return (
    <Page
      title="Payroll"
      icon={SECTION_ICONS.payroll}
      description={
        result.data
          ? count(result.data.data.length, "run")
          : "Completed payroll runs, and what each one booked."
      }
      width="full"
      actions={
        scope && (
          <>
            <Tab href={href(scope, "/payroll/periods")} icon={CalendarCheck}>
              Periods
            </Tab>
            <Tab href={href(scope, "/payroll/employees")} icon={UsersThree}>
              Employees
            </Tab>
            <Tab href={href(scope, "/payroll/wage-types")} icon={SlidersHorizontal}>
              Wage types
            </Tab>
            <Tab href={href(scope, "/payroll/connect")} icon={Plugs}>
              {connection.connected === false ? "Connect Ason" : "Connection"}
            </Tab>
          </>
        )
      }
    >
      {/* A line above the runs, and only when there ARE runs. With nothing
          posted yet the empty state below carries the same offer, and two
          invitations to connect on one screen is one too many. */}
      {(connection.connected === false || connection.incomplete) &&
        (result.data?.data.length ?? 0) > 0 && (
          <div className="mb-4">
            <NotConnected compact incomplete={connection.incomplete} />
          </div>
        )}
      <Loaded result={result} skeleton={<TableSkeleton cols={6} />}>
        {(data) =>
          data.data.length === 0 ? (
            <Empty
              title="No payroll recorded yet"
              hint={
                connection.connected
                  ? "A month reaches these books from Periods, where the engine's own figures are imported. Swiss wage types are understood without any setup, so nothing has to be mapped first."
                  : "Runs are posted here by the engine that computed them — Swiss wage types are understood without any setup, so a connection is all it takes."
              }
              action={
                scope && (
                  <Link
                    href={href(
                      scope,
                      connection.connected ? "/payroll/periods" : "/payroll/connect",
                    )}
                    className="btn-primary inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-[13px] font-medium no-underline"
                  >
                    {connection.connected ? "Open periods" : "Connect Ason"}
                  </Link>
                )
              }
            />
          ) : (
            <>
              {latest && (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
                  <Stat
                    label={`Total cost · ${latest.period}`}
                    value={money(latest.total_cost, latest.currency)}
                    sub="Gross plus the employer's own share"
                  />
                  <Stat label="Gross pay" value={money(latest.gross, latest.currency)} />
                  <Stat
                    label="Net paid"
                    value={money(latest.net, latest.currency)}
                    sub={`Owed to employees on ${day(latest.pay_date)}`}
                  />
                  <Stat
                    label="Employees"
                    value={String(latest.headcount)}
                    sub={
                      latest.deductions + latest.employer_cost > 0
                        ? `${money(latest.deductions + latest.employer_cost, latest.currency)} owed to institutions`
                        : undefined
                    }
                  />
                </div>
              )}

              <Table
                head={
                  <>
                    <Th width={110}>Period</Th>
                    <Th width={120}>Pay date</Th>
                    <Th>Memo</Th>
                    <Th width={90}>Source</Th>
                    <Th num width={70}>
                      Staff
                    </Th>
                    <Th num width={130}>
                      Gross
                    </Th>
                    <Th num width={130}>
                      Net
                    </Th>
                    <Th num width={140}>
                      Total cost
                    </Th>
                    <Th width={90} />
                  </>
                }
              >
                {data.data.map((run, i) => (
                  <Tr
                    key={run.id}
                    index={i}
                    href={scope ? href(scope, `/payroll/${run.id}`) : undefined}
                  >
                    <Td>
                      {scope ? (
                        <RowLink href={href(scope, `/payroll/${run.id}`)}>{run.period}</RowLink>
                      ) : (
                        run.period
                      )}
                    </Td>
                    <Td muted>{day(run.pay_date)}</Td>
                    <Td muted>{run.memo ?? `Payroll ${run.period}`}</Td>
                    <Td muted>{run.provider ?? "—"}</Td>
                    <Td num>{run.headcount || "—"}</Td>
                    <Td num>{money(run.gross, run.currency)}</Td>
                    <Td num>{money(run.net, run.currency)}</Td>
                    <Td num>{money(run.total_cost, run.currency)}</Td>
                    <Td>
                      <StatusChip status={run.status} />
                    </Td>
                  </Tr>
                ))}
              </Table>
            </>
          )
        }
      </Loaded>
    </Page>
  );
}

/**
 * A link across the top of the payroll section.
 *
 * Four of them now — the module grew from one screen to five, and the header is
 * where somebody moves between the record (this page), the live month, the
 * people and the two pieces of setup. Written once because four hand-copied
 * anchor class lists is three chances for one of them to drift.
 */
function Tab({
  href,
  icon: Icon,
  children,
}: {
  href: string;
  icon: PhosphorIcon;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      className="btn-ghost inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-[13px] font-medium no-underline text-[var(--ink)]"
    >
      <Icon weight="bold" className="w-3.5 h-3.5" />
      {children}
    </Link>
  );
}
