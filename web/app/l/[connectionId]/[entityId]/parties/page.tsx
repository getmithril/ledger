"use client";

import { useState } from "react";
import { useEntityId, useLedger, qs } from "@/lib/ledger/client";
import { api } from "@/lib/ledger/paths";
import type { Page as PageEnvelope, Party } from "@/lib/ledger/types";
import { count, humanize } from "@/lib/ledger/format";
import { Chip, Empty, Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { Table, TableSkeleton, Td, Th, Tr } from "@/components/ledger/Table";
import { FilterBar } from "@/components/ledger/FilterBar";

/**
 * Customers and vendors, in one list.
 *
 * One list because in Ledger they are one table, and a party can be `both` — a
 * supplier you also sell to is common enough that splitting the screen would
 * either duplicate that row or hide it from one of the two halves. The `kind`
 * is a filter, which is the honest way to model an entity that can be either.
 */
export default function PartiesPage() {
  const entityId = useEntityId();
  const [kind, setKind] = useState<string | undefined>(undefined);
  const [search, setSearch] = useState("");

  const result = useLedger<PageEnvelope<Party>>(
    entityId
      ? api(entityId, `/parties${qs({ limit: 500, kind, search: search.trim() || undefined })}`)
      : null,
  );

  return (
    <Page
      title="Customers & vendors"
      icon={SECTION_ICONS.parties}
      description={result.data ? count(result.data.page.count, "party", "parties") : undefined}
      actions={
        <FilterBar
          options={[
            { value: undefined, label: "All" },
            { value: "customer", label: "Customers" },
            { value: "vendor", label: "Vendors" },
            { value: "employee", label: "Employees" },
          ]}
          value={kind}
          onChange={setKind}
          label="Party kind"
        />
      }
    >
      <div className="field mb-4">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by name or email"
          aria-label="Search parties"
        />
      </div>

      <Loaded result={result} skeleton={<TableSkeleton cols={4} />}>
        {(data) =>
          data.data.length === 0 ? (
            <Empty
              title={search || kind ? "Nothing matches" : "No customers or vendors yet"}
              hint={
                search || kind
                  ? "Try a broader search, or clear the filter."
                  : "Parties are created alongside the first document raised against them, or directly through the API."
              }
            />
          ) : (
            <Table
              head={
                <>
                  <Th>Name</Th>
                  <Th width={100}>Kind</Th>
                  <Th width={220}>Email</Th>
                  <Th width={140}>Tax id</Th>
                  <Th num width={90}>
                    Terms
                  </Th>
                  <Th width={90} />
                </>
              }
            >
              {data.data.map((party, i) => (
                <Tr key={party.id} index={i}>
                  <Td>
                    <span style={{ opacity: party.is_active ? 1 : 0.55 }}>{party.name}</span>
                  </Td>
                  <Td muted>{humanize(party.kind)}</Td>
                  <Td muted>{party.email ?? "—"}</Td>
                  <Td mono muted>
                    {party.tax_id ?? "—"}
                  </Td>
                  <Td num muted>
                    {/* Payment terms drive the default due date on every
                        document raised against this party, which is why they
                        are worth a column rather than a detail page. */}
                    {party.payment_terms_days === undefined ? "—" : `${party.payment_terms_days}d`}
                  </Td>
                  <Td>
                    <span className="flex justify-end">
                      {!party.is_active && <Chip>Inactive</Chip>}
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
