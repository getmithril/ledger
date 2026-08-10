// The HTTP surface.
//
// One catch-all handler under /v1 rather than a registered Convex route per
// endpoint. Path parameters, method-not-allowed with the methods that ARE
// allowed, and a 404 that suggests near matches all need the route table in
// hand, and a per-route registration cannot see it.

import { httpRouter } from "convex/server";
import { auth } from "./auth";
import { ConvexError } from "convex/values";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { LedgerError, type LedgerErrorBody } from "./lib/errors";
import { hashApiKey, hashPayload } from "./lib/ids";
import { rejectUnknownQuery } from "./lib/request";
import { acceptedQueryParams, allowedMethods, matchRoute, suggestRoutes } from "./api/routes";
import type { Envelope } from "./dispatch";
import * as MCP from "./mcp";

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
  unauthorized: 401, invalid_api_key: 401, expired_api_key: 401, forbidden: 403,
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
      now: Date.now(),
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
    if ("expired" in resolved) {
      return errorResponse(
        {
          code: "expired_api_key",
          message: `That API key expired at ${resolved.expiredAt}.`,
          hint: "Short-lived keys are meant to be replaced rather than renewed. Mint another with POST /v1/api-keys.",
          details: { expired_at: resolved.expiredAt },
        },
        401,
      );
    }
    auth = {
      organizationId: resolved.organizationId,
      apiKeyPublicId: resolved.apiKeyPublicId,
      apiKeyName: resolved.apiKeyName,
      scopes: resolved.scopes,
      userId: resolved.userId,
      role: resolved.role,
      capabilities: resolved.capabilities,
      entityIds: resolved.entityIds,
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

// ---------------------------------------------------------------- oauth + mcp

/** Where the app lives. The consent screen is a page there, because that is
 *  where the session cookie is and where a person is already signed in. */
function siteUrl(): string {
  return (process.env.SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");
}

/** This deployment's own origin, as the client reached it. Derived from the
 *  request rather than configured, so a self-hoster behind any hostname gets
 *  metadata that points at itself. */
function issuerOf(request: Request): string {
  return new URL(request.url).origin;
}

const oauthCors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function oauthJson(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "Content-Type": "application/json", ...oauthCors, ...extra },
  });
}

/** RFC 9728. The first thing an MCP client fetches, and the only thing that
 *  tells it where to go to get authorized. */
const protectedResourceMetadata = httpAction(async (_ctx, request) => {
  const issuer = issuerOf(request);
  return oauthJson({
    resource: `${issuer}/mcp`,
    authorization_servers: [issuer],
    scopes_supported: ["read", "write", "admin"],
    resource_name: "Ledger",
    resource_documentation: `${issuer}/v1/discover`,
  });
});

/** RFC 8414. */
const authorizationServerMetadata = httpAction(async (_ctx, request) => {
  const issuer = issuerOf(request);
  return oauthJson({
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    scopes_supported: ["read", "write", "admin"],
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    // S256 only. `plain` is in the spec and is not PKCE in any useful sense.
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
  });
});

const registerClientRoute = httpAction(async (ctx, request) => {
  let body: { client_name?: unknown; redirect_uris?: unknown };
  try {
    body = await request.json();
  } catch {
    return oauthJson({ error: "invalid_client_metadata", error_description: "Body must be JSON." }, 400);
  }
  const redirectUris = Array.isArray(body.redirect_uris)
    ? body.redirect_uris.filter((u): u is string => typeof u === "string")
    : [];
  try {
    const registered = await ctx.runMutation(internal.oauth.registerClient, {
      name: typeof body.client_name === "string" ? body.client_name : "An MCP client",
      redirectUris,
    });
    return oauthJson(
      {
        client_id: registered.clientId,
        redirect_uris: registered.redirectUris,
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      },
      201,
    );
  } catch (e) {
    const message = e instanceof ConvexError ? String(e.data) : "Could not register that client.";
    return oauthJson({ error: "invalid_client_metadata", error_description: message }, 400);
  }
});

