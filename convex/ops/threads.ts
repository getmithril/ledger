// Talking to the client.
//
// This replaced a flat list of to-dos — one row per ask, resolved one at a time
// — and the reasoning is worth keeping, because the to-do list was not a bad
// idea and it is easy to drift back into.
//
// WHAT WAS WRONG WITH TO-DOS. Two things, pulling opposite ways. They were too
// FINE: a fiduciary asks "send the Q1 statements, and while you're there, what
// was the Helvetia payment?" in one breath, and splitting that into two rows
// made the client answer twice something they thought of once — every screen
// built on it ended up folding the rows back into a single reply before
// sending, which is a data model being corrected by a UI. And they were
// one-DIRECTIONAL: `todos` was, by construction, what the client owed the firm.
// There was no shape at all for a client with a question, so anything they
// started had nowhere to live.
//
// WHAT THEY GOT RIGHT, AND WHAT SURVIVES. Something has to carry
// outstanding-ness. A plain message log cannot answer "are we blocked, and on
// what" — which is the whole job of `/status` for a session that remembers
// nothing between runs. So the THREAD is the unit that opens and resolves, and
// the structure that used to sit on a to-do (`due_date`, `category`, and the
// `related_*` pair naming what in the books is stuck on this) sits on the
// thread.
//
// FEW THREADS, BIG MESSAGES. This is the rule, and it is worth stating plainly
// because the obvious reading of "one topic per thread" gets it exactly wrong.
// The model here is EMAIL: a fiduciary who has four things to raise writes one
// message covering all four, and the client answers it once. Four threads with
// one paragraph each is four things to track, four notifications, and four
// places to reply — which is the to-do list again wearing a different word.
//
// The API enforces the cheap half of this: a second FIRM-opened thread, while
// one is already waiting on the client, is refused and told to post into the
// open one instead. `separate_topic: true` overrides it for the case that is
// genuinely its own track — a payroll question that will run for months beside
// a year-end close. The client is never blocked from starting a thread; the
// failure mode being prevented is the firm spraying them.
//
// WHOSE MOVE IT IS. `waiting_on` is the field that replaced "open" as the thing
// worth counting, and it says more than to-dos could: it names a queue for BOTH
// sides, where `todos` deliberately modelled only the client's. Posting a
// message hands the thread to the other side unless the sender says otherwise —
// "let me check with the bank" is a client reply that leaves it with the client.
//
// WHO IS SPEAKING. `author` is a claim by the caller, not an identity this API
// verifies, and that is deliberate rather than an oversight: Ledger has no user
// model, a key belongs to an organization, and the app in front of it is what
// knows whether a person is the fiduciary or the company. A key that can write
// to these books can say either word. The audit row records which key did it.
//
// NOTHING FIRES. Posting a message schedules nothing, calls nothing and wakes
// nobody — same as every other write here. The agent finds a reply the next
// time it reads `/status`, which is the synchronous shape the rest of this API
// already has.

import type { Doc, Id } from "../_generated/dataModel";
import { fail } from "../lib/errors";
import { assertDate } from "../lib/dates";
import { newId } from "../lib/ids";
import { arr, asObject, enumOf, optStr, rejectUnknown, str } from "../lib/request";
import { audit } from "../model/audit";
import { loadEntity, requireScope, type ReadCtx, type WriteCtx } from "../model/context";
import { pageOf, readLimit } from "../model/paginate";
import { threadMessageOut, threadOut } from "../model/serialize";
import { assertDocuments } from "./documents";
import type { OpInput } from "./types";

/** The two sides. Not "user" and "agent": the firm may be a person on a given
 *  day, and the client is a company rather than an account. */
const PARTIES = ["client", "firm"] as const;
type Party = (typeof PARTIES)[number];

const other = (p: Party): Party => (p === "client" ? "firm" : "client");

/** How much of the last message rides on the thread row. Enough to recognise
 *  the conversation in a list without opening it, short enough that a thread
 *  list stays a list. */
const PREVIEW_MAX = 240;

function preview(body: string): string {
  const flat = body.replace(/\s+/g, " ").trim();
  return flat.length > PREVIEW_MAX ? `${flat.slice(0, PREVIEW_MAX - 1)}…` : flat;
}

