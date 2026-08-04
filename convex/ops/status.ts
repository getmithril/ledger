// Agent working memory: status, to-dos, and entity.md.
//
// These endpoints hold no accounting data and they are the ones that make the
// rest of the API usable by something that forgets everything between runs.
//
// The design comes from watching a filesystem-backed version of this in
// production. Two lessons carried over, and one was deliberately dropped.
//
// Carried over #1 — status and to-dos belong to ONE call. They are always
// written together (the reason a to-do opened is the reason the work stopped,
// and that reason belongs in the summary), and splitting them into two
// endpoints produced sessions that updated one and not the other, leaving a
// summary that claimed work was blocked with nothing recorded as owed, or a
// list of asks with no explanation. `PUT /status` takes both.
//
// Carried over #2 — to-dos are for the CLIENT only. The agent's own next steps
// go in the summary; they are not a person's task list. Mixing them produced
// to-do lists nobody could act on, and a portal that showed the client "post
// the depreciation entry" as if it were their job.
//
// Dropped — the file-and-git model underneath it. Status was a status.json the
// agent rewrote wholesale and committed; a to-do that changed state meant
// re-serializing the entire document, and two sessions touching one company
// raced. Here a to-do is a row with an id, `PUT /status` patches what it is
// given and leaves the rest alone, and concurrent writers do not clobber each
// other's rows.

import type { Doc, Id } from "../_generated/dataModel";
import { fail } from "../lib/errors";
import { assertDate } from "../lib/dates";
import { newId } from "../lib/ids";
import { arr, asObject, bool, enumOf, optStr, rejectUnknown, str } from "../lib/request";
import { audit } from "../model/audit";
import { loadEntity, requireScope, type ReadCtx, type WriteCtx } from "../model/context";
import { todoOut } from "../model/serialize";
import type { OpInput } from "./types";

// ------------------------------------------------------------------- status

export async function getStatus(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);

  const status = await ctx.db
    .query("entityStatus")
    .withIndex("by_entity", (q) => q.eq("entityId", entity._id))
    .unique();

  const all = await ctx.db
    .query("entityTodos")
    .withIndex("by_entity", (q) => q.eq("entityId", entity._id))
    .collect();

  const includeResolved = input.query.include_resolved === "true";
  const todos = all
    .filter((t) => includeResolved || t.status === "open")
    .sort((a, b) => {
      const rank = { high: 0, normal: 1, low: 2 } as const;
      const pa = rank[a.priority ?? "normal"];
      const pb = rank[b.priority ?? "normal"];
      return pa - pb || a.createdDate.localeCompare(b.createdDate);
    });

  return {
    object: "status",
    entity: entity.publicId,
    summary: status?.summary ?? "",
    updated_at: status ? new Date(status.updatedAt).toISOString() : null,
    updated_by: status?.updatedBy ?? null,
    todos: todos.map(todoOut),
    counts: {
      open: all.filter((t) => t.status === "open").length,
      resolved: all.filter((t) => t.status === "resolved").length,
    },
  };
}

const STATUS_FIELDS = ["summary", "todos", "resolve", "cancel", "replace_todos"] as const;
const TODO_FIELDS = [
  "id", "description", "status", "category", "priority", "due_date",
  "related_type", "related_id", "resolution_note",
] as const;

/**
 * The one write. Takes the carry-over summary and any to-do changes together,
 * so a session ends with a single call that leaves the next one oriented.
 *
 *   { "summary": "...",
 *     "todos": [ {"description": "Send the Q1 bank statements"},          // new
 *                {"id": "todo_x", "status": "resolved"} ],                // update
 *     "resolve": ["todo_y"] }                                             // shorthand
 *
 * A to-do without an `id` is created. One with an `id` is patched. Nothing is
 * deleted implicitly — `replace_todos: true` is available but has to be asked
 * for, because a partial rewrite silently dropping a client's outstanding
 * request is the failure mode that matters here.
 */
