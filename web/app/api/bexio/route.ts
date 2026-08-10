// Does this bexio token work, and whose instance is it?
//
// One call to `GET /2.0/company_profile`, which is the cheapest authenticated
// endpoint bexio has, made BEFORE the token is stored. A token that is wrong —
// pasted half, expired, from the wrong instance — then fails on the form, where
// the person can fix it, instead of failing months later inside an agent run
// that nobody is watching.
//
// It is also how the confirmation gets a name. "Connected to Muster AG" is a
// different sentence from "saved": one of them proves the token reached the
// right instance, and the company name is the only thing on either side that a
// person can actually check.
//
// NOTHING IS STORED HERE and nothing is logged. The token arrives, is used
// once, and the response says whether it worked. Storing it is a separate,
// deliberate call to Ledger's own `POST /v1/entities/{entity}/credentials`,
// which is where a secret is allowed to live.
//
// Server side because api.bexio.com sends no CORS headers for this, and because
// a token in a browser fetch is a token in the network tab of whoever is
// standing behind the person signing up.

import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const TIMEOUT_MS = 10_000;

export async function POST(request: Request) {
  let payload: { token?: unknown };
  try {
    payload = (await request.json()) as { token?: unknown };
  } catch {
    return NextResponse.json({ ok: false, error: "Body must be JSON." }, { status: 400 });
  }

  const token = typeof payload.token === "string" ? payload.token.trim() : "";
  if (!token) {
    return NextResponse.json({ ok: false, error: "Paste the API token." }, { status: 400 });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch("https://api.bexio.com/2.0/company_profile", {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: controller.signal,
      cache: "no-store",
    });
  } catch (thrown) {
    const aborted = thrown instanceof Error && /abort/i.test(thrown.message);
    // A 200 with `ok: false` rather than a 5xx: this is an answer about the
    // token, not a failure of this app, and the form renders it as one.
    return NextResponse.json({
      ok: false,
      error: aborted ? "bexio didn't answer in time." : "Couldn't reach bexio.",
    });
  } finally {
    clearTimeout(timer);
  }

  if (response.status === 401 || response.status === 403) {
    return NextResponse.json({
      ok: false,
      error:
        "bexio rejected that token. Check it under Settings → API in bexio — it is an API token, " +
        "not your password, and it belongs to one instance.",
    });
  }
  if (!response.ok) {
    return NextResponse.json({ ok: false, error: `bexio answered HTTP ${response.status}.` });
  }

  // The endpoint answers with an array of one.
  const body = (await response.json().catch(() => null)) as unknown;
  const first = Array.isArray(body) ? (body[0] as { name?: unknown; id?: unknown }) : null;
  return NextResponse.json({
    ok: true,
    company: typeof first?.name === "string" ? first.name : null,
    companyId: typeof first?.id === "number" ? String(first.id) : null,
  });
}
