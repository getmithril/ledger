// The HTTP surface.
//
// One catch-all handler under /v1 rather than a registered Convex route per
// endpoint. Path parameters, method-not-allowed with the methods that ARE
// allowed, and a 404 that suggests near matches all need the route table in
// hand, and a per-route registration cannot see it.

import { httpRouter } from "convex/server";
import { ConvexError } from "convex/values";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { LedgerError, type LedgerErrorBody } from "./lib/errors";
import { hashApiKey, hashPayload } from "./lib/ids";
import { rejectUnknownQuery } from "./lib/request";
import { acceptedQueryParams, allowedMethods, matchRoute, suggestRoutes } from "./api/routes";
import type { Envelope } from "./dispatch";

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Idempotency-Key",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
};

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { ...JSON_HEADERS, ...extra },
  });
}

function errorResponse(body: LedgerErrorBody, status: number): Response {
  return json({ error: { ...body, docs: body.docs ?? "GET /v1/discover" } }, status);
}

const STATUS_BY_CODE: Record<string, number> = {
  unauthorized: 401, invalid_api_key: 401, forbidden: 403,
  not_found: 404, entity_not_found: 404, account_not_found: 404,
  party_not_found: 404, tax_code_not_found: 404,
  conflict: 409, idempotency_conflict: 409, account_ambiguous: 409,
  already_posted: 409, already_void: 409, immutable: 409,
  unsupported_method: 405,
  unbalanced_entry: 422, period_closed: 422, currency_mismatch: 422,
  missing_fx_rate: 422, document_not_open: 422, overallocated: 422,
  account_inactive: 422,
  internal: 500,
};

