"use client";

import { useOrganization, useEntityId, useLedger, qs } from "@/lib/ledger/client";
import { api, href } from "@/lib/ledger/paths";
import type { Expense, Page as PageEnvelope } from "@/lib/ledger/types";
import { count, day, money } from "@/lib/ledger/format";
import { Empty, Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { StatusChip } from "@/components/ledger/Status";
import { RowLink, Table, TableSkeleton, Td, Th, Tr } from "@/components/ledger/Table";

/**
 * Spending that never became a bill.
 *
 * An expense is the one-step version: money left an account and something was
 * bought, with no payable in between. It gets its own screen rather than
 * sharing with bills because the reader's question is different — a bill list
 * is "what do I owe", an expense list is "what did we spend on" — and the
 * columns that answer those are not the same.
 */
export default function ExpensesPage() {
  const entityId = useEntityId();
  const organization = useOrganization();
  const result = useLedger<PageEnvelope<Expense>>(
    entityId ? api(entityId, `/expenses${qs({ limit: 100 })}`) : null,
  );
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;

  return (
    <Page
      title="Expenses"
      icon={SECTION_ICONS.expenses}
      description={result.data ? count(result.data.page.count, "expense") : undefined}
    >
      <Loaded result={result} skeleton={<TableSkeleton cols={5} />}>
        {(data) =>
          data.data.length === 0 ? (
            <Empty
              title="No expenses yet"
              hint="Direct spending — a card payment, a receipt — that was never raised as a bill first."
            />
          ) : (
            <Table
              head={
                <>
                  <Th width={110}>Date</Th>
                  <Th>Vendor</Th>
                  <Th width={110}>Paid from</Th>
                  <Th>Memo</Th>
                  <Th num width={110}>
                    Net
                  </Th>
                  <Th num width={100}>
                    Tax
                  </Th>
                  <Th num width={120}>
                    Total
                  </Th>
                  <Th width={80} />
                </>
              }
            >
              {data.data.map((expense, i) => (
                <Tr
                  key={expense.id}
                  index={i}
                  href={scope ? href(scope, `/expenses/${expense.id}`) : undefined}
                >
                  <Td>
                    {scope ? (
                      <RowLink href={href(scope, `/expenses/${expense.id}`)}>
                        {day(expense.date)}
                      </RowLink>
                    ) : (
                      day(expense.date)
                    )}
                  </Td>
                  <Td>{expense.vendor?.name ?? <span className="text-[var(--steel)]">—</span>}</Td>
                  <Td mono muted>
                    {expense.paid_from}
                  </Td>
                  <Td muted title={expense.memo}>
                    <span className="block max-w-[280px] truncate">{expense.memo ?? "—"}</span>
                  </Td>
                  <Td num>{money(expense.subtotal, expense.currency)}</Td>
                  <Td num muted>
                    {money(expense.tax_total, expense.currency)}
                  </Td>
                  <Td num>{money(expense.total, expense.currency)}</Td>
                  <Td>
                    <span className="flex justify-end">
                      <StatusChip status={expense.status} />
                    </span>
                  </Td>
                </Tr>
              ))}
            </Table>
          )
        }
      </Loaded>
    </Page>
  );
}
