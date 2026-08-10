"use client";

// One session: what was asked, and what came back.
//
// It reads like the conversation it is — the question as a bubble on the right,
// what the agent said as prose on the left — and for the same reason the
// messages screen does it that way: "which of these did I write" has to be
// answerable without reading a word.
//
// TURNS ARRIVE AS THEY HAPPEN, over a subscription (`agent.watch`) rather than a
// poll. The agent host still answers a TURN when it is done — there is no
// token-by-token stream — but a long run says several things on the way, and
// waiting until the end to show any of them is what made this screen feel dead.
// Within a turn there are still exactly two honest things to show: that it is
// working, and how long for. A fake progress bar over an unknown duration would
// be worse than the clock, which is at least true.
//
// Leave the page while a run is going and nothing is lost — the session is
// recorded and the deployment drives it, not this tab. That is the whole reason
// the answer is written to Ledger rather than held in the browser that asked.

import { use, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft } from "@phosphor-icons/react";
import {
  useEntityId,
  useLedger,
  useLedgerInvalidate,
  useOrganization,
} from "@/lib/ledger/client";
import { SESSIONS, api, href } from "@/lib/ledger/paths";
import type { AgentSessionDetail } from "@/lib/ledger/types";
import { instant } from "@/lib/ledger/format";
import { Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { TableSkeleton } from "@/components/ledger/Table";
import { Markdown } from "@/components/ledger/Markdown";
import { Elapsed, SessionChip } from "@/components/ledger/Session";
import { useQuery } from "convex/react";
import { api as ledgerApi } from "@ledger/_generated/api";

export default function SessionPage({
  params,
}: {
  params: Promise<{ organizationId: string; entityId: string; sessionId: string }>;
}) {
  const { sessionId } = use(params);
  const entityId = useEntityId();
  const organization = useOrganization();
  const invalidate = useLedgerInvalidate();

  const path = entityId ? api(entityId, `/sessions/${sessionId}`) : null;
  const result = useLedger<AgentSessionDetail>(path);
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;

  /**
   * The live view, pushed.
   *
   * `result` is the recorded session over `/v1` — the prompt, the title, the
   * cost, everything an auditor reads. `live` is a subscription to the same
   * session's state on the deployment, which arrives the moment it changes:
   * each turn as the agent produces it, and the status the instant it settles.
   *
   * Two sources on one screen is usually a smell. Here it is the split the rest
   * of this app is built on — the API answers what happened, and this answers
   * what is happening — and the second one is deliberately incapable of telling
   * you anything the first will not confirm.
   */
  const live = useQuery(
    ledgerApi.agent.watch,
    result.data?.status === "running" ? { sessionId } : "skip",
  );

  const reload = result.reload;
  const settled = useCallback(() => {
    reload();
    // The lists in the sidebar and on the index both carry this session's
    // state, and neither is on this page.
    if (!entityId) return;
    invalidate(api(entityId, SESSIONS));
    // A session that wrote to the books moved every figure on every other
    // screen. We cannot know which, so the one number the shell shows is
    // dropped and re-read rather than left saying something that was true
    // before the agent started.
    invalidate(api(entityId, "/overview"));
  }, [reload, entityId, invalidate]);

  // The transition out of `running`, seen once. The subscription reports it the
  // instant it happens; this is what turns that into a re-read of the record,
  // which is where the answer, the cost and the final transcript actually live.
  const wasRunning = useRef(false);
  useEffect(() => {
    if (!live) return;
    if (live.status === "running") {
      wasRunning.current = true;
      return;
    }
    if (!wasRunning.current) return;
    wasRunning.current = false;
    settled();
  }, [live, settled]);

  return (
    <Page
      title={result.data?.title ?? "Session"}
      icon={SECTION_ICONS.sessions}
      description={
        scope ? (
          <Link href={href(scope, "/sessions")} className="link inline-flex items-center gap-1.5">
            <ArrowLeft className="w-3.5 h-3.5" />
            All sessions
          </Link>
        ) : undefined
      }
      actions={result.data ? <SessionChip status={result.data.status} /> : undefined}
    >
      <Loaded result={result} skeleton={<TableSkeleton cols={1} rows={4} />}>
        {(session) => (
          <div className="flex flex-col gap-5">
            <Facts session={session} />
            <Conversation session={session} live={live?.turns} />
          </div>
        )}
      </Loaded>
    </Page>
  );
}

function Facts({ session }: { session: AgentSessionDetail }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 subtle text-[12.5px]">
      <span>Started {instant(session.created_at)}</span>
      <span aria-hidden>·</span>
      <span>by {session.opened_by}</span>
      {session.status === "running" ? (
        <>
          <span aria-hidden>·</span>
          <Elapsed since={session.created_at} />
        </>
      ) : (
        session.finished_at && (
          <>
            <span aria-hidden>·</span>
            <span>finished {instant(session.finished_at)}</span>
          </>
        )
      )}
      {/* Not money that moves through these books — it belongs to running the
          agent, not to the company — so it is stated quietly and never in minor
          units like everything else on screen. */}
      {typeof session.cost_usd === "number" && session.cost_usd > 0 && (
        <>
          <span aria-hidden>·</span>
          <span>${session.cost_usd.toFixed(3)}</span>
        </>
      )}
    </div>
  );
}

