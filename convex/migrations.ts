// One-off data migrations, run by hand against a deployment.
//
// `internalMutation`, so nothing here is reachable over HTTP — these are run
// with `npx convex run migrations:<name>` by somebody who has decided to run
// them. They are not part of the API surface and they are not in the route
// table.
//
// Every migration in this file must be IDEMPOTENT. A migration over customer
// data gets interrupted — a deploy lands mid-run, a batch times out, somebody
// closes the terminal — and the only safe recovery is running it again. So each
// one records on the source row that it has been done, and a second pass skips
// what it already converted rather than duplicating it.

import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { newId } from "./lib/ids";

/** Same cap as `ops/threads.ts`. Duplicated rather than imported because a
 *  migration must keep behaving the way it did the day it ran, even if the
 *  live code's idea of a preview changes afterwards. */
const PREVIEW_MAX = 240;

function preview(body: string): string {
  const flat = body.replace(/\s+/g, " ").trim();
  return flat.length > PREVIEW_MAX ? `${flat.slice(0, PREVIEW_MAX - 1)}…` : flat;
}

/**
 * An entity's whole to-do list becomes ONE message from their bookkeeper.
 *
 * THE MISTAKE THIS REPLACES. The first cut turned every to-do into its own
 * thread, one row in, one conversation out. It ran, and it was wrong: a client
 * with six outstanding asks opened their books to six separate conversations,
 * each one line long, which is precisely the shape threads exist to get away
 * from. The to-do list was never six topics — it was one backlog, and what a
 * client should receive is what their fiduciary would actually have written:
 * one message that says here is everything I am waiting on.
 *
 * SO THE MESSAGES ARE COMPOSED BY HAND, below, one per entity, and this
 * migration only places them. That is deliberate and it is the whole point:
 * these go out over a fiduciary's name to their client, in that client's own
 * language, and no template can turn "Débiteurs : le compte 1100 présente…"
 * and "Bitte den Kontoauszug März 2025 senden." into a coherent covering note.
 * A person reads `dumpTodos`, writes the message, and it is reviewable in this
 * file before it reaches anybody.
 *
 * An entity with no composed message is therefore an ERROR, not a fallback:
 * running this against a deployment whose clients nobody has read would send
 * machine-written prose to real people. `allowUncomposed` exists to say "yes,
 * I know, place the plain list anyway" — and it is off.
 *
 * WHAT BECOMES OF WHAT. Open to-dos become the composed thread, waiting on the
 * client. Settled ones (resolved AND cancelled — a thread has no third state)
 * become one already-closed thread per entity, so the record of what was asked
 * and answered survives without sitting in the client's open list. Timestamps
 * come from the to-dos they were made of, so a migrated thread sorts by when
 * the asks actually started rather than by when this ran.
 */

/** What each client is told, written by a person who read their to-dos.
 *
 *  Keyed by entity public id. The body quotes each ask VERBATIM — the connective
 *  tissue around them is the only thing composed here, because rewriting a
 *  fiduciary's question is how a migration changes what was asked. */
type Composed = {
  subject: string;
  intro: string;
  outro?: string;
  /** Wording for the already-closed thread holding this client's settled asks.
   *  IN THEIR LANGUAGE, like everything else here — a French client opening a
   *  French conversation and an English one next to it is the migration showing
   *  through. Absent means don't make one: for some clients the settled rows
   *  are placeholders, and a closed thread full of them is worse than nothing. */
  archive?: { subject: string; intro: string; answered: string; withdrawn: string };
};

