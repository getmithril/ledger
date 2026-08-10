"use client";

// THE JOURNAL, with its postings on the page.
//
// The list used to be six thin columns — date, id, memo, source, total — and
// every question a person actually brings to a journal ("which accounts did
// this touch?", "why is 4000 up this month?", "did that payment hit the bank
// account or the clearing one?") needed a click into the entry to answer. So a
// reader ended up opening twenty entries to read one month.
//
// Here the postings ride IN the row: account, debit, credit, one line each, in
// the same debit/credit shape the entry detail uses. That is the whole content
// of an entry, and an entry is small — the median posting is two lines — so the
// row stays a row. The nested grid shares its column template with the header,
// which is what keeps the amounts under their labels rather than merely near
// them.
//
// The cost is honest and paid in the page, not here: the list must be fetched
// with its lines (`expand`), which is a heavier response than the old one. The
// screen is worth it; a report that surprises you is checked here or nowhere.

import type { ReactNode } from "react";
import Link from "next/link";
import type { Account, JournalEntry, JournalLine } from "@/lib/ledger/types";
import { dayShort, humanize, money } from "@/lib/ledger/format";
import { Chip } from "@/components/shell/Page";
import { CurrencyFlag } from "./CurrencyFlag";
import { RowLink, Table, Td, Th, Tr } from "./Table";
import type { Scope } from "@/lib/ledger/paths";
import { href } from "@/lib/ledger/paths";

/** The postings grid, stated once and used by both the header cell and every
 *  body cell. Two separate templates is how a figure ends up under the wrong
 *  word the first time a width changes.
 *
 *  `minmax(0,1fr)` and not `auto` for the account track: `auto` would size to
 *  the longest account name and push the two figure tracks out of the cell,
 *  which under the table's fixed layout means over the Total column rather than
 *  into a wider table. The floor of zero plus `truncate` on the name is what
 *  keeps the figures where the header says they are. */
const POSTINGS = "minmax(0,1fr) 84px 84px";

/** Source types this app has a screen for. A type with no screen — an opening
 *  balance, a manual entry, an FX revaluation — prints as plain text rather
 *  than as a link that goes nowhere. */
const SOURCE_ROUTES: Record<string, string> = {
  invoice: "invoices",
  bill: "bills",
  payment: "payments",
  expense: "expenses",
};

export function JournalTable({
  entries,
  scope,
  /** Account code → name, from the chart. Optional: the codes alone are
   *  readable to a bookkeeper, and the table must render before (or without)
   *  the chart having arrived. */
  accounts,
  footer,
}: {
  entries: JournalEntry[];
  scope: Scope | null;
  accounts?: Map<string, string>;
  footer?: ReactNode;
}) {
  return (
    <Table
      sticky
      cols={[88, "20%", undefined, 118, 146]}
      footer={footer}
      head={
        <>
          <Th>Date</Th>
          <Th>Entry</Th>
          <Th>
            <div className="grid items-baseline gap-x-4" style={{ gridTemplateColumns: POSTINGS }}>
              <span>Postings</span>
              <span className="text-right">Debit</span>
              <span className="text-right">Credit</span>
            </div>
          </Th>
          <Th num>Total</Th>
          <Th>Source</Th>
        </>
      }
    >
      {entries.map((entry, i) => (
        <EntryRow key={entry.id} entry={entry} index={i} scope={scope} accounts={accounts} />
      ))}
    </Table>
  );
}

