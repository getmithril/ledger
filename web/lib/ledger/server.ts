// Calling Ledger from the server, in one place.
//
// SERVER ONLY. It reads `LEDGER_API_KEY` and the session cookie; importing it
// from a component would put both in the browser bundle, which is the one thing
// this app is built to prevent.
//
// This started as the body of `app/api/ledger/route.ts` and moved here when a
// second handler needed it. The agent driver opened a session, called the
// agent host and records the answer — three Ledger calls around one call to
// somewhere else — and doing that by having one route handler POST to another
// would mean forwarding cookies to ourselves over the loopback interface to
// re-derive a key we are already holding.
//
// WHAT IT DOES NOT DO is decide anything about permissions. Ledger resolves the
// key to a member and answers accordingly; a second opinion here is a second
// opinion that can be wrong, and the whole point of the key-per-session shape is
// that there is only one.

import { convexAuthNextjsToken } from "@convex-dev/auth/nextjs/server";
import { apiUrl, normalizeBaseUrl } from "@/lib/ledger/url";
import { SOLO } from "@/lib/ledger/mode";

/** What went wrong, in the shape every screen in this app already renders:
 *  `code`, `message`, and usually a `hint` written as an instruction. */
export type FailureBody = { error: { code: string; message: string } & Record<string, unknown> };

export type LedgerResult = { status: number; body: unknown };

export function failure(
  code: string,
  message: string,
  status: number,
  extra: Record<string, unknown> = {},
): { status: number; body: FailureBody } {
  return { status, body: { error: { code, message, ...extra } } };
}

/** Ledger's HTTP API, where `/v1` lives. Distinct from its client API, which is
 *  what `NEXT_PUBLIC_CONVEX_URL` points at — the two differ by `.convex.site`
 *  against `.convex.cloud`, and only one of them serves `/v1`. Derived rather
 *  than required, because two variables that must agree are two variables that
 *  eventually do not. */
export function ledgerHttpUrl(): string | null {
  const explicit = process.env.LEDGER_URL;
  if (explicit) return normalizeBaseUrl(explicit);
  const client = process.env.NEXT_PUBLIC_CONVEX_URL;
  return client ? normalizeBaseUrl(client.replace(".convex.cloud", ".convex.site")) : null;
}

// ------------------------------------------------------------- the session key
//
// Minted on demand and held for its lifetime, because minting one per request
// would write an audit row per page view and turn a key list into a log. Keyed
// by session token AND organization: the same person in two organizations holds
// two keys, and one must never be used for the other's books.
//
// In memory on purpose. It is a short-lived credential for a session that is
// itself in memory on the client; persisting it would mean a store of live keys
// with a lifetime longer than the reason they exist.

type Minted = { key: string; expiresAt: number };
const MINTED = new Map<string, Minted>();

/** Re-minted a minute early, so a call cannot start with a valid key and reach
 *  Ledger with an expired one. */
const EARLY_MS = 60_000;

async function sessionKey(token: string, organizationId: string): Promise<string> {
  const cacheKey = `${organizationId}:${token}`;
  const held = MINTED.get(cacheKey);
  if (held && held.expiresAt - EARLY_MS > Date.now()) return held.key;

  const clientUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!clientUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL is not set.");

  const response = await fetch(`${clientUrl.replace(/\/$/, "")}/api/mutation`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      path: "organizations:mintKey",
      args: { organizationId, name: "Web session", scopes: ["read", "write", "admin"] },
      format: "json",
    }),
  });

  const payload = (await response.json()) as {
    status?: string;
    value?: { apiKey?: string; expiresAt?: number };
    errorMessage?: string;
  };
  if (payload.status !== "success" || !payload.value?.apiKey) {
    // Most often: signed in, but not a member of the organization in the URL.
    throw new Error(payload.errorMessage ?? "Could not mint a key for this session.");
  }

  const minted = {
    key: payload.value.apiKey,
    expiresAt: payload.value.expiresAt ?? Date.now() + 3_600_000,
  };
  MINTED.set(cacheKey, minted);
  return minted.key;
}

// ---------------------------------------------------------------------- calling

export type LedgerCall = {
  /** Null or undefined asks for something that belongs to no organization — the
   *  jurisdiction packs, read before there is one. It goes out with NO key. */
  organizationId?: string | null;
  path: string;
  method?: string;
  body?: unknown;
  /** `Idempotency-Key`, for a write that a retry must not do twice. Only the
   *  payroll import sends one so far: a sync that dies between the POST and its
   *  response has to retry onto the same run rather than a second month of
   *  salary, and Ledger answers the original response for a repeated key. */
  idempotencyKey?: string;
};

/** Everything a call needs before it can go out, or the failure that stopped
 *  it here. Split out because there are two things to do with a Ledger
 *  response — parse it, or hand its bytes to the browser — and only one way to
 *  work out where it goes and which key it carries. */
type Resolved =
  | { ok: true; base: string; target: string; key: string }
  | { ok: false; failure: LedgerResult };

