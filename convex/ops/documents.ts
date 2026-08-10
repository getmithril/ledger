// Evidence: the actual files.
//
// A bill without the PDF behind it is an assertion; with it, it is a record.
// Every tax authority in scope can ask to see the document, so the ledger has
// to be able to hold it and hand it back.
//
// The bytes never travel through a Convex mutation — the HTTP layer stores the
// blob and passes down a storage id (see convex/http.ts). That keeps arbitrarily
// large files out of the transaction and out of the 1 MiB document limit, and it
// is why upload is the one route with a pre-step.
//
// Deletion is soft by default. Accounting evidence is the last thing that should
// vanish because a retry loop got confused, and the audit trail is the point of
// keeping it. `?purge=true` genuinely removes the bytes, needs the admin scope,
// and still leaves the metadata row and the audit entry behind.
//
// What this file deliberately does NOT do is read the file. Extraction — PDF in,
// draft bill out — is the caller's job: the agent already reads documents better
// than a fixed pipeline would, and an engine that quietly guesses a vendor and an
// amount writes wrong books convincingly. The `extraction` column on the schema
// is the seam for a future tool to record what it found; nothing here fills it.

import type { Doc, Id } from "../_generated/dataModel";
import { fail } from "../lib/errors";
import { newId } from "../lib/ids";
import { asObject, optNum, optStr, rejectUnknown, str } from "../lib/request";
import { audit } from "../model/audit";
import { loadEntity, requireScope, type ReadCtx, type WriteCtx } from "../model/context";
import { pageOf, readLimit } from "../model/paginate";
import { documentOut } from "../model/serialize";
import type { OpInput } from "./types";

/** Types a document may be attached to, and the table that holds them. */
const LINKABLE = {
  invoice: "invoices",
  bill: "bills",
  credit_note: "creditNotes",
  payment: "payments",
  expense: "expenses",
  journal_entry: "journalEntries",
  bank_transaction: "bankTransactions",
  entity: null,
} as const;

export type LinkableType = keyof typeof LINKABLE;

const DOCUMENT_FIELDS = [
  "name", "mime_type", "size", "kind", "notes", "linked_type", "linked_id",
  "external_id", "storage_id", "content_base64",
] as const;

export async function createDocument(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const body = asObject(input.body);
  rejectUnknown(body, DOCUMENT_FIELDS, "POST .../documents");

  const externalId = optStr(body, "external_id");
  if (externalId) {
    const dup = (
      await ctx.db
        .query("documents")
        .withIndex("by_entity", (q) => q.eq("entityId", entity._id))
        .collect()
    ).find((d) => d.externalId === externalId && d.status === "stored");
    if (dup) {
      fail("conflict", `A document with external_id "${externalId}" already exists (${dup.publicId}).`, {
        field: "external_id",
        hint: "External ids make upload idempotent — a retried import returns this instead of storing twice.",
        details: { document_id: dup.publicId },
      });
    }
  }

  const linkedType = optStr(body, "linked_type");
  const linkedId = optStr(body, "linked_id");
  if (linkedType || linkedId) {
    await assertLinkTarget(ctx, entity._id, linkedType, linkedId);
  }

  // `storage_id` is injected by the HTTP layer after it has stored the blob;
  // a caller cannot forge one because it is stripped from inbound bodies.
  const storageId = optStr(body, "storage_id");

  const publicId = newId("document");
  const id = await ctx.db.insert("documents", {
    publicId,
    entityId: entity._id,
    name: str(body, "name", { max: 400 }),
    mimeType: optStr(body, "mime_type") ?? "application/octet-stream",
    size: optNum(body, "size"),
    storageId: storageId as Id<"_storage"> | undefined,
    kind: optStr(body, "kind"),
    notes: optStr(body, "notes", { max: 4000 }),
    linkedType,
    linkedId,
    status: "stored",
    externalId,
    uploadedAt: ctx.now,
    uploadedBy: ctx.actor,
  });

  await audit(ctx, {
    entityId: entity._id,
    action: storageId ? "document.upload" : "document.register",
    resourceType: "document",
    resourceId: publicId,
    summary: storageId
      ? `Uploaded "${body.name}"${linkedId ? ` against ${linkedType} ${linkedId}` : ""}.`
      : `Registered external document "${body.name}".`,
  });

  const created = (await ctx.db.get(id))!;
  return {
    ...documentOut(created, entity.publicId),
    ...(storageId
      ? {}
      : {
          note:
            "No file content was sent, so this is a pointer to a document held elsewhere. To store the " +
            `bytes here instead, POST them to /v1/entities/${entity.publicId}/documents/upload.`,
        }),
  };
}

export async function getDocument(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const doc = await loadDocument(ctx, entity._id, input.params.documentId);
  return documentOut(doc, entity.publicId);
}

