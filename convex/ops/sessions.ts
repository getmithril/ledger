// Sessions of agent work, kept.
//
// `/status` is the prose a session leaves behind for the next one, and it is a
// compression on purpose — a briefing nobody reads is worse than no briefing.
// This is the other half: the sessions themselves, so that "what was this agent
// actually asked, and what did it say back" has an answer that does not depend
// on somebody having summarised it well.
//
// WHY THIS IS IN THE API AND NOT IN THE APP. The obvious place for a chat
// transcript is wherever the chat UI keeps its state, and that would have been
// wrong here for the reason `web/scripts/architecture.test.mjs` exists: a screen
// that reads something this API cannot serve is a screen the agent interface
// never grew to match. The UI in this repo is the most demanding consumer of
// `/v1`, and it stays that way only if it has no side door. So a session is a
// resource, and the app reads it the same way anything else would.
//
// NOTHING HERE RUNS AN AGENT, and that is the load-bearing sentence in this
// file. Ledger holds books; the agent lives on another host entirely. The write
// path is therefore in two parts — POST records the question, PATCH records the
// answer — and if that reads like an odd shape for an API, it is the honest one:
// the alternative is a `POST /sessions` that blocks for half an hour on a third
// party and calls itself bookkeeping.
//
// This is the same discipline as `ops/credentials.ts`, which holds a token for
// bexio and calls bexio never. Ledger stores what happened. It does not go and
// make it happen.
//
// WHAT CHANGED, AND WHAT DID NOT. A deployment may now install the `brain`
// component and hold an agent-host credential, so the old wording here — that
// the credential is one "this deployment never sees" — is no longer true of
// every deployment. The sentence above still is: no operation in this file
// reaches for a host, `/v1` cannot start a run, and a session recorded through
// this API starts nothing. Delivery is scheduled at the write BOUNDARY
// (`convex/dispatch.ts`) and carried out by `convex/agent.ts`, which is the only
// file in this repo that knows an agent host exists — and which does nothing at
// all on a deployment that has not installed the component.
//
// A SESSION IS A CONVERSATION, not one question. `POST …/sessions/{id}/messages`
// asks the same session something else: the question is appended, the session
// goes back to `running`, and the agent answers it knowing what it did on the
// previous turn. One question at a time, and never after it expired — both
// refusals are in `askAgentSession`, with the reasons.
//
// `transcript` is still one field on the row rather than a table of its own,
// and it is now carrying more than it was: a turn is what the agent SAID or how
// it got there — a tool call, its result, the reasoning between them — with
// `kind` telling them apart. That is what makes "what did this agent do to my
// books" answerable from the record rather than only from the audit log, and it
// is the same argument as keeping the transcript at all: an agent's claim and
// the evidence for it belong in the same place.
//
// It also moves the day this becomes a table a lot closer. A conversation of
// prose is tens of rows; the same conversation with its machinery is hundreds,
// and `convex/agent.ts` already trims against a byte budget to keep one session
// inside one document. When that trimming starts losing things worth keeping,
// the field becomes a table — and nothing in the shape below has to change for
// it, because a turn is already a flat record with an `at`.

import type { Doc, Id } from "../_generated/dataModel";
import { fail } from "../lib/errors";
import { newId } from "../lib/ids";
import { asObject, enumOf, optNum, optStr, rejectUnknown, str } from "../lib/request";
import { audit } from "../model/audit";
import { loadEntity, requireScope, type ReadCtx, type WriteCtx } from "../model/context";
import { pageOf, readLimit } from "../model/paginate";
import { agentSessionOut, agentSessionDetailOut } from "../model/serialize";
import { assertDocuments } from "./documents";
import type { OpInput } from "./types";

const PROMPT_MAX = 100_000;
const TITLE_MAX = 300;
const ANSWER_MAX = 400_000;
/**
 * Enough turns to be the record, few enough that one session cannot be a
 * denial of service against the row size limit.
 *
 * IT COUNTS TOOL CALLS NOW, which is why it is not 500 any more. A turn used to
 * be a paragraph somebody wrote or read, and a conversation of five hundred of
 * those is a working week. A turn is now also every call the agent made and
 * every result it got back — an ordinary reconciliation is a hundred rows — so
 * at the old cap a session doing real work would run out of transcript after a
 * handful of questions and start refusing follow-ups. That would be this limit
 * enforcing something nobody chose.
 *
 * Size is bounded separately and better, by `fit` in `convex/agent.ts`, which
 * trims against a byte budget rather than a row count. This stays as the guard
 * on the `/v1` write path, where the caller is not us.
 */
const TRANSCRIPT_MAX = 4000;

const STATUSES = ["running", "completed", "failed", "expired"] as const;
type Status = (typeof STATUSES)[number];