const COMPOSED: Record<string, Composed> = {
  // Alpenwerk GmbH — German.
  ent_jy2cgnemxbck5y8br9xj: {
    subject: "Offene Punkte für den Q1-Abschluss",
    intro: "Für den Q1-Abschluss fehlen uns noch zwei Dinge:",
    outro:
      "Sie können beides direkt in dieser Nachricht beantworten. Unterlagen können Sie hier anhängen.",
    archive: {
      subject: "Frühere Anfragen",
      intro: "Zur Dokumentation: diese Punkte wurden vor der Umstellung bereits erledigt.",
      answered: "Erledigt",
      withdrawn: "Zurückgezogen",
    },
  },

  // Polygon AI GmbH — English. An onboarding backlog: nothing can be booked
  // until most of this arrives.
  ent_aa424os1oq3shdz3fi30: {
    subject: "What we need to open your books",
    intro:
      "We are setting up your books and there are a few things we cannot start without. " +
      "Everything below is on this one list — answer what you can here and send the rest as it comes.",
    outro:
      "You can attach documents straight to this conversation. If any of it does not apply to " +
      "Polygon, just say so — that is an answer too, and it lets us close the point.",
  },

  // Raized Real Estate SA — French.
  ent_3p6hnh8ofm5gz3fj03rm: {
    subject: "Points ouverts sur les comptes",
    intro:
      "En reprenant vos comptes, plusieurs postes appellent une confirmation de votre part. " +
      "Voici l'ensemble des points ouverts :",
    outro:
      "Vous pouvez répondre directement dans cette conversation et y joindre les pièces " +
      "correspondantes.",
    archive: {
      subject: "Demandes précédentes",
      intro: "Pour mémoire, ces points ont été traités avant la reprise des comptes.",
      answered: "Traité",
      withdrawn: "Retiré",
    },
  },

  // TYMA Film GmbH — English.
  ent_ar1w867sc30yyey7teik: {
    subject: "Open questions on the books",
    intro:
      "Going through the books there are a few things only you can answer. They are all here " +
      "so you can deal with them in one go:",
    outro: "Reply here with whatever you know — you can attach documents to this conversation too.",
  },
};

/**
 * Below this, a to-do is not an ask.
 *
 * The live data has rows whose whole description is `x` and whose resolution
 * note is `d` — somebody testing the endpoint. Migrating those puts "1. x
 * (Withdrawn)" in front of a paying client. They are skipped, still stamped so
 * they cannot be picked up again, and COUNTED in the result: a migration that
 * drops rows silently is worse than one that drops nothing.
 */
const MIN_ASK_CHARS = 10;
/** Same idea for the outcome note: one character is not an explanation. */
const MIN_NOTE_CHARS = 3;

/** Stamped on a to-do that was read and deliberately not turned into anything —
 *  a placeholder row, or a settled ask for a client with no archive thread. It
 *  means "handled", not "failed", and it stops a rerun retrying it. */
const NOT_PLACED = "not_placed";

