"use client";

import { useState } from "react";
import { useEntityId, useLedger, qs } from "@/lib/ledger/client";
import { api } from "@/lib/ledger/paths";
import type { Account, Page as PageEnvelope } from "@/lib/ledger/types";
import { count, humanize } from "@/lib/ledger/format";
import { Chip, Empty, Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { Table, TableSkeleton, Td, Th, Tr } from "@/components/ledger/Table";
import { FilterBar } from "@/components/ledger/FilterBar";

/**
 * The chart of accounts, grouped by type.
 *
 * Grouped rather than a flat code-ordered list, because the five types are the
 * structure of double entry and a chart read as one column of numbers hides
 * it. Within a type the order is by code, which is the order accountants
 * already know.
 *
 * The `role` column is the one worth having and the one no other product shows:
 * Ledger lets a caller address an account as `role:accounts_receivable`, which
 * resolves to 1200 on a US chart and 1100 on a Swiss one. Seeing which account
 * holds which role is how you find out why a posting landed where it did.
 */
const TYPE_ORDER: Account["type"][] = ["asset", "liability", "equity", "income", "expense"];

export default function AccountsPage() {
  const entityId = useEntityId();
  const [type, setType] = useState<string | undefined>(undefined);

  const result = useLedger<PageEnvelope<Account>>(
    entityId ? api(entityId, `/accounts${qs({ limit: 500, type })}`) : null,
  );

  return (
    <Page
      title="Chart of accounts"
      icon={SECTION_ICONS.accounts}
      description={result.data ? count(result.data.page.count, "account") : undefined}
      width="full"
      actions={
        <FilterBar
          options={[
            { value: undefined, label: "All" },
            ...TYPE_ORDER.map((t) => ({ value: t, label: humanize(t) })),
          ]}
          value={type}
          onChange={setType}
          label="Account type"
        />
      }
    >
      <Loaded result={result} skeleton={<TableSkeleton cols={5} />}>
        {(data) =>
          data.data.length === 0 ? (
            <Empty
              title="No accounts"
              hint="Creating an entity seeds its jurisdiction's chart of accounts, so this is unusual — check the filter."
            />
          ) : (
            <Table
              head={
                <>
                  <Th width={90}>Code</Th>
                  <Th>Name</Th>
                  <Th width={150}>Subtype</Th>
                  <Th width={200}>Role</Th>
                  <Th width={100}>Tax code</Th>
                  <Th width={110} />
                </>
              }
            >
              {TYPE_ORDER.flatMap((accountType) => {
                const rows = data.data
                  .filter((a) => a.type === accountType)
                  .sort((a, b) => a.code.localeCompare(b.code));
                if (rows.length === 0) return [];
                return [
                  <Tr key={`section-${accountType}`} section>
                    <Td colSpan={6}>{humanize(accountType)}</Td>
                  </Tr>,
                  ...rows.map((account, i) => (
                    <Tr key={account.id} index={i}>
                      <Td mono>{account.code}</Td>
                      <Td>
                        <span style={{ opacity: account.is_active ? 1 : 0.55 }}>{account.name}</span>
                      </Td>
                      <Td muted>{humanize(account.subtype)}</Td>
                      <Td>
                        {account.role ? (
                          <code className="text-[11.5px] text-[var(--indigo)]">
                            role:{account.role}
                          </code>
                        ) : (
                          <span className="text-[var(--steel)]">—</span>
                        )}
                      </Td>
                      <Td mono muted>
                        {account.default_tax_code ?? "—"}
                      </Td>
                      <Td>
                        <span className="flex justify-end gap-1.5">
                          {!account.is_active && <Chip>Inactive</Chip>}
                          {/* A locked account is one the jurisdiction pack
                              seeded and the API refuses to let anybody rename
                              or repurpose. Saying so here saves the reader
                              finding out from a 409. */}
                          {account.system_locked && <Chip tone="accent">Locked</Chip>}
                        </span>
                      </Td>
                    </Tr>
                  )),
                ];
              })}
            </Table>
          )
        }
      </Loaded>
    </Page>
  );
}