async function resolve(call: LedgerCall): Promise<Resolved> {
  let base: string | null;
  try {
    base = ledgerHttpUrl();
  } catch (thrown) {
    return {
      ok: false,
      failure: failure(
        "not_configured",
        thrown instanceof Error ? thrown.message : "LEDGER_URL is not a URL.",
        500,
        { field: "LEDGER_URL" },
      ),
    };
  }
  if (!base) {
    return {
      ok: false,
      failure: failure(
        "not_configured",
        "This deployment has neither LEDGER_URL nor NEXT_PUBLIC_CONVEX_URL set, so it has no Ledger to talk to.",
        500,
        { hint: "See web/README.md." },
      ),
    };
  }

  // ---- the key
  let key: string;
  if (SOLO) {
    const configured = process.env.LEDGER_API_KEY;
    if (!configured) {
      return {
        ok: false,
        failure: failure(
          "not_configured",
          "This deployment is in solo mode but LEDGER_API_KEY is missing.",
          500,
          { hint: "Set it on the server and restart. See web/README.md." },
        ),
      };
    }
    key = configured;
  } else {
    const token = await convexAuthNextjsToken();
    if (!token) return { ok: false, failure: failure("unauthorized", "Sign in first.", 401) };

    if (call.organizationId === undefined || call.organizationId === null) {
      // NO key at all, rather than a list of paths this file thinks are public.
      // Ledger already knows which routes need one and answers 401 for the
      // rest, and a second copy of that list here is a second copy that can be
      // wrong.
      key = "";
    } else {
      try {
        key = await sessionKey(token, call.organizationId);
      } catch (thrown) {
        return {
          ok: false,
          failure: failure(
            "forbidden",
            thrown instanceof Error ? thrown.message : "Could not authorize this session.",
            403,
          ),
        };
      }
    }
  }

  // ---- the path. The check that stops a crafted `path` pointing this handler,
  // and the key it holds, at another host.
  let target: string;
  try {
    target = apiUrl(base, call.path);
  } catch (thrown) {
    return {
      ok: false,
      failure: failure(
        "invalid_request",
        thrown instanceof Error ? thrown.message : "Refusing that path.",
        400,
      ),
    };
  }

  return { ok: true, base, target, key };
}

/**
 * One call to Ledger, with the key resolved and every failure already in the
 * shape a screen can render.
 *
 * It never throws: a handler that has to distinguish "Ledger said no" from "we
 * could not reach Ledger" by catching would eventually catch one as the other,
 * and both are things the reader needs told plainly.
 */
export async function callLedger(call: LedgerCall): Promise<LedgerResult> {
  const resolved = await resolve(call);
  if (!resolved.ok) return resolved.failure;
  const { base, target, key } = resolved;

  const method = (call.method ?? "GET").toUpperCase();
  const hasBody = call.body !== undefined && method !== "GET" && method !== "HEAD";

  let response: Response;
  try {
    response = await fetch(target, {
      method,
      headers: {
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
        ...(hasBody ? { "Content-Type": "application/json" } : {}),
        ...(call.idempotencyKey ? { "Idempotency-Key": call.idempotencyKey } : {}),
      },
      ...(hasBody ? { body: JSON.stringify(call.body) } : {}),
    });
  } catch {
    return failure("unavailable", `Couldn't reach ${base}.`, 502, {
      hint: "Check LEDGER_URL and that the deployment is up.",
    });
  }

  const text = await response.text();

  // A failure with no body did not come from Ledger — every Ledger response is
  // JSON, errors included. An empty 404 means the URL reached the Convex CLIENT
  // endpoint rather than the HTTP one. They differ by a single port locally
  // (3210 against 3211) and by .convex.cloud against .convex.site on Convex's
  // hosting, both are reasonably called "the API", and the symptom is every
  // request 404ing with nothing to read.
  if (!response.ok && !text) {
    return failure(
      "not_a_ledger",
      `${base} answered HTTP ${response.status} with an empty body, so it is not a Ledger deployment.`,
      502,
      {
        hint:
          "LEDGER_URL must be the deployment's CONVEX_SITE_URL — its HTTP actions URL — not CONVEX_URL. " +
          "Locally that is the next port up (3211 rather than 3210); on Convex's hosting it ends in " +
          ".convex.site. `curl <LEDGER_URL>/v1/discover` answers JSON from the right one.",
        field: "LEDGER_URL",
        details: { ledger_url: base, status: response.status },
      },
    );
  }

  // Ledger's own status and body pass through unchanged: its errors carry
  // `code`, `message`, `hint` and `field`, and the UI renders all four.
  // Rewriting them here would replace the documentation with a worse paraphrase.
  try {
    return { status: response.status, body: text ? JSON.parse(text) : null };
  } catch {
    return failure("bad_gateway", `${base} did not return JSON (HTTP ${response.status}).`, 502, {
      hint: "Check that LEDGER_URL points at a Ledger deployment.",
    });
  }
}

/**
 * The same call, but the bytes are the answer.
 *
 * `callLedger` reads the whole response into a string and parses it, which is
 * right for the twenty-odd JSON routes and wrong for the one that streams a
 * file: a scanned bill is megabytes, and buffering it here to hand it straight
 * on would hold it twice in a serverless function's memory for no gain.
 *
 * So this returns Ledger's own `Response` with its body untouched and its
 * stream unread — the caller pipes it to the browser and decides what headers
 * to put on it. A FAILURE still comes back as a `LedgerResult`, because a 404
 * from Ledger is JSON like every other error and the screen that asked wants to
 * render it rather than show a broken image.
 */
export async function streamLedger(call: LedgerCall): Promise<Response | LedgerResult> {
  const resolved = await resolve(call);
  if (!resolved.ok) return resolved.failure;
  const { base, target, key } = resolved;

  let response: Response;
  try {
    response = await fetch(target, {
      headers: key ? { Authorization: `Bearer ${key}` } : {},
    });
  } catch {
    return failure("unavailable", `Couldn't reach ${base}.`, 502, {
      hint: "Check LEDGER_URL and that the deployment is up.",
    });
  }

  if (!response.ok) {
    const text = await response.text();
    try {
      return { status: response.status, body: text ? JSON.parse(text) : null };
    } catch {
      return failure("bad_gateway", `${base} did not return JSON (HTTP ${response.status}).`, 502);
    }
  }
  return response;
}
