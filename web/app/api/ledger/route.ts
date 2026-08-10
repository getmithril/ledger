// The whole backend of this app.
//
// Every screen reads the books through here, in both modes, and the difference
// between them is one question: where does the key come from.
//
//   SOLO      `LEDGER_API_KEY` from the environment. One person, one ledger, no
//             accounts, and what they can do is whatever Ledger says that key
//             can do.
//   ACCOUNTS  Minted per signed-in person, from their own session, by
//             `organizations.mintKey` on the Ledger deployment. It carries
//             THEIR role, THEIR capabilities and THEIR entity list, and it
//             expires within the hour.
//
// THIS REPLACED A CONVEX ACTION that held a long-lived admin key per
// organization and re-implemented the entity allowlist in front of it. Both are
// gone: there is no stored credential here to leak, and no second opinion about
// who may read which books — Ledger resolves the key to the person and answers
// accordingly. If they were removed from the organization a second ago, the
// next call through here fails, without this file knowing anything about it.
//
// THE KEY NEVER REACHES THE BROWSER. That was true before and is the one
// invariant worth restating: Ledger sends `Access-Control-Allow-Origin: *`, so
// a browser could call it directly, and that is exactly why this handler exists
// rather than a `NEXT_PUBLIC_` variable.
//
// The calling itself is in `lib/ledger/server.ts`, because a second handler —
// the agent driver — needed it too. What is left here is what this route
// specifically is: a transport the browser drives, and therefore the one place
// that has to treat its own request body as untrusted.

import { NextResponse } from "next/server";
import { callLedger, failure } from "@/lib/ledger/server";

export const dynamic = "force-dynamic";

type ProxyRequest = { path?: unknown; method?: unknown; body?: unknown; organizationId?: unknown };

function json({ status, body }: { status: number; body: unknown }) {
  return NextResponse.json(body, { status });
}

export async function POST(request: Request) {
  let payload: ProxyRequest;
  try {
    payload = (await request.json()) as ProxyRequest;
  } catch {
    return json(failure("invalid_request", "Body must be JSON.", 400));
  }
  if (typeof payload.path !== "string") {
    return json(failure("invalid_request", "`path` is required.", 400));
  }
  if (
    payload.organizationId !== undefined &&
    payload.organizationId !== null &&
    typeof payload.organizationId !== "string"
  ) {
    return json(failure("invalid_request", "`organizationId` must be a string.", 400));
  }

  return json(
    await callLedger({
      organizationId: payload.organizationId as string | null | undefined,
      path: payload.path,
      method: typeof payload.method === "string" ? payload.method : undefined,
      body: payload.body,
    }),
  );
}
