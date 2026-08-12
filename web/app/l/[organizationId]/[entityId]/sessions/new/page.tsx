"use client";

// Starting one.
//
// The box you type in is docked at the bottom of every screen in these books,
// so for a long time this page did not exist and "New session" was a caret
// moving into it. That is a lovely idea and a bad button: pressing it changed
// nothing you were looking at, and the one thing it did change was at the far
// edge of the window. A control that appears to do nothing gets pressed twice
// and then stops being pressed.
//
// So this is where it goes, and what it has to be worth is a screen. It answers
// the question somebody pressing "New" actually has — what can I ask for? —
// with sentences that are themselves the answer: click one and it is in the
// box, ready to send or to edit into what you really meant.
//
// It does NOT hold a composer of its own. There is exactly one box in this app
// and it is `ledger/Composer.tsx`, docked in the shell below this page; a second
// one here would be a second draft, a second file tray, and two places a
// half-written question could be lost. The caret is handed to the one that is
// already there.

import { useEffect, useRef } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowDown } from "@phosphor-icons/react";
import { useCan, useEntityId, useOrganization } from "@/lib/ledger/client";
import { href } from "@/lib/ledger/paths";
import { Empty, Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { useNewSession } from "@/components/ledger/Composer";

/**
 * What to ask for, as things a bookkeeper actually says.
 *
 * Verbs, not features. "Reconcile the bank" is a job somebody has; "bank
 * reconciliation module" is a thing we would like them to notice. And each one
 * is a WHOLE prompt rather than a stem, because a suggestion that lands in the
 * box as half a sentence has made the reader finish our thought instead of
 * having their own.
 *
 * Five, because the point is to show the RANGE — read the books, tidy the
 * books, produce something, chase something, explain something — and a grid of
 * twelve is a menu to be studied rather than an example to be recognised. The
 * agent is not limited to these and the screen says so.
 */
const OPENINGS: Array<{ title: string; prompt: string }> = [
  {
    title: "Reconcile the bank",
    prompt:
      "Go through the unmatched bank lines and match what you can against open invoices and bills. Tell me what is left over and why.",
  },
  {
    title: "Chase what is late",
    prompt:
      "Which customer invoices are overdue, and by how long? Draft a chaser for the worst three.",
  },
  {
    title: "Close the month",
    prompt:
      "Walk the last month for anything unfinished — unposted documents, unmatched payments, accounts that look wrong — and list what needs a decision from me.",
  },
  {
    title: "Explain a figure",
    prompt:
      "Explain what is in this month's income statement. Which accounts moved most against last month, and what drove them?",
  },
  {
    title: "Tidy the records",
    prompt:
      "Look for duplicate or near-duplicate customers and vendors, and anything filed to an account that does not fit. Propose the fixes before making them.",
  },
];

export default function NewSessionPage() {
  const organization = useOrganization();
  const entityId = useEntityId();
  const can = useCan();
  const { start } = useNewSession();
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;

  const mayWrite = can("books.write");

  // Held in a ref so the effect below can be honest about its dependencies
  // without re-running on every one of them: `start` is rebuilt whenever the
  // address or the entity changes, and a caret that jumped back into the box
  // each time would take it off whatever the reader had clicked since.
  const latest = useRef(start);
  useEffect(() => {
    latest.current = start;
  });

  // The caret, on arrival — the whole reason somebody pressed the row that sent
  // them here.
  //
  // A TICK LATE, on purpose. On a cold load of this address the composer is a
  // sibling BELOW this page in the shell, so its effects have not run yet and
  // it has not registered itself — asking for focus in this same flush finds
  // nothing to focus and silently does nothing. Arriving by the sidebar row it
  // is long since registered; the timeout costs that case a frame and buys the
  // other one working at all.
  useEffect(() => {
    if (!mayWrite) return;
    const soon = setTimeout(() => latest.current(), 0);
    return () => clearTimeout(soon);
  }, [mayWrite]);

  return (
    <Page
      title="New session"
      icon={SECTION_ICONS.sessions}
      iconColor="var(--indigo)"
      description={
        scope ? (
          <Link href={href(scope)} className="link inline-flex items-center gap-1.5">
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to the books
          </Link>
        ) : undefined
      }
    >
      {!mayWrite ? (
        // Reached by address rather than by the row, which is not rendered for
        // somebody who may only read — and neither is the box this page points
        // at. Saying so beats a screen of openings that cannot be sent.
        <Empty
          title="You have read access to these books"
          hint="Starting a session means writing to them. The sessions somebody else has run are in the sidebar, and you can read every one of them."
        />
      ) : (
        <div className="flex flex-col gap-6">
          <p className="subtle m-0 max-w-[62ch]">
            Ask for something and it gets done on these books — read, checked,
            posted, explained. The question is recorded before any of it starts,
            so you can close this tab and come back to the answer; it will be in
            the sidebar either way.
          </p>

          <div className="flex flex-col gap-2.5">
            <span className="eyebrow">Or start from one of these</span>
            {/* One column on a narrow screen and two on a wide one. Never three:
                each card is a SENTENCE, and a third column is what turns a
                sentence into two lines of six words. */}
            <div className="grid gap-2 sm:grid-cols-2">
              {OPENINGS.map((opening) => (
                <Opening key={opening.title} {...opening} onPick={() => start(opening.prompt)} />
              ))}
            </div>
          </div>

          {/* Where the box is. It is at the bottom of the window and it already
              has the caret, so this is a label for something the reader is
              probably already typing into — which is why it is one quiet line
              and not an instruction. */}
          <p className="subtle m-0 inline-flex items-center gap-1.5 text-[12.5px]">
            <ArrowDown className="h-3.5 w-3.5 shrink-0" weight="bold" aria-hidden />
            Type it in the box below — @ points at an account, a bill, a customer.
          </p>
        </div>
      )}
    </Page>
  );
}

/** One opening, as a card you press. The title is what it IS and the prompt
 *  underneath is what will actually be sent, shown in full rather than
 *  truncated: a suggestion whose text you cannot read before pressing it is a
 *  suggestion you have to press to evaluate. */
function Opening({
  title,
  prompt,
  onPick,
}: {
  title: string;
  prompt: string;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onPick}
      // `.surface` carries its own border, so this is the panel every other
      // card in the app is — it just happens to be pressable.
      className="surface flex cursor-pointer flex-col gap-1 px-4 py-3 text-left transition-[background,border-color] duration-200 hover:border-[var(--line)] hover:bg-[rgba(var(--ink-rgb),0.03)]"
    >
      <span className="text-[13.5px] font-medium">{title}</span>
      <span className="subtle text-[12.5px] leading-[1.5]">{prompt}</span>
    </button>
  );
}