export const todosToThreads = internalMutation({
  args: {
    /** Read, report, write nothing. Run this first, always. */
    dryRun: v.optional(v.boolean()),
    /** Place a plain list for entities nobody has written a message for. Off,
     *  because the default has to be "a person looked at this". */
    allowUncomposed: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const dryRun = args.dryRun ?? false;
    const allowUncomposed = args.allowUncomposed ?? false;

    const all = await ctx.db.query("entityTodos").collect();
    const pending = all.filter((t) => !t.migratedToThread);

    // Group by entity — the unit of work is a CLIENT, not a row.
    const byEntity = new Map<Id<"entities">, typeof pending>();
    for (const todo of pending) {
      const held = byEntity.get(todo.entityId) ?? [];
      held.push(todo);
      byEntity.set(todo.entityId, held);
    }

    const uncomposed: string[] = [];
    let skipped = 0;
    const results: {
      entity: string;
      name: string;
      composed: boolean;
      open_todos: number;
      settled_todos: number;
      subject: string | null;
      archive: string | null;
      preview: string | null;
    }[] = [];

    for (const [entityId, todos] of byEntity) {
      const entity = await ctx.db.get(entityId);
      // A to-do whose entity is gone has nothing to belong to.
      if (!entity) continue;

      const composed = COMPOSED[entity.publicId];
      if (!composed && !allowUncomposed) {
        uncomposed.push(`${entity.publicId} (${entity.name})`);
        continue;
      }

      // Oldest first, so the numbered list reads in the order the asks arrived.
      const ordered = [...todos].sort((a, b) => a.createdAt - b.createdAt);
      const real = ordered.filter((t) => t.description.trim().length >= MIN_ASK_CHARS);
      const junk = ordered.filter((t) => t.description.trim().length < MIN_ASK_CHARS);
      const open = real.filter((t) => t.status === "open");
      const settled = real.filter((t) => t.status !== "open");
      skipped += junk.length;

      const stamp: { todo: Id<"entityTodos">; thread: string }[] = [];
      let subject: string | null = null;
      let archiveId: string | null = null;
      let bodyPreview: string | null = null;

      // ---- the open asks, as one message
      if (open.length > 0) {
        subject = composed?.subject ?? `What we still need from you`;
        const body = [
          composed?.intro ?? "These are the points still outstanding on your books:",
          numbered(open.map((t) => t.description)),
          composed?.outro,
        ]
          .filter(Boolean)
          .join("\n\n");
        bodyPreview = preview(body);

        // The composed thread inherits the SHARPEST edge of what it contains:
        // the highest priority anyone set, and the earliest date anyone is
        // waiting on. Averaging either would quietly relax a deadline.
        const priority = open.some((t) => t.priority === "high")
          ? ("high" as const)
          : open.every((t) => t.priority === "low")
            ? ("low" as const)
            : ("normal" as const);
        const dueDate = open
          .map((t) => t.dueDate)
          .filter((d): d is string => Boolean(d))
          .sort()[0];
        // Only when every ask agrees. A thread of six documents and one
        // approval is not a "document" thread.
        const categories = new Set(open.map((t) => t.category).filter(Boolean));
        const category = categories.size === 1 ? [...categories][0] : undefined;

        const publicId = newId("thread");
        subject = composed?.subject ?? subject;
        if (!dryRun) {
          const threadId = await ctx.db.insert("threads", {
            publicId,
            entityId,
            subject,
            status: "open",
            // An open to-do was, by construction, something the client owed.
            waitingOn: "client",
            category,
            priority,
            dueDate,
            messageCount: 1,
            lastMessageAt: open[open.length - 1].updatedAt,
            lastAuthor: "firm",
            lastMessagePreview: bodyPreview,
            createdDate: open[0].createdDate,
            createdAt: open[0].createdAt,
            updatedAt: open[open.length - 1].updatedAt,
          });
          await ctx.db.insert("threadMessages", {
            publicId: newId("threadMessage"),
            threadId,
            entityId,
            author: "firm",
            body,
            createdDate: open[0].createdDate,
            createdAt: open[0].createdAt,
          });
        }
        for (const t of open) stamp.push({ todo: t._id, thread: publicId });
      }

      // ---- what was already settled, as one closed thread
      if (settled.length > 0 && composed?.archive) {
        const words = composed.archive;
        const lines = settled.map((t) => {
          const outcome = t.status === "cancelled" ? words.withdrawn : words.answered;
          const noteText = t.resolutionNote?.trim() ?? "";
          const note = noteText.length >= MIN_NOTE_CHARS ? ` — ${noteText}` : "";
          return `${t.description} (${outcome}${note})`;
        });
        const body = [words.intro, numbered(lines)].join("\n\n");

        const publicId = newId("thread");
        archiveId = publicId;
        if (!dryRun) {
          const threadId = await ctx.db.insert("threads", {
            publicId,
            entityId,
            subject: words.subject,
            status: "resolved",
            waitingOn: "firm",
            messageCount: 1,
            lastMessageAt: settled[settled.length - 1].updatedAt,
            lastAuthor: "firm",
            lastMessagePreview: preview(body),
            createdDate: settled[0].createdDate,
            resolvedDate: settled[settled.length - 1].resolvedDate ?? settled[0].createdDate,
            createdAt: settled[0].createdAt,
            updatedAt: settled[settled.length - 1].updatedAt,
          });
          await ctx.db.insert("threadMessages", {
            publicId: newId("threadMessage"),
            threadId,
            entityId,
            author: "firm",
            body,
            createdDate: settled[0].createdDate,
            createdAt: settled[0].createdAt,
          });
        }
        for (const t of settled) stamp.push({ todo: t._id, thread: publicId });
      }

      // Everything not placed in a thread still gets a stamp, so a second run
      // cannot pick it up and try again. A sentinel rather than a thread id,
      // because there is no thread — `rollbackTodosToThreads` looks the id up,
      // finds nothing, and clears the stamp anyway.
      const placed = new Set(stamp.map((s) => s.todo));
      for (const t of ordered) {
        if (!placed.has(t._id)) stamp.push({ todo: t._id, thread: NOT_PLACED });
      }

      // The stamps go on LAST. A Convex mutation is one transaction, so if this
      // is interrupted the threads roll back with the stamps and the two can
      // never disagree about what has been migrated.
      if (!dryRun) {
        for (const s of stamp) {
          await ctx.db.patch(s.todo, { migratedToThread: s.thread });
        }
      }

      results.push({
        entity: entity.publicId,
        name: entity.name,
        composed: Boolean(composed),
        open_todos: open.length,
        settled_todos: settled.length,
        subject,
        archive: archiveId,
        preview: bodyPreview,
      });
    }

    if (uncomposed.length > 0) {
      throw new Error(
        `No composed message for ${uncomposed.length} entit${uncomposed.length === 1 ? "y" : "ies"}: ` +
          `${uncomposed.join(", ")}. Run migrations:dumpTodos, write their message into COMPOSED in ` +
          `convex/migrations.ts, and run this again. Pass allowUncomposed: true only if a plain ` +
          `numbered list is genuinely what those clients should receive.`,
      );
    }

    return {
      dry_run: dryRun,
      todos_total: all.length,
      already_migrated: all.length - pending.length,
      entities_migrated: results.length,
      // Placeholder rows read and deliberately left out — see MIN_ASK_CHARS.
      skipped_as_placeholder: skipped,
      threads_created: results.reduce(
        (n, r) => n + (r.open_todos > 0 ? 1 : 0) + (r.settled_todos > 0 ? 1 : 0),
        0,
      ),
      results,
    };
  },
});

