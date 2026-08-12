// The payroll engine, reachable from a screen.
//
// One handler, and it is a TRANSPORT rather than an integration: the browser
// names an Ason endpoint, this attaches the token and forwards it. There is no
// list here of the calls payroll screens are allowed to make, deliberately —
// such a list would have to grow every time a screen does, and the check that
// matters is not which of Ason's endpoints is being called but that the request
// is going to Ason at all (`asonPath`, `lib/ason/server.ts`).
//
// WHY A ROUTE HANDLER AND NOT THE LEDGER. Two reasons, and the second is the
// real one:
//
//   Ledger's API layer cannot make an outbound call. Its routes run as Convex
//   queries and mutations, and neither may `fetch` — that is a property of the
//   transaction model, not an oversight.
//
//   And it should not. The ledger holds the string and never calls the
//   provider; the integration belongs to whatever is driving the books
//   (`ops/credentials.ts` says so at the top, and `AGENTS.md` promises it to
//   every agent reading these books). This app IS one of the things driving
//   them, so the payroll integration is this app's to run. Nothing here posts
//   an entry — a run reaches the books through `/v1` like every other write,
//   from `app/api/ason/sync`.
//
// THE TOKEN NEVER REACHES THE BROWSER, and neither does the base URL. What goes
// back is Ason's own status and body, so the screens render Ason's own errors.

import { NextResponse } from "next/server";
import { failure } from "@/lib/ledger/server";
import { asonConnection, callAson } from "@/lib/ason/server";

export const dynamic = "force-dynamic";

type ProxyRequest = {
  organizationId?: unknown;
  entityId?: unknown;
  path?: unknown;
  method?: unknown;
  body?: unknown;
  query?: unknown;
};

export async function POST(request: Request) {
  let payload: ProxyRequest;
  try {
    payload = (await request.json()) as ProxyRequest;
  } catch {
    return json(failure("invalid_request", "Body must be JSON.", 400));
  }

  if (typeof payload.entityId !== "string" || !payload.entityId) {
    return json(failure("invalid_request", "`entityId` is required.", 400));
  }
  if (payload.organizationId !== undefined && typeof payload.organizationId !== "string") {
    return json(failure("invalid_request", "`organizationId` must be a string.", 400));
  }
  if (typeof payload.path !== "string") {
    return json(failure("invalid_request", "`path` is required.", 400));
  }

  // The credential lookup is also the authorization check, and the only one
  // this handler makes. It goes out with the caller's own session key, so a
  // person who may not read these books cannot read this entity's credential
  // and therefore cannot reach its payroll — the same answer Ledger would have
  // given, given once, by the system that owns the question.
  const resolved = await asonConnection(payload.organizationId as string | undefined, payload.entityId);
  if (!resolved.ok) return json(resolved.failure);

  const result = await callAson(resolved.connection, {
    path: payload.path,
    method: typeof payload.method === "string" ? payload.method : "GET",
    body: payload.body,
    query: isRecord(payload.query)
      ? (payload.query as Record<string, string | number | boolean | string[]>)
      : undefined,
  });

  return json(result);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function json({ status, body }: { status: number; body: unknown }) {
  return NextResponse.json(body, { status });
}