function Conversation({
  session,
  live,
}: {
  session: AgentSessionDetail;
  /** Turns from the subscription, while the run is going. Absent once it has
   *  settled, at which point the recorded transcript is the better source — it
   *  is the one that survives a reload. */
  live?: Array<{ role: string; text: string; isError?: boolean; at: string }>;
}) {
  // The live turns while there are any, the stored ones after. Both carry the
  // opening question back as the first user turn, and rendering it would put
  // the reader's own words on the screen above their own words.
  const all = live?.length
    ? live.map((t) => ({ role: t.role, text: t.text, is_error: t.isError, at: t.at }))
    : (session.transcript ?? []);
  const turns = all.filter(
    (t, i) => !(i === 0 && t.role === "user" && t.text.trim() === session.prompt.trim()),
  );

  return (
    <div className="flex flex-col gap-5">
      <Asked prompt={session.prompt} />

      {turns.map((turn, i) =>
        turn.role === "user" ? (
          <Asked key={i} prompt={turn.text} />
        ) : (
          <div
            key={i}
            className="text-[13.5px]"
            style={turn.is_error ? { color: "var(--red)" } : undefined}
          >
            <Markdown>{turn.text}</Markdown>
          </div>
        ),
      )}

      {/* When the run finished but the host gave us no transcript, `answer` is
          all there is — and it is the part that matters, so it is shown rather
          than an empty conversation. */}
      {turns.length === 0 && session.answer && (
        <div className="text-[13.5px]">
          <Markdown>{session.answer}</Markdown>
        </div>
      )}

      {session.status === "running" && <Working />}

      {session.error && (
        <p
          className="m-0 rounded-xl px-3.5 py-2.5 text-[13px]"
          style={{
            color: "var(--red)",
            background: "color-mix(in oklab, var(--red) 8%, transparent)",
            border: "1px solid color-mix(in oklab, var(--red) 25%, transparent)",
          }}
        >
          {session.error}
        </p>
      )}

      {session.status === "expired" && !session.error && (
        <p className="surface m-0 px-4 py-3 subtle">
          Nothing came back before the deadline. The agent may still be working — this page picks
          the answer up if it arrives.
        </p>
      )}
    </div>
  );
}

function Asked({ prompt }: { prompt: string }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md border border-[var(--line)] bg-[var(--surface)] px-4 py-2.5 text-[13.5px]">
        {prompt}
      </div>
    </div>
  );
}

/** Three dots and nothing else. There is no progress to report — the agent host
 *  says nothing until it is done — and inventing some would be a lie the reader
 *  would plan around. */
function Working() {
  return (
    <div className="flex items-center gap-1.5" aria-label="Working" role="status">
      {[0, 1, 2].map((n) => (
        <span
          key={n}
          className="w-1.5 h-1.5 rounded-full animate-pulse"
          style={{ background: "var(--steel)", animationDelay: `${n * 0.18}s` }}
        />
      ))}
    </div>
  );
}
