// The solo-mode proxy: the whole backend, when there are no accounts.
//
// It does exactly what `convex/ledger.ts` does, minus everything that only
// exists because there are several people — no membership lookup, no entity
// allowlist, no role check. There is one person and one key, and the key is
// whatever they put in `LEDGER_API_KEY`, so what they can do is what Ledger
// says that key can do. That is the honest boundary for this mode, and it is
// enforced by Ledger rather than here.
//
// THE ONE INVARIANT IT STILL KEEPS: the key never reaches the browser. It is
// read from `process.env` in a server route handler and attached here. A
// browser calling Ledger directly would work — Ledger sends
// `Access-Control-Allow-Origin: *` — and would put a long-lived credential in
// every reader's devtools, which is why this file exists at all rather than a
// `NEXT_PUBLIC_LEDGER_API_KEY`.
//
// THIS ENDPOINT HAS NO AUTHENTICATION, and cannot: solo mode's premise is that
// there are no accounts. Anyone who can reach the page can read the books
// through it. That is fine on localhost or behind a private network, and it is
// a data breach on the public internet — `SoloExposureBanner` says so on screen
// and the README says so in bold.

import { NextResponse } from "next/server";
import { apiUrl, normalizeBaseUrl } from "@/convex/lib/url";

export const dynamic = "force-dynamic";

type ProxyRequest = { path?: unknown; method?: unknown; body?: unknown };

export async function POST(request: Request) {
  const url = process.env.LEDGER_URL;
  const key = process.env.LEDGER_API_KEY;
  if (!url || !key) {
    // Reachable only if `LEDGER_URL` was set at build time (which is what put
    // the app in solo mode) and is missing at run time — a Vercel project with
    // the variable scoped to the wrong environment, most often.
    return NextResponse.json(
      {
        error: {
          code: "not_configured",
          message: "This deployment is in solo mode but LEDGER_URL or LEDGER_API_KEY is missing.",
          hint: "Set both on the server and restart. See web/README.md.",
        },
      },
      { status: 500 },
    );
  }

  let payload: ProxyRequest;
  try {
    payload = (await request.json()) as ProxyRequest;
  } catch {
    return NextResponse.json(
      { error: { code: "invalid_request", message: "Body must be JSON." } },
      { status: 400 },
    );
  }

  if (typeof payload.path !== "string") {
    return NextResponse.json(
      { error: { code: "invalid_request", message: "`path` is required." } },
      { status: 400 },
    );
  }
  // Same guard as the Convex path, from the same module: the path must be under
  // `/v1` and must not be able to redirect the request at another host. This is
  // the check that stops a crafted `path` turning this handler into an open
  // proxy that leaks the API key.
  let target: string;
  try {
    target = apiUrl(normalizeBaseUrl(url), payload.path);
  } catch (thrown) {
    return NextResponse.json(
      {
        error: {
          code: "invalid_request",
          message: thrown instanceof Error ? thrown.message : "Refusing that path.",
        },
      },
      { status: 400 },
    );
  }

  const method = typeof payload.method === "string" ? payload.method.toUpperCase() : "GET";
  const hasBody = payload.body !== undefined && method !== "GET" && method !== "HEAD";

  let response: Response;
  try {
    response = await fetch(target, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        ...(hasBody ? { "Content-Type": "application/json" } : {}),
      },
      ...(hasBody ? { body: JSON.stringify(payload.body) } : {}),
    });
  } catch {
    return NextResponse.json(
      {
        error: {
          code: "unavailable",
          message: `Couldn't reach ${normalizeBaseUrl(url)}.`,
          hint: "Check LEDGER_URL and that the deployment is up.",
        },
      },
      { status: 502 },
    );
  }

  const text = await response.text();

  // A failure with no body did not come from Ledger. Every Ledger response is
  // JSON, errors included, so an empty 404 means the URL reached something else
  // that is listening — and that something is nearly always the Convex *client*
  // endpoint rather than the HTTP actions one. The two differ by a single port
  // locally (3210 against 3211) and by `.convex.cloud` against `.convex.site`
  // on Convex's hosting, both are printed side by side when a deployment
  // starts, and both are reasonably called "the API", so putting the wrong one
  // in LEDGER_URL is the easiest mistake in this setup to make and the hardest
  // to see: every request 404s, and the screen said only "HTTP 404" — a status
  // with no hint attached, which is the exact failure this codebase refuses to
  // ship anywhere else.
  if (!response.ok && !text) {
    const base = normalizeBaseUrl(url);
    return NextResponse.json(
      {
        error: {
          code: "not_a_ledger",
          message: `${base} answered HTTP ${response.status} with an empty body, so it is not a Ledger deployment.`,
          hint:
            "LEDGER_URL must be the deployment's CONVEX_SITE_URL — its HTTP actions URL — not CONVEX_URL. " +
            "Locally that is the next port up (3211 rather than 3210); on Convex's hosting it ends in " +
            ".convex.site rather than .convex.cloud. Both are in the Ledger's own .env.local, and " +
            "`curl <LEDGER_URL>/v1/discover` answers JSON from the right one.",
          field: "LEDGER_URL",
          details: { ledger_url: base, status: response.status },
        },
      },
      { status: 502 },
    );
  }

  // Ledger's own status and body are passed through unchanged, because its
  // errors carry `code`, `message`, `hint` and `field`, and the UI renders all
  // four. Rewriting them here would replace the documentation with a worse
  // paraphrase.
  try {
    return NextResponse.json(text ? JSON.parse(text) : null, { status: response.status });
  } catch {
    return NextResponse.json(
      {
        error: {
          code: "bad_gateway",
          message: `${normalizeBaseUrl(url)} did not return JSON (HTTP ${response.status}).`,
          hint:
            "Check that LEDGER_URL points at a Ledger deployment — it is that deployment's " +
            "CONVEX_SITE_URL, http://127.0.0.1:3211 for one running locally.",
        },
      },
      { status: 502 },
    );
  }
}