export async function updateStatus(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const body = asObject(input.body);
  rejectUnknown(body, STATUS_FIELDS, "PUT /v1/entities/{entity}/status");

  if (body.summary === undefined && body.todos === undefined && body.resolve === undefined && body.cancel === undefined) {
    fail("invalid_request", "Nothing to update.", {
      hint:
        "Send `summary` (the carry-over briefing), `todos` (to create or update client requests), " +
        "or `resolve`/`cancel` with to-do ids.",
    });
  }

  const changes: string[] = [];

  // --- summary
  if (body.summary !== undefined) {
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
    changes.push("summary");
  }

  // --- explicit full replacement, opt-in only
  const created: string[] = [];
  const updated: string[] = [];
  if (body.replace_todos === true) {
    const existing = await ctx.db
      .query("entityTodos")
      .withIndex("by_entity_status", (q) => q.eq("entityId", entity._id).eq("status", "open"))
      .collect();
    const keepIds = new Set(
      (Array.isArray(body.todos) ? body.todos : [])
        .map((t) => (t && typeof t === "object" ? (t as Record<string, unknown>).id : undefined))
        .filter((x): x is string => typeof x === "string"),
    );
    for (const t of existing) {
      if (!keepIds.has(t.publicId)) {
        await ctx.db.patch(t._id, {
          status: "cancelled",
          resolutionNote: "Removed by a full status replacement.",
          updatedAt: ctx.now,
        });
      }
    }
  }

  // --- to-dos
  if (body.todos !== undefined) {
    const raw = arr(body, "todos", { max: 200 });
    for (let i = 0; i < raw.length; i++) {
      const t = asObject(raw[i], `\`todos[${i}]\``);
      rejectUnknown(t, TODO_FIELDS, `todos[${i}]`);

      const id = optStr(t, "id");
      if (id) {
        const todo = await loadTodo(ctx, entity._id, id, `todos[${i}].id`);
        const patch: Record<string, unknown> = { updatedAt: ctx.now };
        if (t.description !== undefined) patch.description = str(t, "description", { max: 2000 });
        if (t.category !== undefined) patch.category = optStr(t, "category");
        if (t.priority !== undefined) patch.priority = enumOf(t, "priority", ["low", "normal", "high"] as const);
        if (t.due_date !== undefined) patch.dueDate = t.due_date ? assertDate(t.due_date, `todos[${i}].due_date`) : undefined;
        if (t.resolution_note !== undefined) patch.resolutionNote = optStr(t, "resolution_note", { max: 2000 });
        if (t.status !== undefined) {
          const status = enumOf(t, "status", ["open", "resolved", "cancelled"] as const);
          patch.status = status;
          patch.resolvedDate = status === "open" ? undefined : ctx.today;
        }
        await ctx.db.patch(todo._id, patch);
        updated.push(todo.publicId);
      } else {
        const publicId = newId("todo");
        await ctx.db.insert("entityTodos", {
          publicId,
          entityId: entity._id,
          description: str(t, "description", { max: 2000 }),
          status: enumOf(t, "status", ["open", "resolved", "cancelled"] as const, "open"),
          category: optStr(t, "category"),
          priority: t.priority !== undefined ? enumOf(t, "priority", ["low", "normal", "high"] as const) : "normal",
          dueDate: t.due_date ? assertDate(t.due_date, `todos[${i}].due_date`) : undefined,
          relatedType: optStr(t, "related_type"),
          relatedId: optStr(t, "related_id"),
          createdDate: ctx.today,
          createdAt: ctx.now,
          updatedAt: ctx.now,
        });
        created.push(publicId);
      }
    }
    if (created.length) changes.push(`${created.length} to-do(s) opened`);
    if (updated.length) changes.push(`${updated.length} to-do(s) updated`);
  }

  // --- shorthands
  for (const [field, status] of [["resolve", "resolved"], ["cancel", "cancelled"]] as const) {
    if (body[field] === undefined) continue;
    const ids = arr(body, field, { max: 200 });
    for (let i = 0; i < ids.length; i++) {
      const ref = ids[i];
      if (typeof ref !== "string") {
        fail("invalid_field", `\`${field}[${i}]\` must be a to-do id.`, { field: `${field}[${i}]` });
      }
      const todo = await loadTodo(ctx, entity._id, ref, `${field}[${i}]`);
      await ctx.db.patch(todo._id, { status, resolvedDate: ctx.today, updatedAt: ctx.now });
      updated.push(todo.publicId);
    }
    changes.push(`${ids.length} to-do(s) ${status}`);
  }

  await audit(ctx, {
    entityId: entity._id,
    action: "status.update",
    resourceType: "status",
    resourceId: entity.publicId,
    summary: `Status updated: ${changes.join(", ") || "no change"}.`,
  });

  const result = await getStatus(ctx, input);
  return { ...(result as object), changed: { created, updated, fields: changes } };
}

async function loadTodo(
  ctx: ReadCtx,
  entityId: Id<"entities">,
  ref: string,
  field: string,
): Promise<Doc<"entityTodos">> {
  const row = await ctx.db
    .query("entityTodos")
    .withIndex("by_public_id", (q) => q.eq("publicId", ref))
    .unique();
  if (!row || row.entityId !== entityId) {
    fail("not_found", `No to-do "${ref}" on this entity.`, {
      field,
      hint: "Omit `id` to create a new to-do instead of updating one.",
    });
  }
  return row;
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

export { bool as _bool };
