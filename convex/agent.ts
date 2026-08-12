// Who puts a recorded question to the agent host, and writes down what came
// back.
//
// `ops/sessions.ts` has always described this role without naming who fills it:
// a session is recorded with its question in `pendingPrompt`, and "whoever is
// driving the session sends this and then clears it". For a while that was a
// browser — `web/app/api/agent/route.ts`, driven by a timer on an open tab,
// which meant a question asked just before navigating away sat undelivered, and
// an answer that arrived while nobody was looking was never written down.
//
// It is this file now. The work happens on the scheduler, so it does not care
// whether anybody is watching, and the polling lives inside the `brain`
// component rather than in a browser.
//
// THIS IS THE ONLY FILE IN LEDGER THAT KNOWS AN AGENT HOST EXISTS. The books do
// not: no operation in `ops/` reaches for it, `/v1` cannot start a run, and a
// deployment that never installs the component or sets its credentials keeps
// every promise the API makes. What changed with the component is that a
// deployment MAY hold an agent-host credential — see `.env.example`, which used
// to say it never does.
//
// WRITES DIRECTLY RATHER THAN THROUGH `ops/`. Every operation there runs as an
// API caller with a key, a scope and a role; this runs as the system, on its own
// schedule, with no caller behind it. Synthesising an identity for it would put
// a permanent skeleton key in the codebase to serve one internal writer. The
// cost is that the guards in `recordAgentSession` are not automatically shared,
// so `record` below restates the one that matters — a session ends once.

import { v } from "convex/values";
import { Brain, type BrainStatus } from "@brain/convex";
import { components, internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery, query } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { createFunctionHandle } from "convex/server";
import { requireMember, requireUser } from "./model/session";
import { fit, type Turn } from "./lib/transcript";

const brain = new Brain(components.brain);

/** brain's five states, in Ledger's four. `timed_out` is `expired` and not
 *  `failed`, deliberately: the deadline passing is not the run failing, and the
 *  agent may still be working. */
const STATUS: Record<BrainStatus, Doc<"agentSessions">["status"]> = {
  queued: "running",
  running: "running",
  done: "completed",
  error: "failed",
  timed_out: "expired",
};

/** The stored shape and the pure module's must agree. Checked here, once, so
 *  `lib/transcript.ts` can stay free of the schema and the generated types. */
type StoredTurn = NonNullable<Doc<"agentSessions">["transcript"]>[number];
const _turnsAgree: Turn extends StoredTurn ? (StoredTurn extends Turn ? true : never) : never = true;
void _turnsAgree;

// ------------------------------------------------------------------- config

/**
 * Point the component at brain. Run once per deployment:
 *
 *     npx convex env set BRAIN_URL https://…convex.site
 *     npx convex env set BRAIN_API_KEY brain_…
 *     npx convex run agent:setup
 *
 * A component cannot read an environment variable, so the app hands it over.
 */
export const setup = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const baseUrl = process.env.BRAIN_URL;
    const apiKey = process.env.BRAIN_API_KEY;
    if (!baseUrl || !apiKey) {
      throw new Error(
        "Set BRAIN_URL and BRAIN_API_KEY on this deployment first — `npx convex env set`.",
      );
    }
    await brain.configure(ctx, { baseUrl, apiKey });
    return null;
  },
});

export const status = internalQuery({
  args: {},
  returns: v.object({ configured: v.boolean(), baseUrl: v.optional(v.string()) }),
  handler: async (ctx) => await brain.configured(ctx),
});

// ------------------------------------------------------------------ reading

/** The one session the driver is about to act on, with the entity and
 *  organization it belongs to — everything `deliver` needs in one read. */
export const pending = internalQuery({
  args: { sessionId: v.string() },
  returns: v.union(
    v.object({
      _id: v.id("agentSessions"),
      publicId: v.string(),
      entityPublicId: v.string(),
      organizationId: v.string(),
      prompt: v.string(),
      pendingPrompt: v.optional(v.string()),
      pendingDocuments: v.optional(v.array(v.string())),
      brainComponentId: v.optional(v.string()),
      status: v.string(),
    }),
    v.null(),
  ),
  handler: async (ctx, { sessionId }) => {
    const session = await ctx.db
      .query("agentSessions")
      .withIndex("by_public_id", (q) => q.eq("publicId", sessionId))
      .unique();
    if (!session) return null;
    const entity = await ctx.db.get(session.entityId);
    if (!entity) return null;
    return {
      _id: session._id,
      publicId: session.publicId,
      entityPublicId: entity.publicId,
      organizationId: entity.organizationId as unknown as string,
      prompt: session.prompt,
      pendingPrompt: session.pendingPrompt,
      pendingDocuments: session.pendingDocuments,
      brainComponentId: session.brainComponentId,
      status: session.status,
    };
  },
});

