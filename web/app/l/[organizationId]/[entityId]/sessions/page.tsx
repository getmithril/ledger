"use client";

// Everything that has been asked of the agent, and how it went.
//
// A RECORD, not a place to start from. The box you ask in is docked at the
// bottom of every screen (`components/ledger/Composer.tsx`), so this page has
// no composer of its own — one control for one act, and the one that is always
// on screen wins. What is left is the list, which is what somebody comes here
// for: finding the session from March where the VAT return was filed.

import Link from "next/link";
import { useCan, useEntityId, useLedger, useOrganization } from "@/lib/ledger/client";
import { SESSIONS, api, href } from "@/lib/ledger/paths";
import type { AgentSession, Page as PageEnvelope } from "@/lib/ledger/types";
import { Empty, Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { TableSkeleton } from "@/components/ledger/Table";
import { SessionChip } from "@/components/ledger/Session";
import { relativeTime } from "@/components/ledger/Thread";

export default function SessionsPage() {
  const entityId = useEntityId();
  const organization = useOrganization();
  const can = useCan();

  const path = entityId ? api(entityId, SESSIONS) : null;
  const result = useLedger<PageEnvelope<AgentSession>>(path);

  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;

  return (
    <Page
      title="Sessions"
      icon={SECTION_ICONS.sessions}
      description="Ask whoever keeps these books to do something, and see what they did."
    >
      <div className="flex flex-col gap-5">
        {/* The composer renders nothing at all for somebody who may only read,
            so without this the box would simply be missing and the reason for
            it would be nowhere on screen. */}
        {!can("books.write") && (
          <p className="surface m-0 px-4 py-3 subtle">
            You have read-only access to these books, so you can read what the agent has done but
            not set it working. Whoever gave you access can change that.
          </p>
        )}

        <Loaded result={result} skeleton={<TableSkeleton cols={2} rows={4} />}>
          {(page) =>
            page.data.length === 0 ? (
              <Empty
                title="Nothing has been asked yet"
                hint="Sessions you start show up here — what you asked, what came back, and when."
              />
            ) : (
              <div className="flex flex-col gap-2">
                {page.data.map((session, i) => (
                  <Link
                    key={session.id}
                    href={scope ? href(scope, `/sessions/${session.id}`) : "#"}
                    className="card card--hover list-row-enter flex flex-col gap-1.5 px-4 py-3 no-underline"
                    style={{ ["--row-i" as string]: i }}
                  >
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">
                        {session.title}
                      </span>
                      <SessionChip status={session.status} />
                    </div>
                    {/* The answer, or why there isn't one. A row with neither is
                        one still working, and the chip has already said so. */}
                    {(session.answer_preview || session.error) && (
                      <p
                        className="subtle m-0 line-clamp-2"
                        style={session.error ? { color: "var(--red)" } : undefined}
                      >
                        {session.answer_preview ?? session.error}
                      </p>
                    )}
                    <span className="subtle text-[12px]">
                      {relativeTime(session.created_at)} · {session.opened_by}
                    </span>
                  </Link>
                ))}
              </div>
            )
          }
        </Loaded>
      </div>
    </Page>
  );
}
