"use client";

import { useState } from "react";
import { useOrganization, useEntityId, useLedger, qs } from "@/lib/ledger/client";
import { api, href } from "@/lib/ledger/paths";
import type { Page as PageEnvelope, Payment } from "@/lib/ledger/types";
import { count, day, money } from "@/lib/ledger/format";
import { Empty, Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { StatusChip } from "@/components/ledger/Status";
import { RowLink, Table, TableSkeleton, Td, Th, Tr } from "@/components/ledger/Table";
import { FilterBar } from "@/components/ledger/FilterBar";

/**
 * Money in and money out, in one list.
 *
 * Not split into two screens, because the question a bookkeeper asks here is
 * "did this land" and the answer is the same shape either way — the direction
 * is a column, not a section. It is also the filter that gets used, which is
 * why the segments are direction first and `unapplied` third.
 *
 * `Unapplied` is the one that earns its place: a payment received against no
 * document is money sitting in the ledger with nothing to settle, and it is
 * invisible on every other screen in the app.
 */
export default function PaymentsPage() {
  const entityId = useEntityId();
  const organization = useOrganization();
  const [filter, setFilter] = useState<string | undefined>(undefined);

  const query = qs({
    limit: 100,
    direction: filter === "received" || filter === "made" ? filter : undefined,
    unapplied: filter === "unapplied" ? "true" : undefined,
  });
  const result = useLedger<PageEnvelope<Payment>>(
    entityId ? api(entityId, `/payments${query}`) : null,
  );
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;

  return (
    <Page
      title="Payments"
      icon={SECTION_ICONS.payments}
      description={result.data ? count(result.data.page.count, "payment") : undefined}
      actions={
        <FilterBar
          options={[
            { value: undefined, label: "All" },
            { value: "received", label: "Received" },
            { value: "made", label: "Sent" },
            { value: "unapplied", label: "Unapplied" },
          ]}
          value={filter}
          onChange={setFilter}
        />
      }
    >
      <Loaded result={result} skeleton={<TableSkeleton cols={5} />}>
        {(data) =>
          data.data.length === 0 ? (
            <Empty
              title={filter ? "Nothing matches that filter" : "No payments yet"}
              hint={
                filter
                  ? "Clear the filter to see everything."
                  : "Payments settle invoices and bills. They arrive through the API, from an agent, or by matching a bank line."
              }
            />
          ) : (
            <Table
              head={
                <>
                  <Th width={110}>Date</Th>
                  <Th>Party</Th>
                  <Th width={90}>Direction</Th>
                  <Th width={90}>Method</Th>
                  <Th num width={130}>
                    Amount
                  </Th>
                  <Th num width={120}>
                    Unapplied
                  </Th>
                  <Th width={90} />
                </>
              }
            >
              {data.data.map((payment, i) => (
                <Tr
                  key={payment.id}
                  index={i}
                  href={scope ? href(scope, `/payments/${payment.id}`) : undefined}
                >
                  <Td>
                    {scope ? (
                      <RowLink href={href(scope, `/payments/${payment.id}`)}>
                        {day(payment.date)}
                      </RowLink>
                    ) : (
                      day(payment.date)
                    )}
                  </Td>
                  <Td>{payment.party?.name ?? <span className="text-[var(--steel)]">—</span>}</Td>
                  <Td muted>{payment.direction === "received" ? "Received" : "Sent"}</Td>
                  <Td muted>{payment.method ?? "—"}</Td>
                  <Td num>{money(payment.amount, payment.currency)}</Td>
                  <Td num>
                    {payment.unapplied_amount === 0 ? (
                      <span className="text-[var(--steel)]">—</span>
                    ) : (
                      <span className="text-[var(--amber)]">
                        {money(payment.unapplied_amount, payment.currency)}
                      </span>
                    )}
                  </Td>
                  <Td>
                    <span className="flex justify-end">
                      <StatusChip status={payment.status} />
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