const SUBJECT_MAX = 300;
const BODY_MAX = 20_000;

// ------------------------------------------------------------------ reading

export async function listThreads(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const q = input.query;

  let rows = await ctx.db
    .query("threads")
    .withIndex("by_entity", (qq) => qq.eq("entityId", entity._id))
    .collect();

  // Open by default. A thread list that led with two years of settled
  // conversations would bury the three that are actually waiting.
  const status = q.status ?? "open";
  if (status !== "all") rows = rows.filter((t) => t.status === status);
  if (q.waiting_on) rows = rows.filter((t) => t.waitingOn === q.waiting_on);
  if (q.category) rows = rows.filter((t) => t.category === q.category);
  if (q.search) {
    const needle = q.search.toLowerCase();
    rows = rows.filter(
      (t) =>
        t.subject.toLowerCase().includes(needle) ||
        t.lastMessagePreview.toLowerCase().includes(needle),
    );
  }

  rows.sort(sortThreads);
  return pageOf(rows.map(threadOut), readLimit(q), q.cursor, (t) => t.id);
}

/** Urgent first, then by when it was last spoken in — newest at the top, which
 *  is what "is there anything new" wants. Priority is deliberately above
 *  recency: a high-priority thread that has been quiet for a week is the one
 *  that has gone wrong. */
function sortThreads(a: Doc<"threads">, b: Doc<"threads">): number {
  const rank = { high: 0, normal: 1, low: 2 } as const;
  const pa = rank[a.priority ?? "normal"];
  const pb = rank[b.priority ?? "normal"];
  return pa - pb || b.lastMessageAt - a.lastMessageAt;
}

export async function getThread(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const thread = await loadThread(ctx, entity._id, input.params.threadId);
  const messages = await messagesOf(ctx, thread._id);

  return {
    ...threadOut(thread),
    messages: messages.map(threadMessageOut),
  };
}

async function messagesOf(ctx: ReadCtx, threadId: Id<"threads">) {
  // Oldest first: a conversation reads top to bottom.
  return await ctx.db
    .query("threadMessages")
    .withIndex("by_thread", (q) => q.eq("threadId", threadId))
    .order("asc")
    .collect();
}

// ------------------------------------------------------------------ writing

const THREAD_FIELDS = [
  "subject", "body", "author", "author_name", "documents", "waiting_on",
  "category", "priority", "due_date", "related_type", "related_id",
  "separate_topic",
] as const;

/**
 * Open a conversation.
 *
 * `subject` and `body` together, always: a thread with a subject and no first
 * message is an empty room, and the first message IS the ask. Both sides use
 * this — the firm to raise something, the client to bring something up.
 *
 * See the header for why a second firm-opened thread is refused while one is
 * still waiting on the client.
 */