/** `1. …` per line, with blank lines between, because these are paragraphs
 *  rather than checklist items — several run to four sentences. */
function numbered(items: string[]): string {
  return items.map((text, i) => `${i + 1}. ${text.trim()}`).join("\n\n");
}

// ---------------------------------------------------------------------------
// Collapsing threads a client already has
//
// The onboarding agent, before the "few threads, big messages" rule existed,
// opened one thread per finding — four for one client, three for another, each
// a single long message. The messages themselves are good; there are just too
// many of them, and the client would have to answer each separately.
//
// This merges them into one, quoting each message VERBATIM under its own
// subject as a heading. Nothing is rewritten: the merge only strips a duplicated
// greeting and sign-off from each part and wraps the whole in one of each.

/** Openers and closers that are duplicated once per merged message. Matched on
 *  a line of their own, so a "Bonjour" inside a sentence is untouched. */
const GREETINGS = [/^(bonjour|guten tag|hallo|hello|hi|dear .{0,40})[,.!]?$/i];
const SIGNOFFS = [
  /^(merci d'avance|merci|cordialement|meilleures salutations|bien à vous)[,.!]?$/i,
  /^(mit freundlichen grüssen|freundliche grüsse|besten dank|vielen dank)[,.!]?$/i,
  /^(thanks|thank you|best|best regards|kind regards|regards)[,.!]?$/i,
];

/** One merged part: the greeting and sign-off taken off, so the combined
 *  message reads as one letter rather than three stapled together. */
function stripCourtesies(body: string): string {
  let lines = body.split("\n");
  while (lines.length && lines[0].trim() === "") lines.shift();
  if (lines.length && GREETINGS.some((re) => re.test(lines[0].trim()))) lines.shift();
  while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
  if (lines.length && SIGNOFFS.some((re) => re.test(lines[lines.length - 1].trim()))) lines.pop();
  while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
  while (lines.length && lines[0].trim() === "") lines.shift();
  return lines.join("\n");
}

/** The wrapper around the merged parts, per entity, in that client's language.
 *  Hand-written for the same reason `COMPOSED` is. */
const MERGE_WRAPPER: Record<string, { subject: string; intro: string; outro: string }> = {
  // Polygon AI GmbH — the second onboarding, English.
  ent_2t8cuc8wfsp5kb2hf2bu: {
    subject: "Your 2025 books — everything I need from you",
    // Deliberately does NOT restate what the first part already says. The
    // merged parts keep their own opening lines, so a wrapper that sets the
    // same scene reads as a stutter in the first two paragraphs.
    intro:
      "There are four things I need from you before I can call the 2025 books finished. They are all " +
      "below so you can deal with them in one go — answer what you can here and send the rest as it " +
      "comes.",
    outro:
      "You can attach documents straight to this conversation. If any of it does not apply, just say " +
      "so — that is an answer too, and it lets me close the point.",
  },
  // Raized Real Estate SA — the second onboarding, French.
  ent_xqnemizw84wp3jp1nmn3: {
    subject: "Reprise de votre comptabilité — points à confirmer",
    intro:
      "Bonjour,\n\nTrois points appellent une réponse de votre part avant que nous puissions " +
      "considérer la reprise de votre comptabilité comme définitive. Vous pouvez répondre à " +
      "l'ensemble dans cette conversation.",
    outro: "Merci d'avance,",
  },
};

/** The separator between merged parts. Also how `rewriteMergedWrapper` finds
 *  where the wrapper ends and the quoted messages begin. */
const MERGE_RULE = "\n\n---\n\n";

/**
 * Re-apply the intro and sign-off of an already-merged thread.
 *
 * The merged parts are quoted verbatim and never touched; only the first and
 * last segments — the wrapper — are replaced from `MERGE_WRAPPER`. That makes
 * the wording iterable after the fact, which matters because the originals are
 * deleted by the merge and the first draft of an intro is rarely the last.
 */
export const rewriteMergedWrapper = internalMutation({
  args: { entity: v.string(), dryRun: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const dryRun = args.dryRun ?? false;
    const entity = await ctx.db
      .query("entities")
      .withIndex("by_public_id", (q) => q.eq("publicId", args.entity))
      .unique();
    if (!entity) throw new Error(`No entity ${args.entity}.`);
    const wrapper = MERGE_WRAPPER[entity.publicId];
    if (!wrapper) throw new Error(`No merge wrapper for ${entity.publicId}.`);

    const thread = (
      await ctx.db
        .query("threads")
        .withIndex("by_entity", (q) => q.eq("entityId", entity._id))
        .collect()
    ).find((t) => t.subject === wrapper.subject);
    if (!thread) throw new Error(`No merged thread on ${entity.publicId}.`);

    const messages = await ctx.db
      .query("threadMessages")
      .withIndex("by_thread", (q) => q.eq("threadId", thread._id))
      .order("asc")
      .collect();
    const first = messages[0];
    if (!first) throw new Error("Merged thread has no message.");

    const segments = first.body.split(MERGE_RULE);
    if (segments.length < 3) {
      throw new Error("That message does not look merged — no wrapper to replace.");
    }
    const parts = segments.slice(1, -1);
    const body = [wrapper.intro, ...parts, wrapper.outro].join(MERGE_RULE);

    if (!dryRun) {
      await ctx.db.patch(first._id, { body });
      await ctx.db.patch(thread._id, { lastMessagePreview: preview(body), updatedAt: Date.now() });
    }
    return { dry_run: dryRun, entity: entity.publicId, parts: parts.length, characters: body.length };
  },
});

/**
 * Merge an entity's open firm-opened threads into one.
 *
 * ONLY the safe ones: open, waiting on the client, exactly one message, and
 * that message written by the firm. A thread the client has already replied in
 * is a conversation, and merging it would destroy who said what and when — so
 * those are left alone and reported.
 */
export const consolidateThreads = internalMutation({
  args: { entity: v.string(), dryRun: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const dryRun = args.dryRun ?? false;
    const entity = await ctx.db
      .query("entities")
      .withIndex("by_public_id", (q) => q.eq("publicId", args.entity))
      .unique();
    if (!entity) throw new Error(`No entity ${args.entity}.`);

    const wrapper = MERGE_WRAPPER[entity.publicId];
    if (!wrapper) {
      throw new Error(
        `No merge wrapper for ${entity.publicId} (${entity.name}). Read its threads with ` +
          `migrations:dumpThreads, then add its intro and sign-off to MERGE_WRAPPER.`,
      );
    }

    const open = await ctx.db
      .query("threads")
      .withIndex("by_entity_status", (q) => q.eq("entityId", entity._id).eq("status", "open"))
      .collect();

    const eligible = [];
    const left = [];
    for (const t of open) {
      const messages = await ctx.db
        .query("threadMessages")
        .withIndex("by_thread", (q) => q.eq("threadId", t._id))
        .order("asc")
        .collect();
      if (t.waitingOn === "client" && messages.length === 1 && messages[0].author === "firm") {
        eligible.push({ thread: t, message: messages[0] });
      } else {
        left.push({ id: t.publicId, subject: t.subject, messages: messages.length });
      }
    }

    if (eligible.length < 2) {
      return { merged: 0, reason: "nothing to merge", left };
    }

    // Oldest first, so the merged message reads in the order the points were
    // raised — which is the order the agent thought about them.
    eligible.sort((a, b) => a.thread.createdAt - b.thread.createdAt);

    const parts = eligible.map(
      (e) => `**${e.thread.subject}**\n\n${stripCourtesies(e.message.body)}`,
    );
    const merged = [wrapper.intro, ...parts, wrapper.outro].join(MERGE_RULE);

    // The merged thread inherits the sharpest edge of what it replaces.
    const priority = eligible.some((e) => e.thread.priority === "high")
      ? ("high" as const)
      : eligible.every((e) => e.thread.priority === "low")
        ? ("low" as const)
        : ("normal" as const);
    const dueDate = eligible
      .map((e) => e.thread.dueDate)
      .filter((d): d is string => Boolean(d))
      .sort()[0];
    const categories = new Set(eligible.map((e) => e.thread.category).filter(Boolean));

    const publicId = newId("thread");
    const first = eligible[0].thread;
    const last = eligible[eligible.length - 1].thread;

    if (!dryRun) {
      const threadId = await ctx.db.insert("threads", {
        publicId,
        entityId: entity._id,
        subject: wrapper.subject,
        status: "open",
        waitingOn: "client",
        category: categories.size === 1 ? [...categories][0] : undefined,
        priority,
        dueDate,
        messageCount: 1,
        lastMessageAt: last.lastMessageAt,
        lastAuthor: "firm",
        lastMessagePreview: preview(merged),
        createdDate: first.createdDate,
        createdAt: first.createdAt,
        updatedAt: last.updatedAt,
      });
      await ctx.db.insert("threadMessages", {
        publicId: newId("threadMessage"),
        threadId,
        entityId: entity._id,
        author: "firm",
        authorName: eligible[0].message.authorName,
        body: merged,
        createdDate: first.createdDate,
        createdAt: first.createdAt,
      });
      // The originals go. Safe because each held exactly one firm-written
      // message and its text is now inside the merged one, verbatim.
      for (const e of eligible) {
        await ctx.db.delete(e.message._id);
        await ctx.db.delete(e.thread._id);
      }
    }

    return {
      dry_run: dryRun,
      entity: entity.publicId,
      name: entity.name,
      merged: eligible.length,
      into: publicId,
      subject: wrapper.subject,
      characters: merged.length,
      left_alone: left,
    };
  },
});

/**
 * Undo `todosToThreads`, exactly.
 *
 * Every thread it made is reachable from the stamp it left, so this deletes
 * precisely those and nothing else — a thread somebody has since opened by hand
 * has no to-do pointing at it and is not touched. The to-dos themselves were
 * never modified beyond the stamp, so clearing it puts the deployment back
 * where it started.
 *
 * This exists because the first cut of the migration was WRONG — it turned each
 * to-do into its own thread, when what a client should receive is one message
 * from their bookkeeper covering everything outstanding. Getting that wrong on
 * customer data is exactly the case a migration needs an undo for.
 */
export const rollbackTodosToThreads = internalMutation({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const dryRun = args.dryRun ?? false;
    const stamped = (await ctx.db.query("entityTodos").collect()).filter((t) => t.migratedToThread);

    const threadIds = new Set(stamped.map((t) => t.migratedToThread!));
    let threadsDeleted = 0;
    let messagesDeleted = 0;

    for (const publicId of threadIds) {
      const thread = await ctx.db
        .query("threads")
        .withIndex("by_public_id", (q) => q.eq("publicId", publicId))
        .unique();
      if (!thread) continue;
      const messages = await ctx.db
        .query("threadMessages")
        .withIndex("by_thread", (q) => q.eq("threadId", thread._id))
        .collect();
      if (!dryRun) {
        for (const m of messages) await ctx.db.delete(m._id);
        await ctx.db.delete(thread._id);
      }
      threadsDeleted++;
      messagesDeleted += messages.length;
    }

    if (!dryRun) {
      for (const todo of stamped) {
        await ctx.db.patch(todo._id, { migratedToThread: undefined });
      }
    }

    return {
      dry_run: dryRun,
      stamps_cleared: stamped.length,
      threads_deleted: threadsDeleted,
      messages_deleted: messagesDeleted,
    };
  },
});

