"use client";

import Link from "next/link";
import { Warning } from "@phosphor-icons/react";
import { useOrganization, useEntityId, useLedger } from "@/lib/ledger/client";
import { api, href } from "@/lib/ledger/paths";
import type { Overview } from "@/lib/ledger/types";
import { money, moneyWithCurrency } from "@/lib/ledger/format";
import { Page, Stat } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";

/**
 * Where the books stand, in one screen.
 *
 * Everything here comes from a single `GET /overview`, which is the call Ledger
 * tells an agent to make first — so this page is that same briefing, drawn.
 * Nothing is recomputed client-side: the attention lines are sentences Ledger
 * wrote, and a second opinion assembled here would drift from what the API says
 * the moment either changes.
 */
export default function OverviewPage() {
  const entityId = useEntityId();
  const organization = useOrganization();
  const result = useLedger<Overview>(entityId ? api(entityId, "/overview") : null);

  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;

  return (
    <Page
      title="Overview"
      icon={SECTION_ICONS.overview}
      description={result.data ? `As at ${result.data.as_of}` : undefined}
    >
      <Loaded result={result} skeleton={<OverviewSkeleton />}>
        {(data) => {
          // `latest_month` on current Ledger, `this_month` before it was
          // renamed. Absent on neither-of-those, which is why every use below
          // is guarded rather than dereferenced — an older deployment must
          // render a smaller overview, not a stack trace.
          const month = data.latest_month ?? data.this_month;
          const health = data.books_health ?? {
            unmatched_bank_transactions: 0,
            uncategorized_balance: 0,
            overdue_invoices: 0,
            open_threads: 0,
            waiting_on_client: 0,
            waiting_on_firm: 0,
          };
          const isCurrentMonth = data.latest_month?.is_current_month ?? true;
          return (
          <div className="flex flex-col gap-6">
            <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
              <Stat
                label="Cash"
                value={money(data.cash_balance, data.currency)}
                sub={data.currency}
              />
              <Stat
                label="Owed to you"
                value={money(data.accounts_receivable, data.currency)}
                sub={
                  health.overdue_invoices > 0 ? (
                    <span className="text-[var(--red)]">
                      {health.overdue_invoices} overdue
                    </span>
                  ) : (
                    "Nothing overdue"
                  )
                }
              />
              <Stat
                label="You owe"
                value={money(data.accounts_payable, data.currency)}
                sub={data.currency}
              />
              {month && (
                <Stat
                  label={month.period}
                  value={money(month.net, data.currency)}
                  tone={month.net >= 0 ? "positive" : "negative"}
                  sub={
                    // The period is the last month with POSTINGS, not the last
                    // month on the calendar — a firm writing up last year would
                    // otherwise get a tile of zeros. Saying so is the difference
                    // between "we're behind" and "the app is broken".
                    isCurrentMonth ? "This month, so far" : "Latest month posted"
                  }
                />
              )}
            </div>

            {(data.attention?.length ?? 0) > 0 && (
              <section>
                <h2 className="eyebrow mb-2">Wants attention</h2>
                <ul className="surface list-none m-0 p-0">
                  {(data.attention ?? []).map((line, i) => (
                    <li
                      key={line}
                      className="list-row-enter flex items-start gap-2.5 px-4 py-3 border-t border-[var(--rule)] first:border-t-0 text-[13.5px]"
                      style={{ ["--row-i" as string]: i }}
                    >
                      <Warning
                        weight="duotone"
                        className="w-4 h-4 shrink-0 mt-0.5 text-[var(--amber)]"
                        aria-hidden
                      />
                      <span className="min-w-0">{line}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section className="grid gap-3 grid-cols-1 sm:grid-cols-2">
              {month && (
                <div className="surface px-4 py-3.5">
                  <span className="eyebrow">{month.period}</span>
                  <dl className="m-0 mt-2.5 grid grid-cols-[1fr_auto] gap-y-1.5 text-[13px]">
                    <dt className="text-[var(--steel)]">Revenue</dt>
                    <dd className="m-0 tnum">{money(month.revenue, data.currency)}</dd>
                    <dt className="text-[var(--steel)]">Expenses</dt>
                    <dd className="m-0 tnum">{money(month.expenses, data.currency)}</dd>
                    <dt className="font-medium">Net</dt>
                    <dd className="m-0 tnum font-semibold">{money(month.net, data.currency)}</dd>
                  </dl>
                </div>
              )}

              <div className="surface px-4 py-3.5">
                <span className="eyebrow">Health of the books</span>
                <dl className="m-0 mt-2.5 grid grid-cols-[1fr_auto] gap-y-1.5 text-[13px]">
                  <dt className="text-[var(--steel)]">Bank lines to classify</dt>
                  <dd className="m-0 tnum">
                    {scope && health.unmatched_bank_transactions > 0 ? (
                      <Link href={href(scope, "/banking")} className="link underline underline-offset-2">
                        {health.unmatched_bank_transactions}
                      </Link>
                    ) : (
                      health.unmatched_bank_transactions
                    )}
                  </dd>
                  <dt className="text-[var(--steel)]">Sitting in suspense</dt>
                  <dd className="m-0 tnum">
                    {moneyWithCurrency(health.uncategorized_balance, data.currency)}
                  </dd>
                  <dt className="text-[var(--steel)]">Overdue invoices</dt>
                  <dd className="m-0 tnum">{health.overdue_invoices}</dd>
                  {/* The reader's own queue, not every open thread. One they
                      have already answered is not something they owe, and
                      counting it here would read as a reproach. */}
                  <dt className="text-[var(--steel)]">Waiting on you</dt>
                  <dd className="m-0 tnum">
                    {scope && health.waiting_on_client > 0 ? (
                      <Link href={href(scope, "/messages")} className="link underline underline-offset-2">
                        {health.waiting_on_client}
                      </Link>
                    ) : (
                      health.waiting_on_client
                    )}
                  </dd>
                </dl>
              </div>
            </section>

            {data.status_summary && (
              <section>
                <h2 className="eyebrow mb-2">Where we left off</h2>
                {/* Whatever the last person — or agent — wrote into
                    `PUT /status`. Rendered as plain text rather than markdown:
                    it is a handover note, and a note that can style itself is a
                    note that can hide something. */}
                <p className="surface px-4 py-3.5 m-0 text-[13.5px] whitespace-pre-wrap">
                  {data.status_summary}
                </p>
              </section>
            )}
          </div>
          );
        }}
      </Loaded>
    </Page>
  );
}

function OverviewSkeleton() {
  return (
    <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4" aria-hidden>
      {Array.from({ length: 4 }, (_, i) => (
        <div key={i} className="surface px-4 py-3.5">
          <span className="block h-[8px] w-[60px] rounded-full bg-[rgba(var(--ink-rgb),0.08)] animate-pulse" />
          <span
            className="block h-[18px] w-[110px] mt-2.5 rounded-md bg-[rgba(var(--ink-rgb),0.08)] animate-pulse"
            style={{ animationDelay: `${i * 60}ms` }}
          />
        </div>
      ))}
    </div>
  );
}
