"use client";

// One document, opened: its lines, its totals, and the entry it posted.
//
// The last part is the point of this screen. Every write in Ledger returns the
// journal entry it produced, and a bookkeeping UI that shows an invoice without
// showing what it DID to the ledger is asking to be trusted rather than read.
// So the posting sits underneath, in full, as debits and credits — which is
// also the fastest way to find out why a report says something unexpected.

import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import type { DocumentLine, JournalEntry } from "@/lib/ledger/types";
import { day, money, percent } from "@/lib/ledger/format";
import { DimensionTags } from "./Dimensions";
import { Table, Td, Th, Tr } from "./Table";

/**
 * A document, and — when there is one — the file it came from beside it.
 *
 * The split is at `xl` and not sooner. Below that the pane would be 300px wide,
 * which is not a document viewer, and it would take those 300px off a table of
 * lines that needs them more; so the two stack and the file is the last block
 * on the page.
 *
 * `items-stretch` is the default and is load-bearing: the right cell has to be
 * as tall as the left column for the pane inside it to have any distance to
 * stick over. See `Attachments.tsx`.
 */
export function WithAttachments({ aside, children }: { aside: ReactNode; children: ReactNode }) {
  if (!aside) return <div className="flex flex-col gap-6">{children}</div>;
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(380px,44%)]">
      <div className="flex flex-col gap-6 min-w-0">{children}</div>
      {aside}
    </div>
  );
}

/** The header block: a definition list of the facts about the document. Two
 *  columns on wide screens, one on narrow, because these are pairs and pairs
 *  read badly when the label and value drift apart. */
export function Facts({ children }: { children: ReactNode }) {
  return (
    <dl className="surface m-0 px-4 py-3.5 grid gap-x-8 gap-y-2 grid-cols-1 sm:grid-cols-2 text-[13px]">
      {children}
    </dl>
  );
}

export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[130px_1fr] gap-3 items-baseline">
      <dt className="eyebrow">{label}</dt>
      <dd className="m-0 min-w-0 break-words">{children ?? "—"}</dd>
    </div>
  );
}

/** Back to the list this document came from. A real link rather than
 *  `router.back()`: somebody who arrived from a search result, a bookmark or
 *  another document should still land on the list, not on wherever they were. */
export function BackLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="link inline-flex items-center gap-1.5 text-[12.5px] font-medium mb-3 text-[var(--steel)] no-underline"
    >
      <ArrowLeft className="w-3.5 h-3.5" />
      {children}
    </Link>
  );
}

/**
 * The document's own lines — what was sold or bought, before it became
 * bookkeeping.
 *
 * Tax is shown as a RATE and an amount side by side, because on a document with
 * mixed rates (which is most of them, once one line is zero-rated) the amount
 * alone does not say why. The rate arrives in parts per million and is rendered
 * by `format.percent`, which keeps the three decimals a US combined sales-tax
 * rate needs.
 */
export function DocumentLines({
  lines,
  currency,
  totals,
}: {
  lines: DocumentLine[];
  currency: string;
  totals: { subtotal: number; tax_total: number; total: number };
}) {
  return (
    <Table
      head={
        <>
          <Th width={40}>#</Th>
          <Th>Description</Th>
          <Th width={90}>Account</Th>
          <Th num width={80}>
            Qty
          </Th>
          <Th num width={110}>
            Net
          </Th>
          <Th width={110}>Tax</Th>
          <Th num width={110}>
            Gross
          </Th>
        </>
      }
    >
      {lines.map((line, i) => (
        <Tr key={line.line_no} index={i}>
          <Td muted>{line.line_no}</Td>
          <Td>
            {line.description ?? <span className="text-[var(--steel)]">—</span>}
            {/* Which cost centre or project this line was booked against. Under
                the description rather than in a column of its own: most
                documents carry none, and a column that is empty on nine
                screens out of ten is a column that has stopped meaning
                anything. */}
            <DimensionTags dimensions={line.dimensions} />
          </Td>
          <Td mono muted>
            {line.account_code}
          </Td>
          <Td num muted>
            {line.quantity ?? "—"}
          </Td>
          <Td num>{money(line.net_amount, currency)}</Td>
          <Td muted>
            {line.tax_code ? (
              <span className="whitespace-nowrap">
                {line.tax_code}
                {line.tax_rate_ppm !== undefined && ` · ${percent(line.tax_rate_ppm)}`}
              </span>
            ) : (
              "—"
            )}
          </Td>
          <Td num>{money(line.gross_amount, currency)}</Td>
        </Tr>
      ))}

      <Tr>
        <Td colSpan={4} />
        <Td num muted>
          Subtotal
        </Td>
        <Td />
        <Td num>{money(totals.subtotal, currency)}</Td>
      </Tr>
      <Tr>
        <Td colSpan={4} />
        <Td num muted>
          Tax
        </Td>
        <Td />
        <Td num>{money(totals.tax_total, currency)}</Td>
      </Tr>
      <Tr total>
        <Td colSpan={4} />
        <Td num>Total</Td>
        <Td />
        <Td num>{money(totals.total, currency)}</Td>
      </Tr>
    </Table>
  );
}

/**
 * The journal entry a document posted.
 *
 * Debits and credits in two columns rather than one signed figure, because that
 * is the form the reader is checking against — a trial balance, a bank
 * statement, their own training. Signed amounts are the canonical form on the
 * wire and Ledger sends both; this picks the human one.
 *
 * Foreign-currency lines show the transaction amount beside the base one, since
 * the whole reason a line can differ is that the document settles at its own
 * rate and the difference is real money.
 */
export function PostedEntry({ entry, entryHref }: { entry: JournalEntry; entryHref?: string }) {
  const foreign = entry.lines.some((l) => l.currency !== entry.currency);
  return (
    <Table
      head={
        <>
          <Th width={90}>Account</Th>
          <Th>Description</Th>
          {foreign && (
            <Th num width={130}>
              Transaction
            </Th>
          )}
          <Th num width={120}>
            Debit
          </Th>
          <Th num width={120}>
            Credit
          </Th>
        </>
      }
      footer={
        entryHref ? (
          <Link href={entryHref} className="link text-[12.5px] font-medium underline underline-offset-2">
            Open entry {entry.id}
          </Link>
        ) : undefined
      }
    >
      {entry.lines.map((line, i) => (
        <Tr key={line.line_no} index={i}>
          <Td mono>{line.account_code}</Td>
          <Td muted>
            {line.description ?? "—"}
            <DimensionTags dimensions={line.dimensions} />
          </Td>
          {foreign && (
            <Td num muted>
              {line.currency === entry.currency
                ? "—"
                : `${money(line.amount, line.currency)} ${line.currency}`}
            </Td>
          )}
          <Td num>{line.debit ? money(line.debit, entry.currency) : ""}</Td>
          <Td num>{line.credit ? money(line.credit, entry.currency) : ""}</Td>
        </Tr>
      ))}
      <Tr total>
        <Td colSpan={foreign ? 3 : 2}>{day(entry.date)}</Td>
        <Td num>{money(entry.lines.reduce((a, l) => a + l.debit, 0), entry.currency)}</Td>
        <Td num>{money(entry.lines.reduce((a, l) => a + l.credit, 0), entry.currency)}</Td>
      </Tr>
    </Table>
  );
}
