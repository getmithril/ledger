"use client";

// The parts both session screens need to agree on: how a session's state is
// said, how long it has been going, and when to stop asking. Shared rather than
// written twice, for the same reason `Thread.tsx` is — a list and a detail page
// disagreeing about whether something finished is a small lie that makes the
// whole product feel unreliable.
//
// The box you type into is NOT here any more. It is docked in the shell
// (`components/ledger/Composer.tsx`), on every screen, so that asking for
// something never begins with a navigation.

import { useEffect, useRef, useState } from "react";
import type { AgentSession, AgentSessionStatus } from "@/lib/ledger/types";
import { Chip } from "@/components/shell/Page";

/**
 * How a session is going, in the reader's terms rather than the API's.
 *
 * `expired` is the one worth care. It does NOT mean the run failed — it means
 * the deadline passed with nothing back, and the agent may well still be
 * working. Saying "failed" there would be a lie the reader would act on.
 */
export function SessionChip({ status }: { status: AgentSessionStatus }) {
  if (status === "running") return <Chip tone="accent">Working…</Chip>;
  if (status === "completed") return <Chip tone="success">Answered</Chip>;
  if (status === "expired") return <Chip tone="warn">Took too long</Chip>;
  return <Chip tone="danger">Didn&apos;t finish</Chip>;
}

/**
 * How long a session has been going, counted here rather than fetched.
 *
 * A run takes anywhere from three seconds to half an hour, and a screen that
 * says only "Working…" for twenty minutes is indistinguishable from one that
 * has hung. This is the cheapest honest answer to "is anything happening": the
 * number goes up.
 */
export function Elapsed({ since }: { since: string }) {
  const start = Date.parse(since);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  if (Number.isNaN(start)) return null;
  const seconds = Math.max(0, Math.round((now - start) / 1000));
  const shown =
    seconds < 60
      ? `${seconds}s`
      : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
  return (
    <span className="subtle text-[12px] tabular-nums" style={{ fontFamily: "var(--font-mono)" }}>
      {shown}
    </span>
  );
}

/**
 * Keep a running session's screen current, by re-reading it.
 *
 * IT DRIVES NOTHING. It used to: this hook called a route that put the
 * question to the agent host, polled the run and wrote the answer back — which
 * meant a session only progressed while somebody had its page open, and the
 * work stopped when the tab closed. That job moved to `convex/agent.ts` and the
 * `brain` component, where it runs on a schedule and does not care who is
 * watching.
 *
 * What is left is an ordinary read of `/v1`, costing one cheap request every few
 * seconds against Ledger itself — no agent host, nothing metered. Close the tab
 * and the only thing that stops is the screen updating; the answer still lands.
 *
 * A CHAIN OF TIMEOUTS rather than an interval, so a slow read cannot stack up:
 * each re-read schedules the next when it lands. `onSettled` fires once, on the
 * transition out of `running`, for the caller that wants to refresh whatever
 * else on the page went stale.
 */
export function useFollowWhileRunning({
  session,
  reload,
  onSettled,
}: {
  session: AgentSession | undefined;
  reload: () => void;
  onSettled: (session: AgentSession) => void;
}) {
  const running = session?.status === "running";
  // Held in refs so a new closure every render does not restart the chain.
  const settled = useRef(onSettled);
  settled.current = onSettled;
  const again = useRef(reload);
  again.current = reload;
  const wasRunning = useRef(false);

  useEffect(() => {
    if (!running) {
      // Only on the transition, and only if we saw it running — otherwise
      // opening a finished session would fire this on arrival.
      if (wasRunning.current && session) {
        wasRunning.current = false;
        settled.current(session);
      }
      return;
    }
    wasRunning.current = true;
    const timer = setTimeout(() => again.current(), POLL_MS);
    return () => clearTimeout(timer);
  }, [running, session]);
}


/** Often enough that a short run feels immediate, seldom enough that a long one
 *  is not a request every second for half an hour. Cheap either way now: this is
 *  a read of Ledger, not a call to anything that bills. */
const POLL_MS = 3000;
