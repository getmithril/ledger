"use client";

import { use } from "react";
import { useConnection, useEntityId, useLedger } from "@/lib/ledger/client";
import { api, href } from "@/lib/ledger/paths";
import type { Expense, LedgerDocument } from "@/lib/ledger/types";
import { day, money } from "@/lib/ledger/format";
import { Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { StatusChip } from "@/components/ledger/Status";
import { TableSkeleton } from "@/components/ledger/Table";
import { BackLink, DocumentLines, Fact, Facts } from "@/components/ledger/DocumentDetail";

type ExpenseFull = Expense & { documents?: LedgerDocument[] };

export default function ExpensePage({ params }: { params: Promise<{ expenseId: string }> }) {
  const { expenseId } = use(params);
  const entityId = useEntityId();
  const connection = useConnection();
  const result = useLedger<ExpenseFull>(entityId ? api(entityId, `/expenses/${expenseId}`) : null);
  const scope = connection && entityId ? { connectionId: connection._id, entityId } : null;

  return (
    <Page
      title={result.data ? money(result.data.total, result.data.currency) : "…"}
      icon={SECTION_ICONS.expenses}
      description={result.data ? (result.data.vendor?.name ?? day(result.data.date)) : undefined}
      actions={result.data && <StatusChip status={result.data.status} />}
    >
      {scope && <BackLink href={href(scope, "/expenses")}>All expenses</BackLink>}

      <Loaded result={result} skeleton={<TableSkeleton cols={5} />}>
        {(expense) => (
          <div className="flex flex-col gap-6">
            <Facts>
              <Fact label="Date">{day(expense.date)}</Fact>
              <Fact label="Vendor">{expense.vendor?.name}</Fact>
              <Fact label="Paid from">
                <code className="text-[12px]">{expense.paid_from}</code>
              </Fact>
              <Fact label="Currency">{expense.currency}</Fact>
              {expense.reference && <Fact label="Reference">{expense.reference}</Fact>}
              {expense.memo && <Fact label="Memo">{expense.memo}</Fact>}
            </Facts>

            <section>
              <h2 className="eyebrow mb-2">Lines</h2>
              <DocumentLines
                lines={expense.lines}
                currency={expense.currency}
                totals={{
                  subtotal: expense.subtotal,
                  tax_total: expense.tax_total,
                  total: expense.total,
                }}
              />
            </section>

            {expense.documents && expense.documents.length > 0 && (
              <section>
                <h2 className="eyebrow mb-2">Attached</h2>
                <ul className="surface list-none m-0 p-0">
                  {expense.documents.map((file, i) => (
                    <li
                      key={file.id}
                      className="list-row-enter flex items-center gap-3 px-4 py-2.5 border-t border-[var(--rule)] first:border-t-0 text-[13px]"
                      style={{ ["--row-i" as string]: i }}
                    >
                      <span className="min-w-0 flex-1 truncate">{file.name}</span>
                      <span className="text-[11px] text-[var(--steel)]">{file.mime_type}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}
      </Loaded>
    </Page>
  );
}
