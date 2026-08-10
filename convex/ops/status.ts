// Agent working memory: the carry-over briefing and entity.md.
//
// These endpoints hold no accounting data and they are the ones that make the
// rest of the API usable by something that forgets everything between runs.
//
// The design comes from watching a filesystem-backed version of this in
// production. What carried over is that a fresh session must be able to ask ONE
// question — "where does this stand" — and get both halves of the answer: the
// prose that explains, and the list of what is outstanding.
//
// It still does. What changed is who owns the second half. This endpoint used
// to take the summary and a flat list of client to-dos in one call, because
// both were rewritten wholesale at the end of a session and updating one
// without the other left a summary claiming work was blocked with nothing
// recorded as owed. To-dos are now THREADS (`ops/threads.ts`), and a thread is
// not rewritten at the end of a session — it is spoken in, during the work, by
// either side. That dissolves the coupling that made one call the right shape,
// so `PUT /status` writes the summary and nothing else, and `GET /status` reads
// the open threads back alongside it. The one-question property is unchanged;
// only the write split.
//
// Dropped, and still dropped — the file-and-git model underneath all this.
// Status was a status.json the agent rewrote wholesale and committed, so two
// sessions touching one company raced. Here every piece is a row.

import { fail } from "../lib/errors";
import { asObject, optStr, rejectUnknown, str } from "../lib/request";
import { audit } from "../model/audit";
import { loadEntity, requireScope, type ReadCtx, type WriteCtx } from "../model/context";
import { threadOut } from "../model/serialize";
import { openThreads } from "./threads";
import type { OpInput } from "./types";

// ------------------------------------------------------------------- status

/**
 * Where this engagement stands, in one read.
 *
 * The call the API tells a fresh session to make first, so it answers both
 * halves at once: the briefing somebody wrote, and every conversation still
 * open — with `waiting_on` saying which of them are the reader's problem. The
 * threads come back whole rather than as ids, because a session that has to
 * make a second call to find out what it is blocked on will sometimes not.
 */
export async function getStatus(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);

  const status = await ctx.db
    .query("entityStatus")
    .withIndex("by_entity", (q) => q.eq("entityId", entity._id))
    .unique();

  const open = await openThreads(ctx, entity._id);
  const resolved = (
    await ctx.db
      .query("threads")
      .withIndex("by_entity_status", (q) => q.eq("entityId", entity._id).eq("status", "resolved"))
      .collect()
  ).length;

  return {
    object: "status",
    entity: entity.publicId,
    summary: status?.summary ?? "",
    updated_at: status ? new Date(status.updatedAt).toISOString() : null,
    updated_by: status?.updatedBy ?? null,
    threads: open.map(threadOut),
    counts: {
      open: open.length,
      resolved,
      // The split that matters, and the one a to-do list could not express:
      // what the client owes, and what the firm owes. A session reads the
      // second number to find its own queue.
      waiting_on_client: open.filter((t) => t.waitingOn === "client").length,
      waiting_on_firm: open.filter((t) => t.waitingOn === "firm").length,
    },
  };
}

const STATUS_FIELDS = ["summary"] as const;

/**
 * Write the carry-over briefing.
 *
 *   { "summary": "Q1 booked through 2025-03-31. MWST computed, not filed — …" }
 *
 * The summary is PROSE and it is for the next session, not for the client: what
 * was done, what is half done, what to pick up first. Anything you need FROM
 * somebody is a thread, and threads are how you ask for it — so a summary that
 * reads like a task list is a sign the asks have not been written down where
 * the other side can see them.
 */
export async function updateStatus(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const body = asObject(input.body);
  rejectUnknown(body, STATUS_FIELDS, "PUT /v1/entities/{entity}/status");

  if (body.summary === undefined) {
    fail("missing_field", "Nothing to update.", {
      field: "summary",
      hint:
        "Send `summary` — the carry-over briefing. To raise something with the client, or to close " +
        "something already raised, use POST /v1/entities/{entity}/threads and its messages instead.",
    });
  }

  const summary = str(body, "summary", { max: 20_000 });
  const existing = await ctx.db
    .query("entityStatus")
    .withIndex("by_entity", (q) => q.eq("entityId", entity._id))
    .unique();
  if (existing) {
    await ctx.db.patch(existing._id, { summary, updatedAt: ctx.now, updatedBy: ctx.actor });
  } else {
    await ctx.db.insert("entityStatus", {
      entityId: entity._id,
      summary,
      updatedAt: ctx.now,
      updatedBy: ctx.actor,
    });
  }

  await audit(ctx, {
    entityId: entity._id,
    action: "status.update",
    resourceType: "status",
    resourceId: entity.publicId,
    summary: "Carry-over summary rewritten.",
  });

  return await getStatus(ctx, input);
}

// ---------------------------------------------------------------- entity.md

export async function getEntityDoc(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const doc = await ctx.db
    .query("entityDocs")
    .withIndex("by_entity_slug", (q) => q.eq("entityId", entity._id).eq("slug", "entity.md"))
    .unique();

  if (!doc) {
    return { object: "entity_doc", entity: entity.publicId, content: "", version: 0, updated_at: null };
  }
  return {
    object: "entity_doc",
    entity: entity.publicId,
    slug: doc.slug,
    content: doc.content,
    version: doc.version,
    updated_at: new Date(doc.updatedAt).toISOString(),
    updated_by: doc.updatedBy,
    change_note: doc.changeNote,
  };
}