/**
 * The authorize endpoint, which authorizes nothing itself.
 *
 * It validates what it can without a session — that the client exists and the
 * redirect URI is one it registered — and then hands the browser to the app,
 * where the person is signed in and where a consent screen can be a real page
 * rather than HTML assembled in a string here.
 *
 * THE REDIRECT URI IS CHECKED BEFORE ANY REDIRECT HAPPENS. An authorize
 * endpoint that bounces to an unvalidated `redirect_uri` is an open redirect,
 * and this one carries an authorization code.
 */
const authorizeRoute = httpAction(async (ctx, request) => {
  const url = new URL(request.url);
  const clientId = url.searchParams.get("client_id") ?? "";
  const redirectUri = url.searchParams.get("redirect_uri") ?? "";
  const challenge = url.searchParams.get("code_challenge") ?? "";
  const method = url.searchParams.get("code_challenge_method") ?? "";

  const client = await ctx.runQuery(internal.oauth.clientByIdInternal, { clientId });
  if (!client) {
    return new Response("Unknown client_id. Register at POST /oauth/register.", { status: 400 });
  }
  if (!client.redirectUris.includes(redirectUri)) {
    return new Response("That redirect_uri is not registered for this client.", { status: 400 });
  }
  if (!challenge || method !== "S256") {
    return new Response("PKCE is required: send code_challenge with code_challenge_method=S256.", {
      status: 400,
    });
  }

  const consent = new URL(`${siteUrl()}/oauth/consent`);
  for (const key of ["client_id", "redirect_uri", "code_challenge", "state", "scope"]) {
    const value = url.searchParams.get(key);
    if (value) consent.searchParams.set(key, value);
  }
  return Response.redirect(consent.toString(), 302);
});

const tokenRoute = httpAction(async (ctx, request) => {
  const form = new URLSearchParams(await request.text());
  const grantType = form.get("grant_type");
  const clientId = form.get("client_id") ?? "";

  let result;
  if (grantType === "authorization_code") {
    result = await ctx.runMutation(internal.oauth.exchangeCode, {
      code: form.get("code") ?? "",
      clientId,
      redirectUri: form.get("redirect_uri") ?? "",
      codeVerifier: form.get("code_verifier") ?? "",
    });
  } else if (grantType === "refresh_token") {
    result = await ctx.runMutation(internal.oauth.exchangeRefresh, {
      refreshToken: form.get("refresh_token") ?? "",
      clientId,
    });
  } else {
    return oauthJson(
      { error: "unsupported_grant_type", error_description: "Use authorization_code or refresh_token." },
      400,
    );
  }

  if ("error" in result) {
    return oauthJson({ error: result.error, error_description: result.description }, 400);
  }
  // No-store, because this response body is the credential.
  return oauthJson(result, 200, { "Cache-Control": "no-store" });
});

/**
 * The MCP endpoint.
 *
 * Streamable HTTP, JSON only — no SSE. Every method this server implements
 * answers in one response, and a transport that streams nothing is honest about
 * that rather than holding a connection open to deliver a single object.
 *
 * A request with no usable token gets a 401 carrying `WWW-Authenticate` with
 * the metadata URL. That header is the whole discovery mechanism: it is how a
 * client that has never seen this server learns where to get authorized.
 */