/**
 * Every to-do, verbatim, grouped by entity.
 *
 * Read-only, and the input to writing the migration rather than part of it: the
 * message each client receives is composed by a person who has read their
 * actual asks, and this is how they read them.
 */
export const dumpTodos = internalMutation({
  args: {},
  handler: async (ctx) => {
    const todos = await ctx.db.query("entityTodos").collect();
    const entities = await ctx.db.query("entities").collect();

    return entities
      .map((e: Doc<"entities">) => ({
        entity: e.publicId,
        name: e.name,
        jurisdiction: e.jurisdiction,
        todos: todos
          .filter((t) => t.entityId === e._id)
          .sort((a, b) => a.createdDate.localeCompare(b.createdDate))
          .map((t) => ({
            id: t.publicId,
            status: t.status,
            category: t.category,
            priority: t.priority,
            due_date: t.dueDate,
            created: t.createdDate,
            resolved: t.resolvedDate,
            description: t.description,
            resolution_note: t.resolutionNote,
          })),
      }))
      .filter((r) => r.todos.length > 0);
  },
});

/**
 * What the migration actually wrote, in full.
 *
 * The counterpart to `dumpTodos`: a migration that composes prose has to be
 * checked by reading the prose, and a count of threads proves nothing about
 * whether the message makes sense.
 */
