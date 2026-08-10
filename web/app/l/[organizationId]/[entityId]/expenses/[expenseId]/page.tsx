"use client";

import { use } from "react";
import { useOrganization, useEntityId, useLedger } from "@/lib/ledger/client";
import { api, href } from "@/lib/ledger/paths";
import type { Expense, LedgerDocument } from "@/lib/ledger/types";
import { day, money } from "@/lib/ledger/format";
import { Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Attachments } from "@/components/ledger/Attachments";
import { Loaded } from "@/components/ledger/Loaded";
import { StatusChip } from "@/components/ledger/Status";
import { TableSkeleton } from "@/components/ledger/Table";
import {
  BackLink,
  DocumentLines,
  Fact,
  Facts,
  WithAttachments,
} from "@/components/ledger/DocumentDetail";

type ExpenseFull = Expense & { documents?: LedgerDocument[] };

export default function ExpensePage({ params }: { params: Promise<{ expenseId: string }> }) {
  const { expenseId } = use(params);
  const entityId = useEntityId();
  const organization = useOrganization();
  const result = useLedger<ExpenseFull>(entityId ? api(entityId, `/expenses/${expenseId}`) : null);
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;
  // A receipt beside the expense it paid for needs the room for both. Same
  // reasoning as the invoice and bill pages, which share the layout below.
  const attached = result.data?.documents ?? [];

  return (
    <Page
      width={attached.length > 0 ? "wide" : "column"}
      title={result.data ? money(result.data.total, result.data.currency) : "…"}
      icon={SECTION_ICONS.expenses}
      description={result.data ? (result.data.vendor?.name ?? day(result.data.date)) : undefined}
      actions={result.data && <StatusChip status={result.data.status} />}
    >
      {scope && <BackLink href={href(scope, "/expenses")}>All expenses</BackLink>}

      <Loaded result={result} skeleton={<TableSkeleton cols={5} />}>
        {(expense) => (
          <WithAttachments
            aside={
              expense.documents && expense.documents.length > 0 ? (
                <Attachments files={expense.documents} scope={scope} />
              ) : null
            }
          >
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
          </WithAttachments>
        )}
      </Loaded>
    </Page>
  );
}
