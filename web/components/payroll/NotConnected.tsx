"use client";

// What a payroll screen says when there is no engine behind it.
//
// One component rather than a paragraph on each screen, because it is the state
// three of them can be in and the sentence has to be the same one every time —
// it is the answer to "why is this empty", and two different answers to that
// question read as two different problems.
//
// TWO STATES, and they are not the same:
//
//   nothing stored   no token at all; nothing here has ever worked
//   INCOMPLETE       a token is held but no payroll was chosen on it, which
//                    reads to Ason as "which one?" and to a person as
//                    "connected". Saying "not connected" here would send
//                    somebody looking for a token they have already pasted.

import Link from "next/link";
import { Plugs } from "@phosphor-icons/react";
import { useEntityId, useOrganization } from "@/lib/ledger/client";
import { href } from "@/lib/ledger/paths";
import { Empty } from "@/components/shell/Page";

export function NotConnected({
  incomplete = false,
  /**
   * A line, not a panel.
   *
   * The full-height version is an EMPTY STATE and belongs on a screen that has
   * nothing else — Periods, which cannot show a month without the engine. On
   * the runs list it was wrong: that page has the posted months on it, the
   * figures are real, and a panel that size above them reads as "this is
   * broken" when the honest message is "there is one more thing you could
   * connect". Same words, a tenth of the room.
   */
  compact = false,
}: {
  incomplete?: boolean;
  compact?: boolean;
}) {
  const organization = useOrganization();
  const entityId = useEntityId();
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;

  if (compact) {
    return (
      <div className="surface px-4 py-3 flex items-center gap-3">
        <Plugs weight="duotone" className="w-[18px] h-[18px] shrink-0" style={{ color: "var(--steel)" }} />
        {/* The rows underneath are the BOOKS' own record — a posted run, a
            synced copy of the people — and they render with or without an
            engine behind them. Somebody has therefore already reached Ason from
            somewhere: the CLI connector holds its own token in `.env.local`,
            and so does anything else driving the API. Saying only "not
            connected" over a full table reads as a contradiction, so the line
            says which of the two is missing. */}
        <p className="subtle m-0 flex-1 min-w-0">
          {incomplete
            ? "An Ason token is held for these books, but no payroll is chosen on it — so nothing live can be read."
            : "These rows are the books' own record, imported by a connector holding its own token. Connecting Ason here is what makes the live month, the people and their blockers readable from these screens."}
        </p>
        {scope && (
          <Link
            href={href(scope, "/payroll/connect")}
            className="link text-[13px] font-medium shrink-0"
          >
            {incomplete ? "Choose the payroll" : "Connect Ason"}
          </Link>
        )}
      </div>
    );
  }

  return (
    <Empty
      title={incomplete ? "No payroll chosen yet" : "Payroll isn't connected"}
      hint={
        incomplete
          ? "An Ason token is held for these books, but it has not been pointed at one of the tenant's payrolls — so there is nothing to read."
          : "These screens read live from Ason, the engine that computes the wages. Connect it once and the people, the periods and the figures appear; nothing is computed here."
      }
      action={
        scope && (
          <Link
            href={href(scope, "/payroll/connect")}
            className="btn-primary inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-[13px] font-medium no-underline"
          >
            {incomplete ? "Choose the payroll" : "Connect Ason"}
          </Link>
        )
      }
    />
  );
}