export async function createThread(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const body = asObject(input.body);
  rejectUnknown(body, THREAD_FIELDS, "POST /v1/entities/{entity}/threads");

  const author = enumOf(body, "author", PARTIES, "firm");
  const subject = str(body, "subject", { max: SUBJECT_MAX });
  const text = str(body, "body", { max: BODY_MAX });
  const documents = await assertDocuments(ctx, entity._id, body.documents);
  const waitingOn = body.waiting_on
    ? enumOf(body, "waiting_on", PARTIES)
    : other(author);

  // The guardrail, AFTER the body has been checked — a malformed request should
  // fail on being malformed, not on a rule about how many threads there are.
  //
  // Only for the FIRM: a client with something new to raise is never told to go
  // and find an existing conversation to put it in.
  if (author === "firm" && body.separate_topic !== true) {
    const waiting = (await openThreads(ctx, entity._id)).filter((t) => t.waitingOn === "client");
    if (waiting.length > 0) {
      const first = waiting[0];
      fail("conflict", `This client already has an open thread waiting on them: "${first.subject}".`, {
        field: "subject",
        hint:
          `Add what you have to say to it — POST /v1/entities/${entity.publicId}/threads/` +
          `${first.publicId}/messages — so they get one message covering everything rather than ` +
          `several to answer separately. If this really is its own track with its own lifetime, ` +
          `send \`separate_topic: true\`.`,
        details: {
          thread_id: first.publicId,
          subject: first.subject,
          waiting_on_client: waiting.length,
        },
      });
    }
  }

  const publicId = newId("thread");
  const threadId = await ctx.db.insert("threads", {
    publicId,
    entityId: entity._id,
    subject,
    status: "open",
    waitingOn,
    category: optStr(body, "category"),
    priority: body.priority !== undefined ? enumOf(body, "priority", ["low", "normal", "high"] as const) : "normal",
    dueDate: body.due_date ? assertDate(body.due_date, "due_date") : undefined,
    relatedType: optStr(body, "related_type"),
    relatedId: optStr(body, "related_id"),
    messageCount: 1,
    lastMessageAt: ctx.now,
    lastAuthor: author,
    lastMessagePreview: preview(text),
    createdDate: ctx.today,
    createdAt: ctx.now,
    updatedAt: ctx.now,
  });

  await insertMessage(ctx, {
    threadId,
    entityId: entity._id,
    author,
    authorName: optStr(body, "author_name") ?? defaultAuthorName(ctx, author),
    body: text,
    documents,
  });

  await audit(ctx, {
    entityId: entity._id,
    action: "thread.open",
    resourceType: "thread",
    resourceId: publicId,
    summary: `${author === "firm" ? "Firm" : "Client"} opened "${subject}".`,
  });

  return await getThread(ctx, { ...input, params: { ...input.params, threadId: publicId } });
}

const MESSAGE_FIELDS = [
  "body", "author", "author_name", "documents", "waiting_on", "resolve", "resolution_note",
] as const;

/**
 * Say something in a thread.
 *
 * `resolve: true` closes it in the same call, because "here are the statements,
 * that's everything" is one act and making it two invites the second one to be
 * forgotten — which is how a thread list fills with conversations that ended
 * months ago.
 */
export async function postThreadMessage(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const thread = await loadThread(ctx, entity._id, input.params.threadId);
  const body = asObject(input.body);
  rejectUnknown(body, MESSAGE_FIELDS, "POST /v1/entities/{entity}/threads/{thread}/messages");

  const author = enumOf(body, "author", PARTIES, "firm");
  const text = str(body, "body", { max: BODY_MAX });
  const documents = await assertDocuments(ctx, entity._id, body.documents);
  const resolve = body.resolve === true;
  const waitingOn = body.waiting_on ? enumOf(body, "waiting_on", PARTIES) : other(author);

  await insertMessage(ctx, {
    threadId: thread._id,
    entityId: entity._id,
    author,
    authorName: optStr(body, "author_name") ?? defaultAuthorName(ctx, author),
    body: text,
    documents,
  });

  await ctx.db.patch(thread._id, {
    messageCount: thread.messageCount + 1,
    lastMessageAt: ctx.now,
    lastAuthor: author,
    lastMessagePreview: preview(text),
    waitingOn,
    updatedAt: ctx.now,
    // A message in a settled thread reopens it. The alternative — appending to
    // something marked resolved — leaves a reply nobody is counted as owing.
    ...(resolve
      ? { status: "resolved" as const, resolvedDate: ctx.today, resolutionNote: optStr(body, "resolution_note", { max: 2000 }) }
      : { status: "open" as const, resolvedDate: undefined }),
  });

  await audit(ctx, {
    entityId: entity._id,
    action: resolve ? "thread.resolve" : "thread.message",
    resourceType: "thread",
    resourceId: thread.publicId,
    summary: resolve
      ? `${author === "firm" ? "Firm" : "Client"} replied and closed "${thread.subject}".`
      : `${author === "firm" ? "Firm" : "Client"} replied on "${thread.subject}".`,
  });

  return await getThread(ctx, input);
}

const PATCH_FIELDS = [
  "status", "resolution_note", "subject", "category", "priority", "due_date",
  "related_type", "related_id", "waiting_on",
] as const;

/** Change what the thread IS, without saying anything in it — closing it,
 *  renaming it, dating it, or pointing it at the entry it is about. */