/** Used only by the download route — the HTTP layer needs the raw storage id
 *  to stream the blob, and that id is not part of the public representation. */
export async function getDocumentContent(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const doc = await loadDocument(ctx, entity._id, input.params.documentId);
  if (!doc.storageId) {
    fail("not_found", `Document ${doc.publicId} has no stored content.`, {
      hint: doc.externalId
        ? `It is a pointer to a file held elsewhere: ${doc.externalId}.`
        : "Upload the bytes with POST /v1/entities/{entity}/documents/upload.",
    });
  }
  return {
    storage_id: doc.storageId as string,
    name: doc.name,
    mime_type: doc.mimeType,
    size: doc.size,
  };
}

export async function listDocuments(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const q = input.query;

  let rows = await ctx.db
    .query("documents")
    .withIndex("by_entity", (qq) => qq.eq("entityId", entity._id))
    .collect();

  rows = rows.filter((d) => (q.include_deleted === "true" ? true : d.status === "stored"));
  if (q.linked_type) rows = rows.filter((d) => d.linkedType === q.linked_type);
  if (q.linked_id) rows = rows.filter((d) => d.linkedId === q.linked_id);
  if (q.kind) rows = rows.filter((d) => d.kind === q.kind);
  if (q.has_content === "true") rows = rows.filter((d) => Boolean(d.storageId));
  if (q.has_content === "false") rows = rows.filter((d) => !d.storageId);
  if (q.search) {
    const needle = q.search.toLowerCase();
    rows = rows.filter((d) => d.name.toLowerCase().includes(needle));
  }
  rows.sort((a, b) => b.uploadedAt - a.uploadedAt);

  return pageOf(rows.map((d) => documentOut(d, entity.publicId)), readLimit(q), q.cursor, (d) => d.id);
}

export async function updateDocument(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const doc = await loadDocument(ctx, entity._id, input.params.documentId);
  const body = asObject(input.body);
  rejectUnknown(
    body,
    ["name", "kind", "notes", "linked_type", "linked_id", "external_id"],
    "PATCH on a document",
  );

  const patch: Record<string, unknown> = {};
  if (body.name !== undefined) patch.name = str(body, "name", { max: 400 });
  if (body.kind !== undefined) patch.kind = optStr(body, "kind");
  if (body.notes !== undefined) patch.notes = optStr(body, "notes", { max: 4000 });
  if (body.external_id !== undefined) patch.externalId = optStr(body, "external_id");

  if (body.linked_type !== undefined || body.linked_id !== undefined) {
    const linkedType = body.linked_type !== undefined ? optStr(body, "linked_type") : doc.linkedType;
    const linkedId = body.linked_id !== undefined ? optStr(body, "linked_id") : doc.linkedId;
    if (linkedType || linkedId) await assertLinkTarget(ctx, entity._id, linkedType, linkedId);
    patch.linkedType = linkedType;
    patch.linkedId = linkedId;
  }

  await ctx.db.patch(doc._id, patch);
  await audit(ctx, {
    entityId: entity._id,
    action: "document.update",
    resourceType: "document",
    resourceId: doc.publicId,
    summary: `Updated document "${doc.name}": ${Object.keys(patch).join(", ")}.`,
  });
  return documentOut((await ctx.db.get(doc._id))!, entity.publicId);
}

export async function deleteDocument(ctx: WriteCtx, input: OpInput) {
  const entity = await loadEntity(ctx, input.params.entityId);
  const purge = input.query.purge === "true";
  requireScope(ctx, purge ? "admin" : "write");

  const doc = await loadDocument(ctx, entity._id, input.params.documentId);
  if (doc.status === "deleted" && !purge) {
    fail("conflict", `Document ${doc.publicId} is already deleted.`);
  }

  await ctx.db.patch(doc._id, {
    status: "deleted",
    deletedAt: ctx.now,
    ...(purge ? { storageId: undefined } : {}),
  });

  await audit(ctx, {
    entityId: entity._id,
    action: purge ? "document.purge" : "document.delete",
    resourceType: "document",
    resourceId: doc.publicId,
    summary: purge
      ? `Purged document "${doc.name}" — the file content was destroyed.`
      : `Deleted document "${doc.name}". The file is retained.`,
  });

  return {
    id: doc.publicId,
    object: "document",
    deleted: true,
    purged: purge,
    // Returned so the HTTP layer can drop the blob outside the transaction.
    __storageToDelete: purge ? (doc.storageId as string | undefined) : undefined,
    note: purge
      ? "The file content has been destroyed. The metadata row and the audit entry remain."
      : "Soft-deleted: it no longer appears in listings, but the file and the audit trail are kept. " +
        "Add ?purge=true (admin scope) to destroy the content.",
  };
}

/** Attach existing documents to a transaction that was just created.
 *  Shared by every document-producing endpoint so `documents: [...]` behaves
 *  identically on an invoice, a bill and an expense. */