export const dumpThreads = internalMutation({
  args: { entity: v.optional(v.string()), recent: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const entities = await ctx.db.query("entities").collect();
    // Newest first, so "the last two we onboarded" is the top of the list.
    entities.sort((a: Doc<"entities">, b: Doc<"entities">) => b._creationTime - a._creationTime);
    const wanted = args.entity
      ? entities.filter((e: Doc<"entities">) => e.publicId === args.entity)
      : args.recent
        ? entities.slice(0, args.recent)
        : entities;

    const out = [];
    for (const e of wanted) {
      const threads = await ctx.db
        .query("threads")
        .withIndex("by_entity", (q) => q.eq("entityId", e._id))
        .collect();
      if (threads.length === 0) continue;
      const rendered = [];
      for (const t of threads) {
        const messages = await ctx.db
          .query("threadMessages")
          .withIndex("by_thread", (q) => q.eq("threadId", t._id))
          .order("asc")
          .collect();
        rendered.push({
          id: t.publicId,
          subject: t.subject,
          status: t.status,
          waiting_on: t.waitingOn,
          priority: t.priority,
          due_date: t.dueDate,
          category: t.category,
          messages: messages.map((m) => ({ author: m.author, body: m.body })),
        });
      }
      out.push({ entity: e.publicId, name: e.name, threads: rendered });
    }
    return out;
  },
});

