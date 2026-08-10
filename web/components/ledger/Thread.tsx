"use client";

// The two things both message screens need to agree on: whose move it is, and
// how long ago something was said. Shared rather than written twice because a
// list and a conversation disagreeing about either is the kind of small lie
// that makes a product feel unreliable.

import type { Thread } from "@/lib/ledger/types";
import { Chip } from "@/components/shell/Page";

/**
 * WHOSE MOVE IT IS, in the reader's own terms.
 *
 * The reader of this app is the client, always, so `waiting_on` is rendered as
 * "you" and "them" rather than as the API's `client`/`firm`. Saying "waiting on
 * client" to the client would be the API's vocabulary leaking through a screen
 * written for somebody who has never seen it.
 */
export function WaitingChip({ thread }: { thread: Thread }) {
  if (thread.status === "resolved") return <Chip tone="success">Done</Chip>;
  return thread.waiting_on === "client" ? (
    <Chip tone="accent">Your turn</Chip>
  ) : (
    // Deliberately quiet. It is genuinely not the reader's problem, and a
    // coloured chip on every thread they are waiting for would drown the ones
    // that are.
    <Chip>With your bookkeeper</Chip>
  );
}

/**
 * How long ago, roughly.
 *
 * Rough on purpose: the exact minute a message landed is never what the reader
 * wants from a list, and `instant()` — which this app uses for everything an
 * auditor might check — would put a timestamp of the same weight on every row.
 * The full instant is still on the message itself in the thread.
 */
export function relativeTime(iso: string): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "";
  const seconds = Math.max(0, (Date.now() - at) / 1000);

  if (seconds < 90) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  const weeks = Math.round(days / 7);
  if (weeks < 5) return `${weeks} ${weeks === 1 ? "week" : "weeks"} ago`;
  const months = Math.round(days / 30);
  if (months < 12) return `${months} ${months === 1 ? "month" : "months"} ago`;
  const years = Math.round(days / 365);
  return `${years} ${years === 1 ? "year" : "years"} ago`;
}
