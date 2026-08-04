"use client";

import { useEntityId, useLedger, qs } from "@/lib/ledger/client";
import { api } from "@/lib/ledger/paths";
import type { AuditEvent, Page as PageEnvelope } from "@/lib/ledger/types";
import { instant } from "@/lib/ledger/format";
import { Empty, Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { Table, TableSkeleton, Td, Th, Tr } from "@/components/ledger/Table";

/**
 * Who did what, in order.
 *
 * The `summary` is a sentence Ledger already wrote — "Posted invoice INV-0007
 * for Acme, 1 200.00 USD" — and it is rendered verbatim. Reassembling one here
 * from the action and the resource would produce a worse sentence that also
 * drifts from what the API says happened, which defeats the point of having an
 * audit trail at all.
 *
 * `actor` is the API key's name, because that is who Ledger knows about: this
 * app's members hold keys it minted per membership (`convex/ledger.ts`), so a
 * person's changes are attributable, and an agent's key is named for the agent.
 */
export default function AuditLogPage() {
  const entityId = useEntityId();
  const result = useLedger<PageEnvelope<AuditEvent>>(
    entityId ? api(entityId, `/audit-log${qs({ limit: 200 })}`) : null,
  );

  return (
    <Page
      title="Audit log"
      icon={SECTION_ICONS.auditLog}
      description="Every change to these books, newest first."
      width="full"
    >
      <Loaded result={result} skeleton={<TableSkeleton cols={4} />}>
        {(data) =>
          data.data.length === 0 ? (
            <Empty title="Nothing recorded yet" hint="Every write to this entity is logged here." />
          ) : (
            <Table
              head={
                <>
                  <Th width={170}>When</Th>
                  <Th width={160}>Actor</Th>
                  <Th width={170}>Action</Th>
                  <Th>What happened</Th>
                </>
              }
            >
              {data.data.map((event, i) => (
                <Tr key={event.id} index={i}>
                  <Td muted>{instant(event.at)}</Td>
                  <Td>{event.actor}</Td>
                  <Td mono muted>
                    {event.action}
                  </Td>
                  <Td>{event.summary}</Td>
                </Tr>
              ))}
            </Table>
          )
        }
      </Loaded>
    </Page>
  );
}