/**
 * What the migration would touch, without touching it.
 *
 * A query rather than a dry-run mutation, so it can be run against production
 * by somebody who wants a number and nothing else.
 */
export const migrationStatus = internalMutation({
  args: {},
  handler: async (ctx) => {
    const todos = await ctx.db.query("entityTodos").collect();
    const threads = await ctx.db.query("threads").collect();
    const messages = await ctx.db.query("threadMessages").collect();
    const entities = await ctx.db.query("entities").collect();

    const perEntity = entities
      .map((e: Doc<"entities">) => ({
        entity: e.publicId,
        name: e.name,
        todos: todos.filter((t) => t.entityId === e._id).length,
        todos_open: todos.filter((t) => t.entityId === e._id && t.status === "open").length,
        threads: threads.filter((t) => t.entityId === e._id).length,
        threads_open: threads.filter((t) => t.entityId === e._id && t.status === "open").length,
      }))
      .filter((r) => r.todos > 0 || r.threads > 0);

    return {
      entities: entities.length,
      todos_total: todos.length,
      todos_unmigrated: todos.filter((t) => !t.migratedToThread).length,
      threads_total: threads.length,
      messages_total: messages.length,
      per_entity: perEntity,
    };
  },
});

// ---------------------------------------------------------------------- reset