/** A list row shows the question, so the question has to fit on one. Derived
 *  rather than asked for, because a caller made to invent a title invents a bad
 *  one — the first line of what they actually asked is better than that. */
function titleFrom(prompt: string): string {
  const flat = prompt.replace(/\s+/g, " ").trim();
  if (flat.length <= 80) return flat;
  // Break on a word if there is one to break on, so a title does not end
  // mid-syllable.
  const cut = flat.slice(0, 80);
  const space = cut.lastIndexOf(" ");
  return `${(space > 40 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

// ------------------------------------------------------------------ reading

export async function listAgentSessions(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const q = input.query;

  let rows = await ctx.db
    .query("agentSessions")
    .withIndex("by_entity", (qq) => qq.eq("entityId", entity._id))
    .collect();

  // Everything by default, unlike threads. A settled conversation is noise in a
  // work queue; a finished session is the whole point of keeping them.
  if (q.status && q.status !== "all") {
    const status = enumOf(q, "status", STATUSES);
    rows = rows.filter((s) => s.status === status);
  }
  if (q.search) {
    const needle = q.search.toLowerCase();
    rows = rows.filter(
      (s) =>
        s.title.toLowerCase().includes(needle) ||
        s.prompt.toLowerCase().includes(needle) ||
        (s.answer ?? "").toLowerCase().includes(needle),
    );
  }

  // Newest first, and nothing else. A session is an event, and the only thing
  // anybody wants from a list of events is the recent ones.
  rows.sort((a, b) => b.createdAt - a.createdAt);
  return pageOf(rows.map(agentSessionOut), readLimit(q), q.cursor, (s) => s.id);
}

export async function getAgentSession(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const session = await loadSession(ctx, entity._id, input.params.sessionId);
  return agentSessionDetailOut(session);
}

// ------------------------------------------------------------------ writing

const OPEN_FIELDS = ["prompt", "title", "documents", "agent_chat_id", "agent_run_id"] as const;

/**
 * Record that a session was opened, and what it was asked.
 *
 * Written BEFORE the agent is reached, deliberately. A caller that records the
 * question first has a row to attach the answer to and a row that survives its
 * own crash; one that records afterwards loses every run that failed, which is
 * exactly the set somebody will later want to look at.
 */
export async function openAgentSession(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const body = asObject(input.body);
  rejectUnknown(body, OPEN_FIELDS, "POST /v1/entities/{entity}/sessions");

  const prompt = str(body, "prompt", { max: PROMPT_MAX });
  const publicId = newId("agentSession");

  // Checked before the row exists, so a session is never recorded naming a
  // document that isn't there. `assertDocuments` and not `attachDocuments`:
  // see the note on the schema field.
  const documents = await assertDocuments(ctx, entity._id, body.documents);

  await ctx.db.insert("agentSessions", {
    publicId,
    entityId: entity._id,
    prompt,
    documents: documents.length ? documents : undefined,
    // Outstanding beside the prompt they came with — see the schema note on why
    // the two document fields are not one.
    pendingDocuments: documents.length ? documents : undefined,
    // Recorded as OUTSTANDING, because nothing has been asked of anybody yet.
    // Whoever is driving the session picks this up, puts it to the agent host
    // and clears it — which is also what makes a question that was recorded and
    // then dropped on the floor visible rather than silent.
    pendingPrompt: prompt,
    title: optStr(body, "title", { max: TITLE_MAX }) ?? titleFrom(prompt),
    status: "running",
    agentChatId: optStr(body, "agent_chat_id"),
    agentRunId: optStr(body, "agent_run_id"),
    openedBy: ctx.auth.apiKeyName,
    createdDate: ctx.today,
    createdAt: ctx.now,
    updatedAt: ctx.now,
  });

  await audit(ctx, {
    entityId: entity._id,
    action: "session.open",
    resourceType: "agent_session",
    resourceId: publicId,
    summary: `Opened an agent session: "${titleFrom(prompt)}".`,
  });

  return await getAgentSession(ctx, { ...input, params: { ...input.params, sessionId: publicId } });
}

const ASK_FIELDS = ["prompt", "documents"] as const;

/**
 * Ask the same session something else.
 *
 * THE FOLLOW-UP, and the reason the note at the top of this file about "what is
 * not modelled" is shorter than it was. A session is a conversation now: the
 * question goes on the end of the transcript, the session goes back to
 * `running`, and the next turn is answered by the same agent, in the same run,
 * with everything it read and did on the previous one still in front of it.
 *
 * ONE QUESTION AT A TIME. A session that is still `running` refuses another —
 * the previous answer is what the next question is about, and a turn queued
 * behind an unfinished one is a turn asked into a context nobody can predict.
 * The agent hosts we drive refuse it at their end for the same reason; refusing
 * it here means the refusal reads in this API's own words rather than theirs.
 *
 * AN EXPIRED SESSION DOES NOT REOPEN either, and that is a different no: the run
 * behind it is gone, so a follow-up would be a first question wearing an old
 * conversation's clothes. Opening a new session says that plainly.
 */
export async function askAgentSession(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const session = await loadSession(ctx, entity._id, input.params.sessionId);
  const body = asObject(input.body);
  rejectUnknown(body, ASK_FIELDS, "POST /v1/entities/{entity}/sessions/{session}/messages");

  const prompt = str(body, "prompt", { max: PROMPT_MAX });
  const documents = await assertDocuments(ctx, entity._id, body.documents);

  if (session.status === "running") {
    fail("conflict", "That session is still working on the last question.", {
      field: "prompt",
      hint:
        "Wait for it to end — GET this session until `status` is no longer `running` — and ask " +
        "then. To ask something unrelated in the meantime, open a new session.",
      details: { session_id: session.publicId, status: session.status },
    });
  }
  if (session.status === "expired") {
    fail("conflict", "That session expired, and an expired session cannot be carried on.", {
      field: "prompt",
      hint: "Open a new one with POST /v1/entities/{entity}/sessions.",
      details: { session_id: session.publicId, status: session.status },
    });
  }

  const heldDocuments = [...(session.documents ?? []), ...documents];
  const turns = session.transcript ?? [];
  if (turns.length >= TRANSCRIPT_MAX) {
    fail("conflict", `That session already holds ${turns.length} turns; the limit is ${TRANSCRIPT_MAX}.`, {
      field: "prompt",
      hint: "Open a new session. A conversation this long has said the important part already.",
    });
  }

  await ctx.db.patch(session._id, {
    // Appended so the question is in the record even if it is never delivered —
    // the same reason opening one writes before it asks. The agent host's own
    // transcript replaces this wholesale when the answer lands, and it will
    // contain this turn, because the turn is what it was sent.
    transcript: [...turns, { role: "user", text: prompt, at: new Date(ctx.now).toISOString() }],
    pendingPrompt: prompt,
    // The record grows; the outstanding list is only this turn's. A follow-up
    // with no files clears the previous turn's rather than leaving them to be
    // uploaded a second time.
    documents: heldDocuments.length ? heldDocuments : undefined,
    pendingDocuments: documents.length ? documents : undefined,
    status: "running",
    // Cleared, both of them: they describe the turn that has just stopped being
    // the last one. The answer stays — it is the previous turn's, it is in the
    // transcript, and blanking it would empty the screen somebody is reading
    // while they wait.
    error: undefined,
    finishedAt: undefined,
    updatedAt: ctx.now,
  });

  await audit(ctx, {
    entityId: entity._id,
    action: "session.ask",
    resourceType: "agent_session",
    resourceId: session.publicId,
    summary: `Asked agent session "${session.title}" a follow-up: "${titleFrom(prompt)}".`,
  });

  return await getAgentSession(ctx, input);
}

const RECORD_FIELDS = [
  "status", "answer", "error", "transcript", "agent_chat_id", "agent_run_id", "cost_usd",
  "pending_prompt", "pending_documents",
] as const;

/**
 * Record how it went.
 *
 * Every field is optional because the caller learns them at different moments:
 * the run id comes back immediately, the answer minutes later, and a caller that
 * gave up waiting comes back with nothing but a status. Sending only what you
 * now know is the intended use, not a degenerate one.
 *
 * A FINISHED SESSION DOES NOT REOPEN. The agent host is polled, and a poll that
 * arrives late must not walk a completed session back to `running` — so the
 * status only ever moves forward, and a repeat of the same terminal state is a
 * no-op rather than an error. That makes the polling loop in the app safe to
 * retry without it having to track what it already sent.
 */
export async function recordAgentSession(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const session = await loadSession(ctx, entity._id, input.params.sessionId);
  const body = asObject(input.body);
  rejectUnknown(body, RECORD_FIELDS, "PATCH /v1/entities/{entity}/sessions/{session}");

  const patch: Record<string, unknown> = { updatedAt: ctx.now };

  if (body.status !== undefined) {
    const status = enumOf(body, "status", STATUSES);
    if (session.status !== "running" && status !== session.status) {
      fail("conflict", `This session already ended as "${session.status}".`, {
        field: "status",
        hint:
          "A session ends once. If a later poll disagrees with what was recorded, the earlier " +
          "answer is the one that was actually returned — open a new session rather than " +
          "rewriting this one.",
        details: { session_id: session.publicId, status: session.status },
      });
    }
    patch.status = status;
    if (status !== "running") patch.finishedAt = ctx.now;
  }

  // `null` clears it, and clearing it is what "I have now put this to the agent
  // host" means. Sent with the run id it came back with, in one call, so a
  // question is never both outstanding and running.
  if (body.pending_prompt !== undefined) {
    patch.pendingPrompt = optStr(body, "pending_prompt", { max: PROMPT_MAX });
  }
  // The files that came with it, cleared the same way and usually in the same
  // call. They stay listed in `documents`, which is the record — what is being
  // cleared is "still to be delivered", not "was ever attached".
  if (body.pending_documents !== undefined) {
    patch.pendingDocuments =
      body.pending_documents === null
        ? undefined
        : await assertDocuments(ctx, entity._id, body.pending_documents, "pending_documents");
  }
  if (body.answer !== undefined) patch.answer = optStr(body, "answer", { max: ANSWER_MAX });
  if (body.error !== undefined) patch.error = optStr(body, "error", { max: 4000 });
  if (body.agent_chat_id !== undefined) patch.agentChatId = optStr(body, "agent_chat_id");
  if (body.agent_run_id !== undefined) patch.agentRunId = optStr(body, "agent_run_id");
  if (body.cost_usd !== undefined) patch.costUsd = optNum(body, "cost_usd");
  if (body.transcript !== undefined) patch.transcript = readTranscript(body.transcript);

  if (Object.keys(patch).length === 1) {
    fail("invalid_request", "Nothing to record.", {
      hint:
        "Send `status` when the run ends, `answer` and `transcript` with what came back, or " +
        "`agent_run_id` as soon as the agent host gives you one.",
    });
  }

  await ctx.db.patch(session._id, patch);

  // One audit row, when it ENDS. A poll every second while a run works would
  // otherwise write a log nobody can read past — and the interesting fact is
  // not that somebody checked, it is how it came out.
  if (patch.status !== undefined && patch.status !== "running") {
    await audit(ctx, {
      entityId: entity._id,
      action: `session.${patch.status as Status}`,
      resourceType: "agent_session",
      resourceId: session.publicId,
      summary: `Agent session "${session.title}" ${patch.status === "completed" ? "answered" : String(patch.status)}.`,
    });
  }

  return await getAgentSession(ctx, input);
}

// ------------------------------------------------------------------ helpers

const TRANSCRIPT_FIELDS = [
  "role", "text", "is_error", "at", "kind", "tool_name", "tool_use_id", "duration_ms",
] as const;

/** What a turn may be. Open rather than closed — see the schema note: a host
 *  that grows a sixth kind should widen this record, not be refused by it — but
 *  named here so a typo is caught rather than stored. */
const KINDS = ["text", "tool_use", "tool_result", "thinking", "span"] as const;

/** The transcript, checked turn by turn.
 *
 *  Nested objects get the same treatment as the top level for the reason
 *  `readAddress` does: an array passed to storage untouched turns one misspelled
 *  key on turn 40 into a 500 with our validator pasted into the message. */
function readTranscript(value: unknown): Array<{
  role: string;
  text: string;
  isError?: boolean;
  at: string;
  kind?: string;
  toolName?: string;
  toolUseId?: string;
  durationMs?: number;
}> {
  if (!Array.isArray(value)) {
    fail("invalid_request", "`transcript` must be an array of turns.", {
      field: "transcript",
      hint: 'Each turn is `{ role, text, at }` — role is "user" or "assistant", `at` an ISO instant.',
    });
  }
  if (value.length > TRANSCRIPT_MAX) {
    fail("invalid_request", `\`transcript\` has ${value.length} turns; the limit is ${TRANSCRIPT_MAX}.`, {
      field: "transcript",
    });
  }
  return value.map((raw, i) => {
    const turn = asObject(raw, `\`transcript[${i}]\``);
    rejectUnknown(turn, TRANSCRIPT_FIELDS, `\`transcript[${i}]\``);
    return {
      role: str(turn, "role", { max: 40 }),
      text: str(turn, "text", { max: ANSWER_MAX }),
      isError: turn.is_error === true ? true : undefined,
      at: str(turn, "at", { max: 40 }),
      // Absent means prose, so an existing caller sending `{role, text, at}`
      // keeps writing exactly what it always wrote.
      kind: turn.kind === undefined ? undefined : enumOf(turn, "kind", KINDS),
      toolName: optStr(turn, "tool_name", { max: 120 }),
      toolUseId: optStr(turn, "tool_use_id", { max: 120 }),
      durationMs: optNum(turn, "duration_ms"),
    };
  });
}

async function loadSession(
  ctx: ReadCtx,
  entityId: Id<"entities">,
  ref: string,
): Promise<Doc<"agentSessions">> {
  const row = await ctx.db
    .query("agentSessions")
    .withIndex("by_public_id", (q) => q.eq("publicId", ref))
    .unique();
  if (!row || row.entityId !== entityId) {
    fail("not_found", `No session "${ref}" on this entity.`, {
      field: "sessionId",
      hint: "List them with GET /v1/entities/{entity}/sessions.",
    });
  }
  return row;
}