export async function updateThread(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const thread = await loadThread(ctx, entity._id, input.params.threadId);
  const body = asObject(input.body);
  rejectUnknown(body, PATCH_FIELDS, "PATCH /v1/entities/{entity}/threads/{thread}");

  const patch: Record<string, unknown> = { updatedAt: ctx.now };
  if (body.subject !== undefined) patch.subject = str(body, "subject", { max: SUBJECT_MAX });
  if (body.category !== undefined) patch.category = optStr(body, "category");
  if (body.priority !== undefined) patch.priority = enumOf(body, "priority", ["low", "normal", "high"] as const);
  if (body.due_date !== undefined) patch.dueDate = body.due_date ? assertDate(body.due_date, "due_date") : undefined;
  if (body.related_type !== undefined) patch.relatedType = optStr(body, "related_type");
  if (body.related_id !== undefined) patch.relatedId = optStr(body, "related_id");
  if (body.waiting_on !== undefined) patch.waitingOn = enumOf(body, "waiting_on", PARTIES);
  if (body.resolution_note !== undefined) patch.resolutionNote = optStr(body, "resolution_note", { max: 2000 });
  if (body.status !== undefined) {
    const status = enumOf(body, "status", ["open", "resolved"] as const);
    patch.status = status;
    patch.resolvedDate = status === "resolved" ? ctx.today : undefined;
  }

  if (Object.keys(patch).length === 1) {
    fail("invalid_request", "Nothing to update.", {
      hint:
        'Send `status: "resolved"` to close it, or any of subject, category, priority, due_date, ' +
        "related_type/related_id, waiting_on. To say something, POST a message instead.",
    });
  }

  await ctx.db.patch(thread._id, patch);
  await audit(ctx, {
    entityId: entity._id,
    action: patch.status === "resolved" ? "thread.resolve" : "thread.update",
    resourceType: "thread",
    resourceId: thread.publicId,
    summary:
      patch.status === "resolved"
        ? `Closed "${thread.subject}".`
        : `Updated "${thread.subject}" (${Object.keys(patch).filter((k) => k !== "updatedAt").join(", ")}).`,
  });

  return await getThread(ctx, input);
}

// ------------------------------------------------------------------ helpers

async function insertMessage(
  ctx: WriteCtx,
  m: {
    threadId: Id<"threads">;
    entityId: Id<"entities">;
    author: Party;
    authorName: string | undefined;
    body: string;
    documents: string[];
  },
): Promise<void> {
  await ctx.db.insert("threadMessages", {
    publicId: newId("threadMessage"),
    threadId: m.threadId,
    entityId: m.entityId,
    author: m.author,
    authorName: m.authorName,
    body: m.body,
    documents: m.documents.length ? m.documents : undefined,
    createdDate: ctx.today,
    createdAt: ctx.now,
  });
}

/** Who to put on a message when the caller did not say. The firm's key has a
 *  name and it is the right one; the client's does not, because the key belongs
 *  to the firm — so an unnamed client message stays unnamed rather than being
 *  labelled with the firm's key. */
function defaultAuthorName(ctx: ReadCtx, author: Party): string | undefined {
  return author === "firm" ? ctx.auth.apiKeyName : undefined;
}

async function loadThread(
  ctx: ReadCtx,
  entityId: Id<"entities">,
  ref: string,
): Promise<Doc<"threads">> {
  const row = await ctx.db
    .query("threads")
    .withIndex("by_public_id", (q) => q.eq("publicId", ref))
    .unique();
  if (!row || row.entityId !== entityId) {
    fail("not_found", `No thread "${ref}" on this entity.`, {
      field: "threadId",
      hint: "List them with GET /v1/entities/{entity}/threads?status=all.",
    });
  }
  return row;
}

/** Open threads, for `/status` and the overview. Exported because "what is
 *  outstanding" is asked in three places and must be the same answer in all
 *  three. */
export async function openThreads(ctx: ReadCtx, entityId: Id<"entities">): Promise<Doc<"threads">[]> {
  const rows = await ctx.db
    .query("threads")
    .withIndex("by_entity_status", (q) => q.eq("entityId", entityId).eq("status", "open"))
    .collect();
  rows.sort(sortThreads);
  return rows;
}

export { threadOut };