const handler = httpAction(async (ctx, request) => {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: JSON_HEADERS });
  }

  const url = new URL(request.url);
  const pathname = url.pathname;

  const matched = matchRoute(request.method, pathname);

  if (matched === null) {
    const suggestions = suggestRoutes(pathname);
    return errorResponse(
      {
        code: "not_found",
        message: `No route for ${request.method} ${pathname}.`,
        hint: "GET /v1/discover lists every endpoint.",
        details: {
          did_you_mean: suggestions.map((r) => `${r.method} ${r.path} — ${r.summary}`),
        },
      },
      404,
    );
  }

  if (matched === "method_mismatch") {
    const allowed = allowedMethods(pathname);
    return json(
      {
        error: {
          code: "unsupported_method",
          message: `${request.method} is not supported on ${pathname}.`,
          hint: `Allowed: ${allowed.join(", ")}.`,
          details: { allowed },
        },
      },
      405,
      { Allow: allowed.join(", ") },
    );
  }

  const { route, params } = matched;

  // ---- auth
  let auth = undefined;
  if (!route.public) {
    const header = request.headers.get("Authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!token) {
      return errorResponse(
        {
          code: "unauthorized",
          message: "Missing API key.",
          hint: "Send `Authorization: Bearer lk_live_…`. POST /v1/bootstrap issues one.",
        },
        401,
      );
    }
    const resolved = await ctx.runQuery(internal.dispatch.resolveApiKey, {
      keyHash: await hashApiKey(token),
    });
    if (!resolved) {
      return errorResponse(
        {
          code: "invalid_api_key",
          message: "That API key is not valid, or has been revoked.",
          hint: "Check the key, or issue a new one with POST /v1/api-keys using an admin key.",
        },
        401,
      );
    }
    auth = {
      organizationId: resolved.organizationId,
      apiKeyPublicId: resolved.apiKeyPublicId,
      apiKeyName: resolved.apiKeyName,
      scopes: resolved.scopes,
    };
  }

  const query: Record<string, string> = {};
  url.searchParams.forEach((value, key) => {
    query[key] = value;
  });

  // An upload carries its metadata in the query string rather than a body, so
  // its accepted keys are the document fields and are checked by readUpload.
  if (route.binary !== "upload") {
    try {
      rejectUnknownQuery(query, acceptedQueryParams(route), `${route.method} ${route.path}`);
    } catch (e) {
      if (e instanceof LedgerError) {
        return errorResponse(e.body, STATUS_BY_CODE[e.body.code] ?? 400);
      }
      throw e;
    }
  }

  // ---- body
  let body: unknown = {};
  let storedBlobId: Id<"_storage"> | null = null;

  if (route.binary === "upload") {
    // File bytes never go through a mutation: they are stored here first, and
    // only the resulting storage id crosses the boundary. That keeps a 12 MB
    // scan out of the transaction and away from the document size limit.
    const stored = await readUpload(ctx, request, query);
    if ("error" in stored) return errorResponse(stored.error, stored.status);
    body = stored.body;
    storedBlobId = stored.storageId;
  } else if (request.method !== "GET" && request.method !== "DELETE") {
    const raw = await request.text();
    if (raw.trim()) {
      try {
        body = JSON.parse(raw);
      } catch (e) {
        return errorResponse(
          {
            code: "invalid_request",
            message: "The request body is not valid JSON.",
            hint: e instanceof Error ? e.message : undefined,
          },
          400,
        );
      }
    }
    // `storage_id` is set by this layer alone. A caller must not be able to
    // point a document row at someone else's file by supplying one.
    if (body && typeof body === "object" && "storage_id" in (body as object)) {
      delete (body as Record<string, unknown>).storage_id;
    }
  }

  // ---- download: authorize through the normal query path, then stream
  if (route.binary === "download") {
    try {
      const meta = (await ctx.runQuery(internal.dispatch.runQuery, {
        op: route.op,
        input: { params, query, body: {} },
        auth,
        now: Date.now(),
        today: new Date().toISOString().slice(0, 10),
      })) as { storage_id: string; name: string; mime_type: string };

      const blob = await ctx.storage.get(meta.storage_id as Id<"_storage">);
      if (!blob) {
        return errorResponse(
          {
            code: "not_found",
            message: "The stored file is no longer available.",
            hint: "It may have been purged. The document metadata and audit trail remain.",
          },
          404,
        );
      }
      return new Response(blob, {
        headers: {
          "Content-Type": meta.mime_type,
          "Content-Disposition": `inline; filename="${meta.name.replace(/["\\]/g, "")}"`,
          "Access-Control-Allow-Origin": "*",
        },
      });
    } catch (e) {
      const envelope = extractEnvelope(e);
      if (envelope?.kind === "error") {
        return errorResponse(envelope.error, STATUS_BY_CODE[envelope.error.code] ?? 400);
      }
      throw e;
    }
  }

  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  const input = { params, query, body };

  try {
    if (route.kind === "query") {
      const result = await ctx.runQuery(internal.dispatch.runQuery, {
        op: route.op,
        input,
        auth,
        now,
        today,
      });
      return json(result);
    }

    const dryRun = query.dry_run === "true" || (body as Record<string, unknown>)?.dry_run === true;
    const idempotencyKey = request.headers.get("Idempotency-Key") ?? undefined;

    const result = await ctx.runMutation(internal.dispatch.runMutation, {
      op: route.op,
      input,
      auth,
      now,
      today,
      dryRun,
      route: `${route.method} ${route.path}`,
      idempotencyKey,
      requestHash: idempotencyKey ? await hashPayload({ params, query, body }) : undefined,
    });

    if (result && typeof result === "object" && "__replayed" in result) {
      // The upload already stored a blob that the replayed response does not
      // refer to. Drop it rather than leaving it orphaned in storage.
      if (storedBlobId) await ctx.storage.delete(storedBlobId);
      return json((result as unknown as { response: unknown }).response, 200, {
        "Idempotency-Replayed": "true",
      });
    }

    // A purge asks for the bytes to go; the mutation cannot do it itself, so it
    // hands the id out through a private field that never reaches the client.
    if (result && typeof result === "object" && "__storageToDelete" in result) {
      const { __storageToDelete, ...rest } = result as Record<string, unknown>;
      if (typeof __storageToDelete === "string") {
        await ctx.storage.delete(__storageToDelete as Id<"_storage">);
      }
      return json(rest, 200);
    }

    return json(result, route.method === "POST" ? 201 : 200);
  } catch (e) {
    // If the write failed, the blob we stored a moment ago has nothing pointing
    // at it. Clean it up before reporting the error.
    if (storedBlobId) {
      await ctx.storage.delete(storedBlobId).catch(() => {});
    }
    const envelope = extractEnvelope(e);
    if (envelope?.kind === "dry_run") {
      return json({
        dry_run: true,
        applied: false,
        note: "Nothing was written. This is exactly what a live call would have produced.",
        result: envelope.result,
      });
    }
    if (envelope?.kind === "error") {
      return errorResponse(envelope.error, STATUS_BY_CODE[envelope.error.code] ?? 400);
    }
    if (e instanceof LedgerError) {
      return errorResponse(e.body, e.status);
    }
    return errorResponse(
      {
        code: "internal",
        message: e instanceof Error ? e.message : "Unexpected error.",
      },
      500,
    );
  }
});

/** Twenty-five megabytes. Bills and receipts are well under this; a scan that
 *  is not is a scan that should be compressed before it enters a ledger. */
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

