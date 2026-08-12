// Fitting a session's timeline into one record.
//
// A transcript is a field on the `agentSessions` row, and it now holds more
// than prose: every tool call the agent made and every result it got back, so
// that "what did this agent actually do to my books" is answerable from the
// record rather than only from a screen that happened to be open. That is the
// right thing to keep and it is also a lot of bytes, and a Convex document is
// capped at a megabyte — so something has to decide what gives.
//
// PROSE NEVER GIVES. It is what the session IS; the machinery is how it got
// there. Everything below trims the machinery and leaves the conversation
// alone, and where it cannot fit even so, it says so in the transcript rather
// than quietly returning a shorter one.
//
// Pure, and here rather than in `convex/agent.ts`, so the arithmetic that
// decides what is thrown away permanently is covered by the unit suite.

/** A turn as it is kept. Structural rather than `Doc<"agentSessions">` so this
 *  module stays free of the schema and the generated types — the schema is what
 *  conforms, and `convex/agent.ts` is where the two are checked against each
 *  other. */
export type Turn = {
  role: string;
  text: string;
  isError?: boolean;
  at: string;
  /** `text` | `tool_use` | `tool_result` | `thinking` | `span`. Absent means
   *  prose, which is what every row written before the timeline existed is. */
  kind?: string;
  toolName?: string;
  toolUseId?: string;
  durationMs?: number;
};

export const isProse = (t: { kind?: string }) => (t.kind ?? "text") === "text";

/**
 * How much of a tool call's input or output is worth keeping FOREVER.
 *
 * The agent host already truncates these at 4000 characters, and this is a
 * second, harder cut, because the two answer different questions. There, a long
 * output is being shown to somebody watching it happen. Here it is being
 * written into a row that has to hold the whole conversation and be served on
 * every read of the session for as long as the books exist.
 *
 * A tool row earns its place by saying WHICH tool ran, on what, and how it came
 * out. The first fifteen hundred characters say that; character three thousand
 * of a trial-balance dump does not.
 */
export const TOOL_TEXT_MAX = 1500;

/**
 * The whole transcript's budget.
 *
 * Not a preference — it is the difference between a long run being recorded and
 * a long run failing to be recorded at all, which is the worst outcome for the
 * one field somebody reaches for when they want to know what an agent did.
 *
 * Well under the megabyte on purpose: the prompt, the answer and the document
 * ids share the row.
 */
export const TRANSCRIPT_BYTES_MAX = 600_000;

/**
 * Fit the timeline into a row.
 *
 * Each tool row is cut to `TOOL_TEXT_MAX`; if the whole thing is still too big,
 * the OLDEST tool rows go until it fits. Oldest rather than newest because
 * somebody arriving at a finished session is asking "what did it just do" —
 * the last calls are the ones the answer rests on.
 *
 * WHAT WENT IS SAID. A transcript that quietly has holes in it is worse than
 * one that admits to them: the point of keeping it is that it can be trusted to
 * be complete, and where it cannot be, it should be the thing that tells you.
 */
export function fit(turns: Turn[]): Turn[] {
  const trimmed: Turn[] = turns.map((t) =>
    isProse(t) || t.text.length <= TOOL_TEXT_MAX
      ? t
      : { ...t, text: `${t.text.slice(0, TOOL_TEXT_MAX)}\n…[truncated]` },
  );

  // MEASURED ONCE, PER ROW, and then only subtracted from. This ran by
  // re-serialising the whole array after every drop, which is quadratic — and
  // the case that triggers dropping at all is by definition the longest
  // transcript, so the slowest path was reserved for the biggest input, inside
  // a mutation with a time limit. `+1` per row covers its separating comma;
  // `2` is the enclosing brackets.
  const sizes = trimmed.map((t) => JSON.stringify(t).length + 1);
  let total = sizes.reduce((sum, n) => sum + n, 2);
  if (total <= TRANSCRIPT_BYTES_MAX) return trimmed;

  // The note that replaces what goes has to fit in the budget too, so its cost
  // is charged before anything is measured against it.
  const note = (n: number): Turn => ({
    role: "assistant",
    kind: "span",
    toolName: "elided",
    text:
      `${n} earlier tool ${n === 1 ? "call was" : "calls were"} dropped: ` +
      `this session's timeline was larger than one record can hold.`,
    at: trimmed.find((t) => !isProse(t))?.at ?? trimmed[0]?.at ?? "",
  });
  total += JSON.stringify(note(trimmed.length)).length + 1;

  const gone = new Set<number>();
  for (let i = 0; i < trimmed.length && total > TRANSCRIPT_BYTES_MAX; i++) {
    // Only ever a tool row. Dropping what the agent SAID to save space would be
    // trading the record for the receipts — so if prose is all that is left,
    // this runs out of candidates and stops, over budget and honest about it.
    if (isProse(trimmed[i])) continue;
    gone.add(i);
    total -= sizes[i];
  }

  if (gone.size === 0) return trimmed;
  return [note(gone.size), ...trimmed.filter((_, i) => !gone.has(i))];
}
