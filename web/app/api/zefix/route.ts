// The register lookup, server side.
//
// Two reasons it is not a browser fetch: zefix.ch sends no CORS headers, so it
// would fail; and it would tell a third party who is looking up which company,
// from the visitor's own IP, at the moment they are signing up. One egress
// point instead — this handler — which is also the thing to rate-limit or swap
// for a paid feed later.
//
// No credentials anywhere: the ZefixREST endpoints used here are public, which
// is why this works identically in both shapes of the app and needs nothing in
// the environment.
//
// It never fails the request. A register that is down, slow or reshaped answers
// `{ hits: [] }` with a `note`, and the form falls back to the plain name field
// — a company too new to be registered has to be able to open books anyway.

import { NextResponse } from "next/server";
import {
  formatUid,
  isActive,
  looksLikeUid,
  normalizeDetail,
  normalizeSearch,
} from "@/lib/ledger/zefix";

export const dynamic = "force-dynamic";

const BASE = "https://www.zefix.ch/ZefixREST/api/v1";
const TIMEOUT_MS = 8000;

/** AbortController rather than `AbortSignal.timeout`, which is the pair
 *  available in every runtime this may be deployed on. */
async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: { "Content-Type": "application/json", Accept: "application/json", ...init?.headers },
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`Zefix answered HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function unavailable(thrown: unknown) {
  const message = thrown instanceof Error ? thrown.message : String(thrown);
  return NextResponse.json({
    hits: [],
    firm: null,
    note: /abort/i.test(message)
      ? "The commercial register didn't answer in time."
      : "The commercial register couldn't be reached.",
  });
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const ehraid = url.searchParams.get("ehraid");

  // ── one firm, in full ──────────────────────────────────────────────
  if (ehraid) {
    if (!/^\d{1,12}$/.test(ehraid)) {
      return NextResponse.json({ hits: [], firm: null, note: "Not a register id." });
    }
    try {
      const firm = normalizeDetail(await fetchJson(`${BASE}/firm/${ehraid}.json`));
      return NextResponse.json({ firm, hits: [] });
    } catch (thrown) {
      return unavailable(thrown);
    }
  }

  // ── search ─────────────────────────────────────────────────────────
  const query = (url.searchParams.get("q") ?? "").trim();
  // Two characters match half the register and the endpoint is somebody else's
  // to pay for.
  if (query.length < 3) return NextResponse.json({ hits: [], firm: null });

  try {
    const payload = await fetchJson(`${BASE}/firm/search`, {
      method: "POST",
      body: JSON.stringify({
        // A UID goes through the same `name` field — the dedicated `uid` field
        // 500s — tidied into canonical shape first so a pasted "CHE281844617"
        // still matches.
        name: looksLikeUid(query) ? formatUid(query) : query,
        languageKey: "de",
        maxEntries: 12,
        offset: 0,
      }),
    });
    // Struck-off companies are dropped rather than shown greyed out: nobody
    // opening books today wants one, and a list of ten dead entries buries the
    // live one.
    return NextResponse.json({ hits: normalizeSearch(payload).filter(isActive), firm: null });
  } catch (thrown) {
    return unavailable(thrown);
  }
}
