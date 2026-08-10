"use client";

import { use } from "react";
import Link from "next/link";
import { useOrganization, useEntityId, useLedger } from "@/lib/ledger/client";
import { api, href } from "@/lib/ledger/paths";
import type { Payment } from "@/lib/ledger/types";
import { day, money } from "@/lib/ledger/format";
import { Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { StatusChip } from "@/components/ledger/Status";
import { Table, TableSkeleton, Td, Th, Tr } from "@/components/ledger/Table";
import { BackLink, Fact, Facts } from "@/components/ledger/DocumentDetail";

/**
 * One payment, and what it settled.
 *
 * The allocations table is the substance: a payment is only meaningful in terms
 * of the documents it cleared, and "£4,000 received" without saying against
 * which three invoices is the question rather than the answer. Each allocation
 * links back to its document, because the next thing anybody does here is go
 * and look at one.
 */
export default function PaymentPage({ params }: { params: Promise<{ paymentId: string }> }) {
  const { paymentId } = use(params);
  const entityId = useEntityId();
  const organization = useOrganization();
  const result = useLedger<Payment>(entityId ? api(entityId, `/payments/${paymentId}`) : null);
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;

  return (
    <Page
      title={result.data ? money(result.data.amount, result.data.currency) : "…"}
      icon={SECTION_ICONS.payments}
      description={
        result.data
          ? `${result.data.direction === "received" ? "Received" : "Sent"} ${day(result.data.date)}`
          : undefined
      }
      actions={result.data && <StatusChip status={result.data.status} />}
    >
      {scope && <BackLink href={href(scope, "/payments")}>All payments</BackLink>}

      <Loaded result={result} skeleton={<TableSkeleton cols={3} />}>
        {(payment) => (
          <div className="flex flex-col gap-6">
            <Facts>
              <Fact label="Party">{payment.party?.name}</Fact>
              <Fact label="Date">{day(payment.date)}</Fact>
              <Fact label="Amount">
                <strong className="tnum">{money(payment.amount, payment.currency)}</strong>{" "}
                {payment.currency}
              </Fact>
              <Fact label="Paid to/from">
                <code className="text-[12px]">{payment.account_code}</code>
              </Fact>
              <Fact label="Method">{payment.method}</Fact>
              <Fact label="Reference">{payment.reference}</Fact>
              <Fact label="Unapplied">
                {payment.unapplied_amount === 0 ? (
                  "Fully applied"
                ) : (
                  <span className="text-[var(--amber)] tnum">
                    {money(payment.unapplied_amount, payment.currency)}
                  </span>
                )}
              </Fact>
              {payment.memo && <Fact label="Memo">{payment.memo}</Fact>}
            </Facts>

            <section>
              <h2 className="eyebrow mb-2">What it settled</h2>
              {payment.allocations.length === 0 ? (
                <p className="surface px-4 py-3.5 m-0 subtle">
                  Nothing — the whole amount is sitting unapplied against this party.
                </p>
              ) : (
                <Table
                  head={
                    <>
                      <Th width={110}>Type</Th>
                      <Th>Document</Th>
                      <Th num width={140}>
                        Applied
                      </Th>
                    </>
                  }
                >
                  {payment.allocations.map((allocation, i) => {
                    // `document_type` is Ledger's singular noun; the app's route
                    // is the plural. One `s` rather than a lookup table, because
                    // a mapping with two entries is a mapping that gets a third
                    // one nobody notices is wrong.
                    const to = scope
                      ? href(scope, `/${allocation.document_type}s/${allocation.document_id}`)
                      : null;
                    return (
                      <Tr key={`${allocation.document_id}-${i}`} index={i}>
                        <Td muted>{allocation.document_type}</Td>
                        <Td mono>
                          {to ? (
                            <Link href={to} className="link underline underline-offset-2">
                              {allocation.document_id}
                            </Link>
                          ) : (
                            allocation.document_id
                          )}
                        </Td>
                        <Td num>{money(allocation.amount, payment.currency)}</Td>
                      </Tr>
                    );
                  })}
                  <Tr total>
                    <Td colSpan={2}>Applied</Td>
                    <Td num>
                      {money(
                        payment.allocations.reduce((a, x) => a + x.amount, 0),
                        payment.currency,
                      )}
                    </Td>
                  </Tr>
                </Table>
              )}
            </section>
          </div>
        )}
      </Loaded>
    </Page>
  );
}