function EntryRow({
  entry,
  index,
  scope,
  accounts,
}: {
  entry: JournalEntry;
  index: number;
  scope: Scope | null;
  accounts?: Map<string, string>;
}) {
  const entryHref = scope ? href(scope, `/journal/${entry.id}`) : undefined;
  const currencies = lineCurrencies(entry);
  const sourceRoute = SOURCE_ROUTES[entry.source.type];
  // A void entry is still history — it is never deleted — but it no longer
  // counts, so it is drawn as something read rather than something in force.
  const voided = entry.status === "void";

  return (
    <Tr index={index} href={entryHref}>
      <Td>
        {/* The day without its year, over the period key — which carries the
            year, so nothing is lost even when the filter spans two of them, and
            a column of "2026" four characters wide is not paid for twice. */}
        <span className="block whitespace-nowrap tabular-nums">{dayShort(entry.date)}</span>
        <span className="block mt-0.5 whitespace-nowrap text-[11px] text-[var(--steel)] tabular-nums">
          {entry.period}
        </span>
      </Td>

      <Td>
        {/* `break-all`, because an entry id is one unbreakable token: on a
            narrow window it must wrap inside its column rather than run out
            over the next one. */}
        <span className="block break-all font-mono text-[11.5px]">
          {entryHref ? <RowLink href={entryHref}>{entry.id}</RowLink> : entry.id}
        </span>
        {entry.memo && (
          // No `block` beside `line-clamp-2`: the clamp needs `-webkit-box` and
          // the display utility would win, leaving the memo to run to five
          // lines and stretch the row.
          <span className="mt-0.5 text-[var(--ink-soft)] leading-snug line-clamp-2" title={entry.memo}>
            {entry.memo}
          </span>
        )}
        {/* Only the states that change what the row MEANS. `posted` is every
            other row and a column of identical green chips is a column that has
            stopped saying anything. */}
        {(voided || entry.reversal_of || entry.reversed_by) && (
          <span className="flex flex-wrap gap-1 mt-1.5">
            {voided && <Chip tone="danger">Void</Chip>}
            {entry.reversal_of && (
              <EntryChip scope={scope} id={entry.reversal_of} label="Reverses" />
            )}
            {entry.reversed_by && (
              <EntryChip scope={scope} id={entry.reversed_by} label="Reversed by" />
            )}
          </span>
        )}
      </Td>

      <Td>
        {entry.lines.length === 0 ? (
          <span className="text-[var(--steel)]">—</span>
        ) : (
          <div
            className="grid items-baseline gap-x-4 gap-y-1 text-[12px]"
            style={{ gridTemplateColumns: POSTINGS }}
          >
            {entry.lines.map((line) => (
              <Posting key={line.line_no} line={line} entry={entry} accounts={accounts} />
            ))}
          </div>
        )}
      </Td>

      {/* The currency belongs to the figure, so it rides under it rather than
          in a column of its own — a column that would repeat the functional
          currency on every row to say something only the rare foreign entry
          needs to say. When an entry's lines are denominated in more than one,
          all of them are listed, because that is the row where it matters. */}
      <Td num>
        <span className="font-medium" style={{ color: voided ? "var(--steel)" : "var(--ink)" }}>
          {money(entry.total, entry.currency)}
        </span>
        <span className="flex flex-col items-end gap-0.5 mt-1">
          {currencies.map((code) => (
            <CurrencyFlag key={code} code={code} size={13} />
          ))}
        </span>
      </Td>

      <Td>
        {/* Words, not a pill: "Bank categorization" as an uppercase tracked chip
            costs 150px of column, and this column carries a phrase on EVERY
            row — the chips in this table are kept for the states rare enough to
            be worth the shout.

            `relative` and above the row's stretched link, because the row goes
            to the entry and this one goes somewhere else — the paper that
            caused it. Without the stacking it sits under the row's ::after and
            silently opens the entry instead. */}
        {sourceRoute && entry.source.id && scope ? (
          <Link
            href={href(scope, `/${sourceRoute}/${entry.source.id}`)}
            className="relative z-[1] block min-w-0 no-underline text-[var(--indigo)]"
            title={`Open ${humanize(entry.source.type).toLowerCase()} ${entry.source.id}`}
          >
            <span className="block truncate">{humanize(entry.source.type)}</span>
            <SourceId id={entry.source.id} />
          </Link>
        ) : (
          <span className="block min-w-0">
            <span className="block truncate text-[var(--ink-soft)]">
              {humanize(entry.source.type)}
            </span>
            {entry.source.id && <SourceId id={entry.source.id} />}
          </span>
        )}
      </Td>
    </Tr>
  );
}