/** Every session still holding an undelivered question. The sweep's input, and
 *  the reason a lost schedule is a delay rather than a loss. */
export const undelivered = internalQuery({
  args: { limit: v.number() },
  returns: v.array(v.string()),
  handler: async (ctx, { limit }) => {
    const rows = await ctx.db
      .query("agentSessions")
      .withIndex("by_pending", (q) => q.gt("pendingPrompt", ""))
      .take(limit);
    return rows.map((r) => r.publicId);
  },
});

/** A document's bytes, for handing to brain. */
export const documentBytes = internalQuery({
  args: { entityPublicId: v.string(), documentId: v.string() },
  returns: v.union(
    v.object({ name: v.string(), mimeType: v.string(), storageId: v.id("_storage") }),
    v.null(),
  ),
  handler: async (ctx, { entityPublicId, documentId }) => {
    const entity = await ctx.db
      .query("entities")
      .withIndex("by_public_id", (q) => q.eq("publicId", entityPublicId))
      .unique();
    if (!entity) return null;
    const doc = await ctx.db
      .query("documents")
      .withIndex("by_public_id", (q) => q.eq("publicId", documentId))
      .unique();
    if (!doc || doc.entityId !== entity._id || !doc.storageId) return null;
    return {
      name: doc.name,
      mimeType: doc.mimeType ?? "application/octet-stream",
      storageId: doc.storageId,
    };
  },
});

// ------------------------------------------------------------------ writing

/** Claim the question, so two drivers racing cannot deliver it twice. */
export const claim = internalMutation({
  args: { sessionId: v.id("agentSessions"), brainComponentId: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { sessionId, brainComponentId }) => {
    await ctx.db.patch(sessionId, {
      pendingPrompt: undefined,
      pendingDocuments: undefined,
      ...(brainComponentId ? { brainComponentId } : {}),
      updatedAt: Date.now(),
    });
    return null;
  },
});

/**
 * Write down how it went.
 *
 * Called by the component, once, when a run reaches a terminal state — see the
 * `onComplete` handle passed in `deliver`. Nothing polls for this.
 *
 * A SESSION ENDS ONCE. `ops/sessions.ts` enforces that for API callers and it
 * holds here for the same reason: a late callback must not walk a finished
 * session back, and an answer already recorded is the one that was actually
 * returned.
 */
export const record = internalMutation({
  args: {
    sessionId: v.string(),
    owner: v.optional(v.string()),
    key: v.optional(v.string()),
    status: v.string(),
    answer: v.optional(v.string()),
    result: v.optional(v.any()),
    error: v.optional(v.string()),
    costUsd: v.optional(v.number()),
    url: v.optional(v.string()),
    brainSessionId: v.string(),
    brainRunId: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    // `key` is the Ledger session's public id — see `deliver`, which sets it.
    const publicId = args.key;
    if (!publicId) return null;

    const session = await ctx.db
      .query("agentSessions")
      .withIndex("by_public_id", (q) => q.eq("publicId", publicId))
      .unique();
    if (!session || session.status !== "running") return null;

    // The transcript comes from the component, which has been mirroring it turn
    // by turn while the run went. Read here rather than pushed by the callback:
    // the callback carries the answer, and a whole conversation is a large thing
    // to put in a scheduled argument.
    const turns = await brain.messages(ctx, args.sessionId);

    const status = STATUS[args.status as BrainStatus] ?? "failed";
    const now = Date.now();
    await ctx.db.patch(session._id, {
      ...(turns.length
        ? {
            transcript: fit(
              turns.map((t) => ({
                role: t.role,
                text: t.text,
                isError: t.isError,
                at: t.at,
                kind: t.kind,
                toolName: t.toolName,
                toolUseId: t.toolUseId,
                durationMs: t.durationMs,
              })),
            ),
          }
        : {}),
      status,
      ...(args.answer ? { answer: args.answer } : {}),
      ...(args.error ? { error: args.error } : {}),
      ...(typeof args.costUsd === "number" ? { costUsd: args.costUsd } : {}),
      agentChatId: args.brainSessionId,
      agentRunId: args.brainRunId,
      finishedAt: now,
      updatedAt: now,
    });
    return null;
  },
});

