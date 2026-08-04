"use client";

import { useState } from "react";
import { useEntityId, useLedger, qs } from "@/lib/ledger/client";
import { api } from "@/lib/ledger/paths";
import type { BankAccount, BankTransaction, Page as PageEnvelope } from "@/lib/ledger/types";
import { day, money, signedMoney } from "@/lib/ledger/format";
import { Empty, Page, Stat } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { StatusChip } from "@/components/ledger/Status";
import { Table, TableSkeleton, Td, Th, Tr } from "@/components/ledger/Table";
import { FilterBar } from "@/components/ledger/FilterBar";

type BankList = PageEnvelope<BankTransaction> & {
  summary: { unmatched: number; total: number };
};

/**
 * The bank feed, and how much of it is still work.
 *
 * Unmatched lines are the whole reason this screen exists — until they are
 * classified, every report downstream is provisional — so the filter opens on
 * them rather than on "all". A page that opens on everything makes you find
 * the work; this one starts you in it.
 *
 * Amounts are SIGNED here, unlike everywhere else in the app. A bank line is a
 * movement, not a position: "1,200" without a direction is the one figure on
 * this screen that could mean either thing.
 */
export default function BankingPage() {
  const entityId = useEntityId();
  const [status, setStatus] = useState<string | undefined>("unmatched");

  const accounts = useLedger<{ data: BankAccount[] }>(
    entityId ? api(entityId, "/bank-accounts") : null,
  );
  const transactions = useLedger<BankList>(
    entityId ? api(entityId, `/bank-transactions${qs({ status, limit: 100 })}`) : null,
  );

  const bankAccounts = accounts.data?.data ?? [];
  const accountNames = new Map(bankAccounts.map((account) => [account.id, account.name]));

  /**
   * Which account a statement line belongs to.
   *
   * NOT a straight lookup, because the two ids do not meet: a bank transaction
   * reports `bank_account_id` as Ledger's INTERNAL document id, while a bank
   * account reports its PUBLIC `bank_…` id. Nothing in the API maps one to the
   * other, so the join this column wants cannot be made.
   *
   * With one account — which is most entities — the answer is unambiguous
   * anyway, so it is named. With several, this says "—" rather than guessing:
   * putting the wrong bank against a line is worse than leaving the column
   * blank, because somebody reconciles from it.
   */
  const accountFor = (bankAccountId: string): string => {
    const byPublicId = accountNames.get(bankAccountId);
    if (byPublicId) return byPublicId;
    return bankAccounts.length === 1 ? bankAccounts[0].name : "—";
  };

  return (
    <Page
      title="Banking"
      icon={SECTION_ICONS.banking}
      description={
        // The summary Ledger returns describes the FILTERED result set, not the
        // feed — so under "To classify" both numbers are the same number and
        // "0 of 0" reads as though there were no bank lines at all. The ratio
        // is therefore only claimed when nothing is filtered out.
        transactions.data
          ? status === undefined
            ? `${transactions.data.summary.unmatched} of ${transactions.data.summary.total} still to classify`
            : `${transactions.data.summary.total} ${transactions.data.summary.total === 1 ? "line" : "lines"}`
          : undefined
      }
      actions={
        <FilterBar
          options={[
            { value: "unmatched", label: "To classify" },
            { value: "matched", label: "Matched" },
            { value: "categorized", label: "Categorized" },
            { value: "ignored", label: "Ignored" },
            { value: undefined, label: "All" },
          ]}
          value={status}
          onChange={setStatus}
        />
      }
    >
      <div className="flex flex-col gap-6">
        {(accounts.data?.data.length ?? 0) > 0 && (
          <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
            {accounts.data?.data.map((account) => (
              <Stat
                key={account.id}
                label={account.institution ?? "Bank account"}
                value={account.name}
                sub={
                  <>
                    <code className="text-[11px]">{account.account_code}</code> · {account.currency}
                    {account.identifier && ` · ${account.identifier}`}
                  </>
                }
              />
            ))}
          </div>
        )}

        <Loaded result={transactions} skeleton={<TableSkeleton cols={5} />}>
          {(data) =>
            data.data.length === 0 ? (
              <Empty
                title={status === "unmatched" ? "Nothing left to classify" : "No lines here"}
                hint={
                  status === "unmatched"
                    ? "Every imported bank line has been matched or categorized. The reports are current."
                    : "Import a statement through the API, or change the filter."
                }
              />
            ) : (
              <Table
                head={
                  <>
                    <Th width={110}>Date</Th>
                    <Th width={140}>Account</Th>
                    <Th>Description</Th>
                    <Th>Counterparty</Th>
                    <Th num width={130}>
                      Amount
                    </Th>
                    <Th num width={130}>
                      Balance
                    </Th>
                    <Th width={120} />
                  </>
                }
              >
                {data.data.map((line, i) => (
                  <Tr key={line.id} index={i}>
                    <Td>{day(line.date)}</Td>
                    <Td muted>{accountFor(line.bank_account_id)}</Td>
                    <Td title={line.description}>
                      <span className="block max-w-[320px] truncate">{line.description ?? "—"}</span>
                    </Td>
                    <Td muted>{line.counterparty ?? "—"}</Td>
                    <Td num>
                      <span style={{ color: line.amount < 0 ? "var(--ink)" : "var(--cyan-text)" }}>
                        {signedMoney(line.amount, line.currency)}
                      </span>
                    </Td>
                    <Td num muted>
                      {line.balance_after === undefined
                        ? "—"
                        : money(line.balance_after, line.currency)}
                    </Td>
                    <Td>
                      <span className="flex justify-end">
                        <StatusChip status={line.status} />
                      </span>
                    </Td>
                  </Tr>
                ))}
              </Table>
            )
          }
        </Loaded>
      </div>
    </Page>
  );
}