/**
 * Accept a file two ways, because callers differ.
 *
 * Raw bytes with metadata in the query string is what curl and any HTTP client
 * does naturally. Base64 inside JSON is what a tool-calling agent can actually
 * produce, since most cannot set a binary request body at all. Both end at the
 * same place: a blob in storage and a normal JSON body for the mutation.
 */
async function readUpload(
  ctx: { storage: { store(blob: Blob): Promise<Id<"_storage">> } },
  request: Request,
  query: Record<string, string>,
): Promise<
  | { body: Record<string, unknown>; storageId: Id<"_storage"> }
  | { error: LedgerErrorBody; status: number }
> {
  const contentType = request.headers.get("Content-Type") ?? "";
  let bytes: Uint8Array;
  let meta: Record<string, unknown>;

  if (contentType.includes("application/json")) {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(await request.text()) as Record<string, unknown>;
    } catch {
      return {
        error: { code: "invalid_request", message: "The request body is not valid JSON." },
        status: 400,
      };
    }
    const b64 = parsed.content_base64;
    if (typeof b64 !== "string" || !b64) {
      return {
        error: {
          code: "missing_field",
          message: "`content_base64` is required when uploading as JSON.",
          field: "content_base64",
          hint:
            "Send the file base64-encoded with `name` and `mime_type` alongside it, or send raw bytes " +
            "as the body with Content-Type set and the metadata in the query string.",
        },
        status: 400,
      };
    }
    try {
      const binary = atob(b64.replace(/^data:[^;]+;base64,/, ""));
      bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    } catch {
      return {
        error: {
          code: "invalid_field",
          message: "`content_base64` is not valid base64.",
          field: "content_base64",
        },
        status: 400,
      };
    }
    meta = { ...parsed };
    delete meta.content_base64;
  } else {
    bytes = new Uint8Array(await request.arrayBuffer());
    meta = { ...query };
    if (!meta.mime_type && contentType) meta.mime_type = contentType.split(";")[0].trim();
  }

  if (bytes.byteLength === 0) {
    return {
      error: {
        code: "invalid_request",
        message: "The upload is empty.",
        hint: "Send the file as the request body, or as `content_base64` in a JSON body.",
      },
      status: 400,
    };
  }
  if (bytes.byteLength > MAX_UPLOAD_BYTES) {
    return {
      error: {
        code: "invalid_request",
        message: `The file is ${Math.round(bytes.byteLength / 1024 / 1024)} MB; the limit is 25 MB.`,
        hint: "Compress the scan, or split a multi-document PDF into one file per transaction.",
      },
      status: 400,
    };
  }
  if (typeof meta.name !== "string" || !meta.name.trim()) {
    return {
      error: {
        code: "missing_field",
        message: "`name` is required — a stored file needs a filename.",
        field: "name",
        hint: "Pass it in the query string for a raw upload, or in the JSON body for a base64 one.",
      },
      status: 400,
    };
  }

  const mimeType = typeof meta.mime_type === "string" ? meta.mime_type : "application/octet-stream";
  const storageId = await ctx.storage.store(new Blob([bytes as BlobPart], { type: mimeType }));

  // `dry_run` and `purge` are transport concerns, not document fields, and the
  // ops layer rejects anything it does not recognize.
  delete meta.dry_run;
  delete meta.purge;

  return {
    body: { ...meta, mime_type: mimeType, size: bytes.byteLength, storage_id: storageId as string },
    storageId,
  };
}

function extractEnvelope(e: unknown): Envelope | null {
  if (e instanceof ConvexError) {
    const data = e.data as Envelope | undefined;
    if (data && typeof data === "object" && "kind" in data) return data;
  }
  // Convex re-wraps errors thrown inside a function when they cross the
  // action boundary; the structured payload survives on `.data`.
  const data = (e as { data?: Envelope })?.data;
  if (data && typeof data === "object" && "kind" in data) return data;
  return null;
}

const http = httpRouter();

http.route({ pathPrefix: "/v1/", method: "GET", handler });
http.route({ pathPrefix: "/v1/", method: "POST", handler });
http.route({ pathPrefix: "/v1/", method: "PATCH", handler });
http.route({ pathPrefix: "/v1/", method: "PUT", handler });
http.route({ pathPrefix: "/v1/", method: "DELETE", handler });
http.route({ pathPrefix: "/v1/", method: "OPTIONS", handler });

// A bare /v1 (no trailing slash) should not 404 into the void.
for (const method of ["GET", "POST", "OPTIONS"] as const) {
  http.route({ path: "/v1", method, handler });
}

export default http;