/**
 * Delete everything. Every table, including the accounts.
 *
 * This exists because the deployment is not carrying anything yet, and a
 * migration that preserves data nobody wants is a migration whose bugs are
 * discovered later and for nothing. It is the honest tool for the phase we are
 * in and it should be deleted the day real books land on a deployment.
 *
 * `confirm` has to be spelled out. Every other function in this file names a
 * specific change, so mistyping one is harmless; this one is the only thing
 * here that a slip of the finger could make catastrophic, and a required token
 * is what stops `npx convex run migrations:reset` from being a complete
 * command.
 */
export const reset = internalMutation({
  args: { confirm: v.string() },
  handler: async (ctx, args) => {
    if (args.confirm !== "delete-everything") {
      throw new Error('Pass { "confirm": "delete-everything" } if that is what you mean.');
    }

    const tables = [
      // Auth, so nobody is left holding a session against records that are gone.
      "authAccounts", "authRateLimits", "authRefreshTokens", "authSessions",
      "authVerificationCodes", "authVerifiers",
      "users", "members", "invitations",
      "organizations", "apiKeys",
      "entities", "accounts", "taxCodes", "journalEntries", "journalLines", "parties",
      "invoices", "bills", "creditNotes", "payments", "expenses",
      "bankAccounts", "bankTransactions", "reconciliations", "periods", "taxFilings",
      "fxRates", "entityStatus", "threads", "threadMessages", "entityTodos",
      "entityDocs", "entityDocVersions", "dimensionAxes", "dimensionValues",
      "documents", "credentials", "auditLog", "idempotencyKeys",
    ] as const;

    // A transaction may only read a few thousand documents, and `journalLines`
    // alone can exceed that. So this deletes a bounded slice and reports
    // whether more is left; the caller runs it until `done`.
    const BUDGET = 2000;
    const deleted: Record<string, number> = {};
    let spent = 0;

    for (const table of tables) {
      if (spent >= BUDGET) return { done: false, deleted };
      const rows = await ctx.db.query(table).take(BUDGET - spent);
      for (const row of rows) await ctx.db.delete(row._id);
      if (rows.length) deleted[table] = rows.length;
      spent += rows.length;
    }
    return { done: spent < BUDGET, deleted };
  },
});
