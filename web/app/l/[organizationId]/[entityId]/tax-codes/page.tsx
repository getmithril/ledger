"use client";

import { useState } from "react";
import { useEntityId, useLedger, qs } from "@/lib/ledger/client";
import { api } from "@/lib/ledger/paths";
import type { Page as PageEnvelope, TaxCode } from "@/lib/ledger/types";
import { count, humanize, percent } from "@/lib/ledger/format";
import { Chip, Empty, Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { Table, TableSkeleton, Td, Th, Tr } from "@/components/ledger/Table";
import { FilterBar } from "@/components/ledger/FilterBar";

/**
 * The rates this entity charges and reclaims.
 *
 * Rates are rendered from `rate_ppm` rather than the `rate_percent` the API
 * also sends, and that is not pedantry: ppm is the exact integer, and
 * `rate_percent` is a convenience float that cannot represent 8.625% — a real
 * US combined sales-tax rate — without rounding. The exact one is the one to
 * put on screen beside somebody's return.
 *
 * `Report box` is the column that matters at filing time: it says which line of
 * the jurisdiction's return this code rolls into, which is the whole reason a
 * chart has more than two rates.
 */
export default function TaxCodesPage() {
  const entityId = useEntityId();
  const [appliesTo, setAppliesTo] = useState<string | undefined>(undefined);

  const result = useLedger<PageEnvelope<TaxCode>>(
    entityId ? api(entityId, `/tax-codes${qs({ limit: 200, applies_to: appliesTo })}`) : null,
  );

  return (
    <Page
      title="Tax codes"
      icon={SECTION_ICONS.taxCodes}
      description={result.data ? count(result.data.page.count, "code") : undefined}
      actions={
        <FilterBar
          options={[
            { value: undefined, label: "All" },
            { value: "sales", label: "Sales" },
            { value: "purchases", label: "Purchases" },
          ]}
          value={appliesTo}
          onChange={setAppliesTo}
          label="Applies to"
        />
      }
    >
      <Loaded result={result} skeleton={<TableSkeleton cols={5} />}>
        {(data) =>
          data.data.length === 0 ? (
            <Empty
              title="No tax codes"
              hint="Creating an entity seeds its jurisdiction's codes, so this is unusual — check the filter."
            />
          ) : (
            <Table
              head={
                <>
                  <Th width={100}>Code</Th>
                  <Th>Name</Th>
                  <Th num width={90}>
                    Rate
                  </Th>
                  <Th width={110}>Applies to</Th>
                  <Th width={110}>Kind</Th>
                  <Th width={110}>Report box</Th>
                  <Th width={130} />
                </>
              }
            >
              {data.data.map((code, i) => (
                <Tr key={code.id} index={i}>
                  <Td mono>{code.code}</Td>
                  <Td>
                    <span style={{ opacity: code.is_active ? 1 : 0.55 }}>{code.name}</span>
                    {code.note && <span className="block subtle text-[12px]">{code.note}</span>}
                  </Td>
                  <Td num>{percent(code.rate_ppm)}</Td>
                  <Td muted>{humanize(code.applies_to)}</Td>
                  <Td muted>{humanize(code.kind)}</Td>
                  <Td mono muted>
                    {code.report_box ?? "—"}
                  </Td>
                  <Td>
                    <span className="flex justify-end gap-1.5">
                      {code.subdivision && <Chip>{code.subdivision}</Chip>}
                      {code.reclaimable && <Chip tone="accent">Reclaimable</Chip>}
                      {!code.is_active && <Chip>Inactive</Chip>}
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
