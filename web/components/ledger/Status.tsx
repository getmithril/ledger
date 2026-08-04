"use client";

// What state a thing is in, as one pill.
//
// Every status in this API is a short enum, and the mapping from a value to a
// colour is a JUDGEMENT that has to be made once: `part_paid` is neither good
// nor bad, `void` is neither an error nor a success, and an unmatched bank line
// is a to-do rather than a failure. Made per screen, those judgements disagree
// within a week — the invoices page paints `open` amber as "waiting" while the
// bills page paints it plain, and the reader learns that colour means nothing.
//
// An UNKNOWN value falls through to the plain chip with its text humanized,
// rather than throwing or rendering nothing. Ledger may add a status before
// this app hears about it, and a new enum value must degrade to "shown but
// uncoloured", never to a blank cell where a state should be.

import { Chip } from "@/components/shell/Page";
import { humanize } from "@/lib/ledger/format";

type Tone = "default" | "accent" | "success" | "warn" | "danger";

const TONES: Record<string, Tone> = {
  // Documents. `paid` is the only one that has finished, so it is the only
  // green; `open` is the ordinary resting state of a live invoice and gets no
  // colour at all, because most rows in a healthy list are open and a page of
  // amber pills says "everything is a problem".
  draft: "default",
  open: "default",
  partially_paid: "accent",
  paid: "success",
  // Written off is not a happy ending — a receivable abandoned — so it wears
  // the same colour as void rather than the green of "settled".
  written_off: "danger",
  void: "danger",

  // Journal entries.
  posted: "success",

  // Bank feed. `unmatched` is the work — it is what the banking page exists to
  // clear — so it is the one that stands out.
  unmatched: "warn",
  matched: "accent",
  categorized: "accent",
  ignored: "default",

  // Periods and filings.
  closed: "success",
  filed: "success",
  computed: "accent",

  // Entities, accounts, parties.
  active: "success",
  inactive: "default",
  archived: "default",
};

export function StatusChip({ status }: { status: string | undefined }) {
  if (!status) return null;
  return <Chip tone={TONES[status] ?? "default"}>{humanize(status)}</Chip>;
}

/**
 * Overdue, as a chip — the one status that is computed rather than reported.
 *
 * Ledger does not carry an `overdue` status, and it is right not to: whether a
 * document is late is a function of the date you ask, not a property stored on
 * it. So it is derived here, at the moment of rendering, from the due date and
 * the balance still outstanding.
 */
export function OverdueChip({ days }: { days: number }) {
  if (days <= 0) return null;
  return (
    <Chip tone="danger">
      {days} {days === 1 ? "day" : "days"} late
    </Chip>
  );
}