// ----------------------------------------------------------------- the driver

/**
 * Put a session's outstanding question to brain.
 *
 * Scheduled by `dispatch.runMutation` the moment one is recorded, so delivery is
 * immediate rather than waiting for a tick — and swept for by the cron below, so
 * a schedule lost to a deploy is a delay rather than a loss.
 *
 * CLAIMS BEFORE IT SENDS. The claim and the sweep can overlap; clearing the
 * pending question first means the second one finds nothing to do.
 */
export const deliver = internalAction({
  args: { sessionId: v.string() },
  returns: v.null(),
  handler: async (ctx, { sessionId }): Promise<null> => {
    const session = await ctx.runQuery(internal.agent.pending, { sessionId });
    if (!session || !session.pendingPrompt || session.status !== "running") return null;

    const prompt = session.pendingPrompt;
    const documents = session.pendingDocuments ?? [];

    // Files first: the ids have to exist before the message that names them,
    // and a failure here leaves the question outstanding for the next sweep
    // rather than starting a run that cannot see its attachments.
    const attachments = [];
    for (const documentId of documents) {
      const doc = await ctx.runQuery(internal.agent.documentBytes, {
        entityPublicId: session.entityPublicId,
        documentId,
      });
      if (!doc) continue;
      const blob = await ctx.storage.get(doc.storageId);
      if (!blob) continue;
      attachments.push(
        await brain.upload(ctx, {
          bytes: await blob.arrayBuffer(),
          name: doc.name,
          mimeType: doc.mimeType,
        }),
      );
    }

    if (session.brainComponentId) {
      // A conversation that already exists. The agent answers the second
      // question knowing what it did for the first.
      await ctx.runMutation(internal.agent.claim, { sessionId: session._id });
      await brain.follow(ctx, {
        sessionId: session.brainComponentId,
        message: prompt,
        attachments,
      });
      return null;
    }

    const started = await brain.start(ctx, {
      message: prompt,
      owner: session.organizationId,
      key: session.publicId,
      attachments,
      onComplete: await createFunctionHandle(internal.agent.record),
    });
    await ctx.runMutation(internal.agent.claim, {
      sessionId: session._id,
      brainComponentId: started.sessionId,
    });
    return null;
  },
});

/**
 * Deliver anything still outstanding.
 *
 * The belt to `deliver`'s braces, and the reason a question is never lost: the
 * schedule that would have sent it can go missing — a deploy, a failed action —
 * and `pendingPrompt` is still sitting there saying so.
 */
export const sweep = internalAction({
  args: {},
  returns: v.object({ delivered: v.number() }),
  handler: async (ctx): Promise<{ delivered: number }> => {
    const outstanding: string[] = await ctx.runQuery(internal.agent.undelivered, { limit: 25 });
    for (const sessionId of outstanding) {
      await ctx.scheduler.runAfter(0, internal.agent.deliver, { sessionId });
    }
    // And the component's own sweep, which covers the other half: a run that was
    // delivered and whose poll went missing.
    await brain.sweep(ctx);
    return { delivered: outstanding.length };
  },
});

// ------------------------------------------------------------------- the live view

/**
 * A running session, pushed rather than polled.
 *
 * THE ONE PLACE THIS APP'S UI READS SOMETHING BOOKS-ADJACENT OVER THE SESSION
 * DOOR, and it is deliberate. The screen used to re-read `/v1` every three
 * seconds, which is how long an answer sat there looking like it had not
 * arrived. A subscription is the right tool for exactly this — state that
 * changes without the reader doing anything — and Convex gives it for free now
 * that the app and the books are one deployment.
 *
 * IT IS NOT A SECOND SOURCE OF TRUTH. It returns liveness — the status, and the
 * turns so far — so a screen can show the conversation filling in. The recorded
 * session, the thing an auditor reads, is still `GET /v1/entities/{e}/sessions/
 * {id}` and still the only way to get it. Nothing here is readable that the API
 * does not also answer; what differs is that this arrives the moment it changes.
 *
 * TURNS COME FROM THE COMPONENT, not from `agentSessions.transcript`, because
 * the component has them WHILE the run is going — mirrored a turn at a time —
 * where the session row only gets them at the end. That is the difference
 * between watching an agent work and waiting for it to finish.
 */