export async function attachDocuments(
  ctx: WriteCtx,
  entityId: Id<"entities">,
  refs: unknown,
  linkedType: LinkableType,
  linkedId: string,
  field = "documents",
): Promise<unknown[]> {
  if (refs === undefined || refs === null) return [];
  const list = Array.isArray(refs) ? refs : [refs];
  const out: unknown[] = [];
  const entityPublicId = (await ctx.db.get(entityId))!.publicId;

  for (let i = 0; i < list.length; i++) {
    const ref = list[i];
    if (typeof ref !== "string") {
      fail("invalid_field", `\`${field}[${i}]\` must be a document id.`, {
        field: `${field}[${i}]`,
        hint: "Upload the file first with POST /v1/entities/{entity}/documents/upload, then pass the id it returns.",
      });
    }
    const doc = await loadDocument(ctx, entityId, ref, `${field}[${i}]`);
    await ctx.db.patch(doc._id, { linkedType, linkedId });
    out.push(documentOut((await ctx.db.get(doc._id))!, entityPublicId));
  }
  return out;
}

/**
 * Check that every id names a document on this entity, and give the ids back.
 *
 * The half of `attachDocuments` that does NOT claim the document. A file sent
 * in a thread is evidence looking for a home: the message records that it
 * arrived, and `linked_type`/`linked_id` stay free for the invoice or bill it
 * eventually supports. Linking it to the thread would spend the one slot a
 * document has on the conversation that carried it rather than on the entry it
 * proves, and the "not attached" flag — the one an auditor asks about — would
 * go quiet on files nobody has filed yet.
 */
export async function assertDocuments(
  ctx: ReadCtx,
  entityId: Id<"entities">,
  refs: unknown,
  field = "documents",
): Promise<string[]> {
  if (refs === undefined || refs === null) return [];
  const list = Array.isArray(refs) ? refs : [refs];
  const out: string[] = [];
  for (let i = 0; i < list.length; i++) {
    const ref = list[i];
    if (typeof ref !== "string") {
      fail("invalid_field", `\`${field}[${i}]\` must be a document id.`, {
        field: `${field}[${i}]`,
        hint: "Upload the file first with POST /v1/entities/{entity}/documents/upload, then pass the id it returns.",
      });
    }
    out.push((await loadDocument(ctx, entityId, ref, `${field}[${i}]`)).publicId);
  }
  return out;
}

/** Documents attached to a transaction, for inclusion on its GET response. */
export async function documentsFor(
  ctx: ReadCtx,
  entityId: Id<"entities">,
  linkedType: LinkableType,
  linkedId: string,
): Promise<unknown[]> {
  const rows = await ctx.db
    .query("documents")
    .withIndex("by_entity_linked", (q) =>
      q.eq("entityId", entityId).eq("linkedType", linkedType).eq("linkedId", linkedId),
    )
    .collect();
  const entityPublicId = (await ctx.db.get(entityId))!.publicId;
  return rows.filter((d) => d.status === "stored").map((d) => documentOut(d, entityPublicId));
}

async function assertLinkTarget(
  ctx: ReadCtx,
  entityId: Id<"entities">,
  linkedType: string | undefined,
  linkedId: string | undefined,
): Promise<void> {
  if (!linkedType) {
    fail("missing_field", "`linked_type` is required when `linked_id` is given.", {
      field: "linked_type",
      hint: `One of: ${Object.keys(LINKABLE).join(", ")}.`,
    });
  }
  if (!(linkedType in LINKABLE)) {
    fail("invalid_field", `"${linkedType}" is not something a document can be attached to.`, {
      field: "linked_type",
      hint: `One of: ${Object.keys(LINKABLE).join(", ")}.`,
    });
  }
  const table = LINKABLE[linkedType as LinkableType];
  if (!table || !linkedId) return;

  const target = await ctx.db
    .query(table)
    .withIndex("by_public_id", (q) => q.eq("publicId", linkedId))
    .unique();
  if (!target || (target as { entityId: Id<"entities"> }).entityId !== entityId) {
    fail("not_found", `No ${linkedType} "${linkedId}" on this entity to attach to.`, {
      field: "linked_id",
    });
  }
}

async function loadDocument(
  ctx: ReadCtx,
  entityId: Id<"entities">,
  ref: string,
  field = "document",
): Promise<Doc<"documents">> {
  const byId = await ctx.db
    .query("documents")
    .withIndex("by_public_id", (q) => q.eq("publicId", ref))
    .unique();
  if (byId && byId.entityId === entityId) return byId;

  const byExternal = (
    await ctx.db
      .query("documents")
      .withIndex("by_entity", (q) => q.eq("entityId", entityId))
      .collect()
  ).find((d) => d.externalId === ref);
  if (byExternal) return byExternal;

  fail("not_found", `No document matching "${ref}" on this entity.`, { field });
}