/** The id of the thing that produced the entry. Truncated rather than wrapped:
 *  it is here to be recognised and clicked, and its distinguishing prefix is at
 *  the front — the full value is in the cell's tooltip. */
function SourceId({ id }: { id: string }) {
  return (
    <span className="block truncate font-mono text-[11px] text-[var(--steel)]" title={id}>
      {id}
    </span>
  );
}

/**
 * One posting: the account, then the figure in the debit or the credit column.
 *
 * `display: contents` puts the three parts directly into the parent grid, so
 * every line's account, debit and credit sit in the same three tracks — a
 * wrapper per line would give each line its own grid and the columns would
 * drift row by row.
 *
 * A line in another currency states its own amount underneath, because that is
 * the number on the document and the base figure above it is a conversion.
 */
function Posting({
  line,
  entry,
  accounts,
}: {
  line: JournalLine;
  entry: JournalEntry;
  accounts?: Map<string, string>;
}) {
  const name = accounts?.get(line.account_code);
  const foreign = line.currency !== entry.currency;
  return (
    <div style={{ display: "contents" }}>
      {/* Code and name on ONE line. Stacked, a four-line entry is four rows of
          two lines each and the row stops being a row — and the code is a
          prefix to the name, not a heading over it. */}
      <span className="min-w-0 flex items-baseline gap-2">
        <span className="font-mono text-[11.5px] text-[var(--steel)] shrink-0">
          {line.account_code}
        </span>
        <span className="truncate text-[var(--ink-soft)]" title={line.description ?? name}>
          {name ?? line.description ?? ""}
        </span>
      </span>
      <span className="text-right tabular-nums whitespace-nowrap">
        {line.debit ? money(line.debit, entry.currency) : ""}
        {foreign && line.debit ? <ForeignAmount line={line} /> : null}
      </span>
      <span className="text-right tabular-nums whitespace-nowrap">
        {line.credit ? money(line.credit, entry.currency) : ""}
        {foreign && line.credit ? <ForeignAmount line={line} /> : null}
      </span>
    </div>
  );
}

function ForeignAmount({ line }: { line: JournalLine }) {
  return (
    <span className="block text-[10.5px] text-[var(--steel)] font-normal">
      {money(Math.abs(line.amount), line.currency)} {line.currency}
      {line.fx_rate !== undefined && ` @ ${line.fx_rate}`}
    </span>
  );
}

/** A link to another entry, worn as a pill — a reversal pair, in both
 *  directions. Stacked above the row's own link for the same reason the source
 *  pill is. */
function EntryChip({ scope, id, label }: { scope: Scope | null; id: string; label: string }) {
  const chip = (
    <Chip tone="warn">
      {label} {id}
    </Chip>
  );
  if (!scope) return chip;
  return (
    <Link href={href(scope, `/journal/${id}`)} className="relative z-[1] no-underline">
      {chip}
    </Link>
  );
}

/** Every currency the entry's lines are denominated in, the functional one
 *  first. Distinct, because a ten-line entry in one currency should say that
 *  currency once. */
function lineCurrencies(entry: JournalEntry): string[] {
  const out: string[] = [entry.currency];
  for (const line of entry.lines) {
    if (!out.includes(line.currency)) out.push(line.currency);
  }
  return out;
}

/** The chart of accounts as a code → name lookup, for the postings column.
 *  A `Map` rather than an object so a numeric-looking code cannot be reordered
 *  or coerced by the runtime. */
export function accountNames(accounts: Account[] | undefined): Map<string, string> | undefined {
  if (!accounts) return undefined;
  return new Map(accounts.map((a) => [a.code, a.name]));
}