export const watch = query({
  args: { sessionId: v.string() },
  returns: v.union(
    v.object({
      status: v.string(),
      pending: v.boolean(),
      costUsd: v.optional(v.number()),
      turns: v.array(
        v.object({
          role: v.string(),
          text: v.string(),
          isError: v.optional(v.boolean()),
          at: v.string(),
          kind: v.optional(v.string()),
          toolName: v.optional(v.string()),
          toolUseId: v.optional(v.string()),
          durationMs: v.optional(v.number()),
        }),
      ),
    }),
    v.null(),
  ),
  handler: async (ctx, { sessionId }) => {
    // Signed in FIRST, before anything is looked up. Ordering matters here: with
    // the lookup first, a stranger got `null` for an id that does not exist and
    // an error for one that does, which is an oracle for guessing session ids.
    await requireUser(ctx);

    const session = await ctx.db
      .query("agentSessions")
      .withIndex("by_public_id", (q) => q.eq("publicId", sessionId))
      .unique();
    if (!session) return null;

    // And a member of the organization these books belong to. NOT thrown, unlike
    // everywhere else this check appears: a session belonging to somebody else
    // must be indistinguishable from one that was never there, and an error that
    // says "no such organization" has already answered the question. To a caller
    // who may not see it, it does not exist.
    const entity = await ctx.db.get(session.entityId);
    if (!entity) return null;
    try {
      await requireMember(ctx, entity.organizationId);
    } catch {
      return null;
    }

    const recorded = (session.transcript ?? []).map((t) => ({
      role: t.role,
      text: t.text,
      isError: t.isError,
      at: t.at,
      kind: t.kind,
      toolName: t.toolName,
      toolUseId: t.toolUseId,
      durationMs: t.durationMs,
    }));

    // Before the component has been told about it there is nothing to mirror,
    // and the recorded turns are all there is.
    const live = session.brainComponentId
      ? await brain.messages(ctx, session.brainComponentId)
      : [];
    // THE LIVE ROWS ARE THE UNTRIMMED ONES. `fit` cuts a long tool output down
    // before it is written to the record, and does not run here — while the run
    // is going the component holds the host's own text, and a screen watching
    // it should show what it has. The record is the smaller, permanent version
    // of the same thing, which is the right way round: the trimming buys a row
    // that can be stored forever, and nothing is being hidden in the moment it
    // is most useful.
    const turns = live.length
      ? live.map((t) => ({
          role: t.role,
          text: t.text,
          isError: t.isError,
          at: t.at,
          kind: t.kind,
          toolName: t.toolName,
          toolUseId: t.toolUseId,
          durationMs: t.durationMs,
        }))
      : recorded;

    // THE MIRROR RUNS BEHIND THE RECORD, by a poll at least: a follow-up is
    // written to `transcript` the moment it is asked (`ops/sessions.ts`), and it
    // does not appear in the component's messages until it has been delivered
    // AND the sync has read the conversation back. Reporting the mirror alone in
    // that window says the question was never asked — which on the session page
    // read as the message appearing on the write, vanishing when this
    // subscription answered, and coming back a second later.
    //
    // So the questions the mirror has not caught up to are put back on the end.
    // They are always trailing user turns — the record only ever grows by the
    // question being asked — so counting them is enough to find them, and
    // nothing here is shown that Ledger has not already written down.
    const asked = (list: typeof recorded) => list.filter((t) => t.role === "user").length;
    const behind = asked(recorded) - asked(turns);
    if (behind > 0) turns.push(...recorded.filter((t) => t.role === "user").slice(-behind));

    return {
      status: session.status,
      // A question written down and not yet delivered. The screen says "working"
      // either way, but the two are not the same thing and a debugger wants to
      // know which.
      pending: Boolean(session.pendingPrompt),
      costUsd: session.costUsd,
      turns,
    };
  },
});