const DOC_FIELDS = ["content", "append", "section", "change_note", "expected_version"] as const;

/**
 * Write entity.md.
 *
 * Three shapes, because rewriting a whole markdown file to add one sentence is
 * both wasteful and the main way accumulated context gets accidentally erased:
 *
 *   { "content": "..." }                       replace the document
 *   { "append": "..." }                        add to the end
 *   { "section": "Learnings", "append": "..." } add under a heading, creating it
 *
 * `expected_version` gives an optimistic lock for the replace case, so two
 * sessions writing at once do not silently lose one of the two.
 */
export async function updateEntityDoc(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const body = asObject(input.body);
  rejectUnknown(body, DOC_FIELDS, "PUT /v1/entities/{entity}/entity-doc");

  const existing = await ctx.db
    .query("entityDocs")
    .withIndex("by_entity_slug", (q) => q.eq("entityId", entity._id).eq("slug", "entity.md"))
    .unique();
  const current = existing?.content ?? "";
  const version = existing?.version ?? 0;

  if (body.expected_version !== undefined && body.expected_version !== version) {
    fail("conflict", `entity.md is at version ${version}, not ${body.expected_version}.`, {
      field: "expected_version",
      hint: "Someone else wrote to it. Re-read it with GET, merge your change, and write again.",
      details: { current_version: version },
    });
  }

  let next: string;
  const append = optStr(body, "append", { max: 100_000 });
  const section = optStr(body, "section", { max: 200 });

  if (body.content !== undefined) {
    if (append || section) {
      fail("invalid_field", "Send `content` to replace the document, or `append`/`section` to add to it — not both.", {
        field: "content",
      });
    }
    next = str(body, "content", { max: 500_000 });
  } else if (append) {
    next = section ? appendToSection(current, section, append) : `${current.trimEnd()}\n\n${append.trim()}\n`;
  } else {
    fail("missing_field", "Send `content` to replace entity.md, or `append` to add to it.", {
      field: "content",
      hint: 'To add under a heading: {"section": "Learnings", "append": "- ..."}.',
    });
  }

  const newVersion = version + 1;
  const changeNote = optStr(body, "change_note", { max: 1000 });

  if (existing) {
    // Keep the outgoing version before overwriting. Context that took a client
    // conversation to acquire should not be recoverable only from a backup.
    await ctx.db.insert("entityDocVersions", {
      entityId: entity._id,
      slug: "entity.md",
      version: existing.version,
      content: existing.content,
      changeNote: existing.changeNote,
      author: existing.updatedBy,
      createdAt: existing.updatedAt,
    });
    await ctx.db.patch(existing._id, {
      content: next,
      version: newVersion,
      updatedAt: ctx.now,
      updatedBy: ctx.actor,
      changeNote,
    });
  } else {
    await ctx.db.insert("entityDocs", {
      entityId: entity._id,
      slug: "entity.md",
      content: next,
      version: newVersion,
      updatedAt: ctx.now,
      updatedBy: ctx.actor,
      changeNote,
    });
  }

  await audit(ctx, {
    entityId: entity._id,
    action: "entity_doc.update",
    resourceType: "entity_doc",
    resourceId: "entity.md",
    summary: `entity.md → v${newVersion}${changeNote ? `: ${changeNote}` : ""}.`,
  });

  return {
    object: "entity_doc",
    entity: entity.publicId,
    slug: "entity.md",
    content: next,
    version: newVersion,
    previous_version: version,
    updated_at: new Date(ctx.now).toISOString(),
    updated_by: ctx.actor,
    change_note: changeNote,
  };
}

/** Append under a `## Heading`, creating the heading at the end if absent. */
function appendToSection(doc: string, section: string, addition: string): string {
  const lines = doc.split("\n");
  const wanted = section.trim().toLowerCase().replace(/^#+\s*/, "");
  let start = -1;
  let level = 2;

  for (let i = 0; i < lines.length; i++) {
    const m = /^(#{1,6})\s+(.*)$/.exec(lines[i]);
    if (m && m[2].trim().toLowerCase() === wanted) {
      start = i;
      level = m[1].length;
      break;
    }
  }

  if (start === -1) {
    return `${doc.trimEnd()}\n\n## ${section.trim()}\n\n${addition.trim()}\n`;
  }

  // Find where this section ends: the next heading at the same level or higher.
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const m = /^(#{1,6})\s+/.exec(lines[i]);
    if (m && m[1].length <= level) {
      end = i;
      break;
    }
  }

  const before = lines.slice(0, end).join("\n").trimEnd();
  const after = lines.slice(end).join("\n");
  return `${before}\n${addition.trim()}\n${after ? "\n" + after : "\n"}`;
}

export async function listEntityDocVersions(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const rows = await ctx.db
    .query("entityDocVersions")
    .withIndex("by_entity_slug_version", (q) => q.eq("entityId", entity._id).eq("slug", "entity.md"))
    .collect();
  rows.sort((a, b) => b.version - a.version);
  const full = input.query.include_content === "true";
  return {
    data: rows.map((r) => ({
      version: r.version,
      author: r.author,
      change_note: r.changeNote,
      created_at: new Date(r.createdAt).toISOString(),
      size: r.content.length,
      content: full ? r.content : undefined,
    })),
  };
}