const mcpRoute = httpAction(async (ctx, request) => {
  const issuer = issuerOf(request);
  const unauthorized = (description: string) =>
    new Response(JSON.stringify({ error: "invalid_token", error_description: description }), {
      status: 401,
      headers: {
        "Content-Type": "application/json",
        "WWW-Authenticate": `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource"`,
        ...oauthCors,
      },
    });

  const header = request.headers.get("Authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return unauthorized("Authorization: Bearer <token> is required.");

  const resolved = await ctx.runQuery(internal.dispatch.resolveApiKey, {
    keyHash: await hashApiKey(token),
    now: Date.now(),
  });
  if (!resolved) return unauthorized("That token is not valid.");
  if ("expired" in resolved) return unauthorized(`That token expired at ${resolved.expiredAt}.`);

  let message: { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> };
  try {
    message = await request.json();
  } catch {
    return oauthJson({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }

  const reply = (result: unknown) => oauthJson({ jsonrpc: "2.0", id: message.id, result });
  const fault = (code: number, msg: string) =>
    oauthJson({ jsonrpc: "2.0", id: message.id ?? null, error: { code, message: msg } });

  switch (message.method) {
    case "initialize":
      return reply({
        protocolVersion: MCP.PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: MCP.SERVER_INFO,
        instructions: MCP.INSTRUCTIONS,
      });

    // Notifications carry no id and expect no result.
    case "notifications/initialized":
      return new Response(null, { status: 202, headers: oauthCors });

    case "ping":
      return reply({});

    case "tools/list":
      return reply({ tools: [MCP.TOOL] });

    case "tools/call": {
      const params = (message.params ?? {}) as { name?: string; arguments?: Record<string, unknown> };
      if (params.name !== MCP.TOOL.name) {
        return reply({
          isError: true,
          content: [{ type: "text", text: `No tool named "${params.name}".` }],
        });
      }

      const asked = Array.isArray(params.arguments?.scopes)
        ? (params.arguments!.scopes as unknown[]).filter(
            (s): s is string => typeof s === "string" && ["read", "write", "admin"].includes(s),
          )
        : ["read", "write"];
      // The session's own scopes are the ceiling: a token authorized for read
      // cannot mint a key that writes.
      const scopes = asked.filter((s) => resolved.scopes.includes(s) || resolved.scopes.includes("admin"));

      const minted = await ctx.runMutation(internal.mcp.mintAgentKey, {
        organizationId: resolved.organizationId,
        userId: resolved.userId,
        scopes: scopes.length ? scopes : ["read"],
        clientName: resolved.apiKeyName,
      });

      if (!minted) {
        return reply({
          isError: true,
          content: [{ type: "text", text: "That access has been withdrawn. Ask the account holder to reconnect." }],
        });
      }

      const payload = {
        base_url: issuer,
        api_key: minted.apiKey,
        expires_at: new Date(minted.expiresAt).toISOString(),
        expires_in_seconds: minted.expiresInSeconds,
        organization: minted.organization,
        role: minted.role,
        scopes: minted.scopes,
        capabilities: minted.capabilities,
        entity_ids: minted.entityIds,
        discover: `${issuer}/v1/discover`,
        next: [
          `GET ${issuer}/v1/discover — every endpoint, with parameters. Read this first.`,
          `GET ${issuer}/v1/entities — the books this key can reach.`,
          "Send the key as `Authorization: Bearer <api_key>` on every request.",
        ],
      };

      return reply({
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        structuredContent: payload,
      });
    }

    default:
      return fault(-32601, `Method not found: ${message.method}`);
  }
});

const corsPreflight = httpAction(async () => new Response(null, { status: 204, headers: oauthCors }));

const http = httpRouter();

http.route({ path: "/.well-known/oauth-protected-resource", method: "GET", handler: protectedResourceMetadata });
http.route({ path: "/.well-known/oauth-authorization-server", method: "GET", handler: authorizationServerMetadata });
http.route({ path: "/oauth/register", method: "POST", handler: registerClientRoute });
http.route({ path: "/oauth/authorize", method: "GET", handler: authorizeRoute });
http.route({ path: "/oauth/token", method: "POST", handler: tokenRoute });
http.route({ path: "/mcp", method: "POST", handler: mcpRoute });
for (const path of ["/oauth/register", "/oauth/token", "/mcp"]) {
  http.route({ path, method: "OPTIONS", handler: corsPreflight });
}

// Sign-in, under /api/auth. Deliberately nowhere near /v1: a session proves who
// somebody is to the app, and the API is reached with a bearer key that a
// session is exchanged for. Nothing under /v1 accepts a cookie.
auth.addHttpRoutes(http);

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
