// Does this Ason token work, and which payroll is it for?
//
// The step before a token is stored, and the same move `app/api/bexio` makes:
// one authenticated call with a token nobody has saved yet, so a wrong one
// fails on the form in front of the person who can fix it rather than inside a
// sync three weeks later. A token that works comes back with the TENANTS it can
// see, which is also the first thing the connect screen has to ask about — so
// the check and the first question are one request.
//
// NOTHING IS STORED HERE and nothing is logged. Storing is a separate,
// deliberate call the screen makes to Ledger's own
// `POST /v1/entities/{entity}/credentials`, which is where a secret is allowed
// to live and where writing one is audited.
//
// Server side because their API sends no CORS headers, and because a payroll
// token in a browser fetch is a payroll token in the network tab of whoever is
// standing behind the person setting this up.
//
// THE HOST IS CHECKED. This handler will attach a token somebody just typed to
// a request at a host somebody just typed, which is an open proxy unless the
// second one is pinned. Ason's own hosts, and no others.

import { NextResponse } from "next/server";
import { asonPath, probeAson } from "@/lib/ason/server";

export const dynamic = "force-dynamic";

const DEFAULT_BASE = "https://sandbox-api.asonpayroll.com";

/** Their sandbox and production hosts. A self-hosted Payroll Engine behind
 *  another name is not reachable from this screen, and that is the trade: the
 *  connect form is the one place an arbitrary host would be typed by hand. */
function allowedBase(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === "") return DEFAULT_BASE;
  if (typeof raw !== "string") return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase();
  const ok = host === "ason.ch" || host.endsWith(".ason.ch") || host.endsWith(".asonpayroll.com");
  return ok ? `${url.protocol}//${url.host}` : null;
}

export async function POST(request: Request) {
  let payload: { token?: unknown; baseUrl?: unknown; path?: unknown };
  try {
    payload = (await request.json()) as typeof payload;
  } catch {
    return NextResponse.json({ ok: false, error: "Body must be JSON." }, { status: 400 });
  }

  const token = typeof payload.token === "string" ? payload.token.trim() : "";
  if (!token) {
    return NextResponse.json({ ok: false, error: "Paste the API token." }, { status: 400 });
  }

  const baseUrl = allowedBase(payload.baseUrl);
  if (!baseUrl) {
    return NextResponse.json(
      { ok: false, error: "That is not an Ason host. Leave the base URL empty for their sandbox." },
      { status: 400 },
    );
  }

  // The second question the connect screen asks — "which payroll on that
  // tenant" — is the same call with a deeper path, still with the unsaved
  // token. It goes through the same `/api/` check as the stored-token proxy.
  const requested = payload.path === undefined ? "/api/tenants" : payload.path;
  const checked = asonPath(requested);
  if (!checked.ok) {
    return NextResponse.json({ ok: false, error: checked.why }, { status: 400 });
  }

  if (checked.path === "/api/tenants") {
    const verdict = await probeAson(token, baseUrl);
    // A 200 with `ok: false` rather than a 5xx: this is an answer about the
    // token, not a failure of this app, and the form renders it as one.
    return NextResponse.json(
      verdict.ok ? { ok: true, items: verdict.tenants } : { ok: false, error: verdict.error },
    );
  }

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${checked.path}`, {
      headers: { Authorization: `Bearer ${token.replace(/^Bearer\s+/i, "")}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return NextResponse.json({ ok: false, error: "Couldn't reach Ason." });
  }

  const text = await response.text();
  if (!response.ok) {
    return NextResponse.json({
      ok: false,
      error:
        response.status === 401 || response.status === 403
          ? "Ason rejected that token."
          : `Ason answered HTTP ${response.status}.`,
    });
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    const items = Array.isArray(parsed)
      ? parsed
      : ((parsed as { items?: unknown[] } | null)?.items ?? []);
    return NextResponse.json({ ok: true, items });
  } catch {
    return NextResponse.json({ ok: false, error: "Ason did not answer with JSON." });
  }
}
