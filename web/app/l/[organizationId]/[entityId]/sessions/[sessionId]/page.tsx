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

import { use, useCallback, useEffect, useRef, type Ref } from "react";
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
import { Page, usePageScroll } from "@/components/shell/Page";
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
    // The sidebar's list carries this session's state too, and it is not on
    // this page.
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
      // No "all sessions" link under the title: every session on these books is
      // already in the sidebar, beside this one and lit on the row you are
      // reading. A link back to a list that is permanently on screen is a link
      // to where you already are.
      description={
        scope ? (
          <Link href={href(scope)} className="link inline-flex items-center gap-1.5">
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to the books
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

  // ONE LIST, the opening question included. It is the same bubble as every
  // later one and the only thing that made it a special case was where it is
  // stored, which is not a distinction the reader has.
  const said = [{ role: "user", text: session.prompt, is_error: false }, ...turns];
  const latest = said.reduce((at, turn, i) => (turn.role === "user" ? i : at), 0);
  const { list, ask, room } = useRoomForTheAnswer(said.filter((t) => t.role === "user").length);

  return (
    <div ref={list} className="flex flex-col gap-5">
      {said.map((turn, i) =>
        turn.role === "user" ? (
          // The one the room is measured from — the last thing asked, whether
          // that is the question that opened the session or the ninth follow-up.
          <Asked key={i} prompt={turn.text} ref={i === latest ? ask : undefined} />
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

      {/* The room. Empty, unmeasured until something is asked, and it marks the
          end of the conversation for whatever measures it then. */}
      <div ref={room} aria-hidden />
    </div>
  );
}

/** How far under the top of the scroll box a question parks. Enough that it is
 *  not touching the edge; not so much that it spends height the answer is about
 *  to want. */
const PARK = 16;

/**
 * Send a question to the top of the screen, and hold the rest of the screen
 * empty under it for the answer.
 *
 * WHY THE ROOM. Ask a follow-up at the bottom of a long conversation and the
 * answer is written below the fold, off screen, under a question that is also
 * off screen — so the one thing you did lands where you cannot see it and the
 * page appears not to have taken it. Every chat solves this the same way: the
 * question goes to the top and blank space is added below so that it can get
 * there, and the answer then fills that space rather than pushing everything up
 * from underneath.
 *
 * THE SPACE IS SET ON THE ELEMENT, not held in state. It is recomputed on every
 * turn the agent produces — shrinking by exactly what the answer just added, so
 * that nothing under it moves — and a re-render per measurement would fight the
 * scroll position it is trying to keep still. React owns what the conversation
 * says; this owns one height.
 *
 * IT IS ONLY EVER ADDED AFTER A QUESTION IS ASKED. Arriving at an old session
 * scrolls nothing and adds nothing: moving the scroll position of a page
 * somebody is already reading is taking the one control they were using.
 */
function useRoomForTheAnswer(questions: number) {
  const box = usePageScroll();
  /** The conversation, the question the room is measured from, and the room. The
   *  question is marked rather than the block below it wrapped in an element of
   *  its own: a wrapper that starts at the LAST question moves half the
   *  conversation into a different parent every time one is asked, and React
   *  answers that by rebuilding all of it. */
  const list = useRef<HTMLDivElement>(null);
  const ask = useRef<HTMLDivElement>(null);
  const room = useRef<HTMLDivElement>(null);
  /** Whether a question has been parked at the top. Until one has, this hook
   *  does nothing at all. */
  const parked = useRef(false);
  const asked = useRef(questions);

  const measure = useCallback(() => {
    const scroll = box?.current;
    if (!parked.current || !scroll || !ask.current || !room.current) return;
    // The question and everything written under it, measured between the two
    // marks rather than from an element that holds them — the room itself sits
    // below the second mark, so its own height is not in this and setting it
    // cannot feed back into it.
    const written =
      room.current.getBoundingClientRect().top - ask.current.getBoundingClientRect().top;
    // What is left of the screen once that has taken its share. It reaches zero
    // as the answer grows past the fold, which is the point at which a
    // conversation goes back to behaving like a page.
    const spare = Math.max(0, scroll.clientHeight - written - PARK);
    // Written only when it actually moves. This runs from a ResizeObserver whose
    // subject contains the element being sized, so an unconditional write would
    // be a resize of its own and every measurement would cost a second pass.
    if (Math.abs(spare - room.current.offsetHeight) < 1) return;
    room.current.style.height = `${spare}px`;
  }, [box]);

  useEffect(() => {
    const grew = questions > asked.current;
    asked.current = questions;
    const scroll = box?.current;
    if (!grew || !scroll || !ask.current) return;

    parked.current = true;
    // The room first: a scroll cannot reach a position the page is not tall
    // enough to hold, and the browser would silently stop short of it.
    measure();
    const frame = requestAnimationFrame(() => {
      const question = ask.current;
      if (!question) return;
      const top =
        scroll.scrollTop +
        question.getBoundingClientRect().top -
        scroll.getBoundingClientRect().top -
        PARK;
      scroll.scrollTo({
        top,
        // The same setting `globals.css` honours for every other animation in
        // the app. Somebody who has asked for less motion gets the position
        // without the journey.
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "auto"
          : "smooth",
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [questions, box, measure]);

  // Re-measured as the answer arrives — turn by turn, and as a re-flowed window
  // changes what "the rest of the screen" means. Watching the conversation
  // rather than running a timer is what keeps the room and the text it is making
  // room for in step: the answer grows by exactly what the room gives up, so
  // nothing below either of them moves and the question stays where it was put.
  useEffect(() => {
    const scroll = box?.current;
    const conversation = list.current;
    if (!scroll || !conversation) return;
    const observer = new ResizeObserver(measure);
    observer.observe(conversation);
    observer.observe(scroll);
    return () => observer.disconnect();
  }, [box, measure]);

  return { list, ask, room };
}

function Asked({ prompt, ref }: { prompt: string; ref?: Ref<HTMLDivElement> }) {
  return (
    <div ref={ref} className="flex justify-end">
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
