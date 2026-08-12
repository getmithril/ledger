// Reaching Ason from the server: where the token comes from, and where a call
// is allowed to go.
//
// SERVER ONLY, for the same reason `lib/ledger/server.ts` is: it holds a
// credential. An Ason bearer token can read every payslip in the company and —
// now that these screens write — can also change a wage and close a month, so
// it stays on this side of the wire and the browser sends paths instead.
//
// WHERE THE TOKEN LIVES. In Ledger's own credentials table, against the entity
// whose books the payroll posts to, under the provider slug `ason`. That is the
// same place the bexio token goes and the same rules apply: storing one needs
// `credentials.manage`, reading one back needs an `admin` key AND that
// capability, and every read writes a `credential.reveal` row naming the key.
//
// WHICH HAS A CONSEQUENCE WORTH STATING PLAINLY: a bookkeeper cannot drive
// these screens. The role carries `books.write` but not `credentials.manage`,
// so the reveal is refused and the payroll screens answer with that refusal
// rather than a blank page. An owner or an admin can. The alternative — a
// second, weaker door onto the same secret — is not a trade this app gets to
// make quietly, so it is left where the permission model put it.
//
// The METADATA on the credential is what makes the connection a connection
// rather than a token: `tenant_id` and `payroll_id` say which of Ason's
// payrolls these books are about, and they are not secret, so any reader can
// see "connected to Muster AG / Payroll 2026" without the reveal.

import { callLedger, failure, type LedgerResult } from "@/lib/ledger/server";
import type { AsonCredentialRow } from "./types";

/** Their sandbox, and the default the connector uses. A tenant on their
 *  production host overrides it with `base_url` on the credential rather than
 *  by an environment variable, because two companies in one deployment can be
 *  on different hosts. */
const DEFAULT_BASE = "https://sandbox-api.asonpayroll.com";

export type AsonConnection = {
  credentialId: string;
  token: string;
  baseUrl: string;
  tenantId?: string;
  payrollId?: string;
  tenantName?: string;
  payrollName?: string;
};

type Resolved = { ok: true; connection: AsonConnection } | { ok: false; failure: LedgerResult };

// ------------------------------------------------------------- the token
//
// Revealed once and held for ten minutes, keyed by organization and entity.
//
// Not an optimization. `GET .../credentials/{id}/secret` writes an audit row on
// every call — deliberately, because "who read this token" is the question you
// want answered afterwards — and a screen that polls a payrun period would turn
// that record into a log nobody can read. One row per ten minutes of somebody
// working in payroll is a true summary of what happened; one row per request is
// noise that hides the next real one.
//
// In memory, and therefore per server instance and gone on restart, which is
// the right lifetime for a copy of somebody else's secret.

type Held = { token: string; at: number };
const TOKENS = new Map<string, Held>();
const TOKEN_TTL_MS = 10 * 60_000;

/** Forget a held token — after the credential is rotated or removed, so the
 *  next call fetches the new one instead of failing for ten minutes. */
export function forgetAsonToken(organizationId: string | null | undefined, entityId: string) {
  TOKENS.delete(`${organizationId ?? "solo"}:${entityId}`);
}

/**
 * The connection for one entity, or the failure that stopped us getting it.
 *
 * Two calls to Ledger: the credential list (which is public enough to say a
 * connection exists) and the reveal (which is not). The metadata comes from the
 * first, so a caller that only needs to know whether payroll is connected never
 * reaches the second — and the audit log stays about reads that mattered.
 */
export async function asonConnection(
  organizationId: string | null | undefined,
  entityId: string,
): Promise<Resolved> {
  const listed = await callLedger({
    organizationId,
    path: `/v1/entities/${encodeURIComponent(entityId)}/credentials?provider=ason`,
  });
  if (listed.status >= 300) return { ok: false, failure: listed };

  const rows = (listed.body as { data?: AsonCredentialRow[] } | null)?.data ?? [];
  const credential = rows[0];
  if (!credential) {
    return {
      ok: false,
      failure: failure(
        "not_connected",
        "No Ason token is held for these books.",
        409,
        { hint: "Connect the payroll engine first — Payroll → Connect Ason." },
      ),
    };
  }

  const metadata = credential.metadata ?? {};
  const baseUrl = String(metadata.base_url ?? DEFAULT_BASE).replace(/\/+$/, "");

  const cacheKey = `${organizationId ?? "solo"}:${entityId}`;
  const held = TOKENS.get(cacheKey);
  let token = held && Date.now() - held.at < TOKEN_TTL_MS ? held.token : undefined;

  if (!token) {
    const revealed = await callLedger({
      organizationId,
      path: `/v1/entities/${encodeURIComponent(entityId)}/credentials/${encodeURIComponent(credential.id)}/secret`,
    });
    if (revealed.status >= 300) {
      // A refusal here is nearly always the permission model rather than a
      // broken connection, and the generic wording — "this role cannot manage
      // credentials" — sends somebody looking for a settings page. Say what it
      // means on a payroll screen instead, and keep Ledger's own hint under it.
      if (revealed.status === 403) {
        return {
          ok: false,
          failure: failure(
            "forbidden",
            "Working in payroll needs the payroll engine's token, and this role may not read it.",
            403,
            {
              hint:
                "Reading a stored credential is `credentials.manage`, which owners and admins hold. " +
                "The payroll runs already imported into these books are readable without it.",
            },
          ),
        };
      }
      return { ok: false, failure: revealed };
    }
    const secret = (revealed.body as { secret?: string } | null)?.secret;
    if (!secret) {
      return {
        ok: false,
        failure: failure("not_connected", "The stored Ason credential has no token in it.", 409, {
          hint: "Reconnect on Payroll → Connect Ason.",
        }),
      };
    }
    // Their Swagger UI asks you to type the value as `Bearer <token>`, so half
    // the tokens anybody pastes carry the prefix and the other half do not.
    // Sending it twice is a 401 that looks exactly like a wrong token.
    token = secret.trim().replace(/^Bearer\s+/i, "");
    TOKENS.set(cacheKey, { token, at: Date.now() });
  }

  return {
    ok: true,
    connection: {
      credentialId: credential.id,
      token,
      baseUrl,
      tenantId: metadata.tenant_id ? String(metadata.tenant_id) : undefined,
      payrollId: metadata.payroll_id ? String(metadata.payroll_id) : undefined,
      tenantName: metadata.tenant_name ? String(metadata.tenant_name) : undefined,
      payrollName: metadata.payroll_name ? String(metadata.payroll_name) : undefined,
    },
  };
}

// --------------------------------------------------------------- the path
//
// The browser names the endpoint. That is the whole interface — no allowlist of
// operations here, because a list of the twenty Ason calls these screens make
// would be a list to extend every time a screen grows, and the thing actually
// worth checking is not WHICH of their endpoints is being called but that it is
// THEIRS.

/** Tokens the browser writes instead of ids it should not have to know. The
 *  connection supplies both, so a screen asks for
 *  `/api/tenants/{tenant}/payrolls/{payroll}/payrunperiods` and the server
 *  fills them in — and a request that arrives before payroll is chosen fails
 *  with a sentence rather than a 404 from Ason about a literal `{payroll}`. */
function substitute(path: string, connection: AsonConnection): string | { error: string } {
  let out = path;
  if (out.includes("{tenant}")) {
    if (!connection.tenantId) return { error: "No Ason tenant is chosen for these books." };
    out = out.replaceAll("{tenant}", encodeURIComponent(connection.tenantId));
  }
  if (out.includes("{payroll}")) {
    if (!connection.payrollId) return { error: "No Ason payroll is chosen for these books." };
    out = out.replaceAll("{payroll}", encodeURIComponent(connection.payrollId));
  }
  return out;
}

/**
 * The check that keeps this handler, and the token it holds, pointed at Ason.
 *
 * A path and not a URL: no scheme, no host, no `..`, and it must start `/api/`
 * because that is where their whole surface lives. Without this the `path` in
 * a request body is an open redirect with a payroll credential attached to it.
 */
export function asonPath(raw: unknown): { ok: true; path: string } | { ok: false; why: string } {
  if (typeof raw !== "string" || raw === "") return { ok: false, why: "`path` is required." };
  if (!raw.startsWith("/api/")) return { ok: false, why: "An Ason path starts with /api/." };
  if (raw.startsWith("//")) return { ok: false, why: "That is a host, not a path." };
  if (raw.includes("..")) return { ok: false, why: "A path may not contain `..`." };
  if (/[\s<>]/.test(raw)) return { ok: false, why: "That path has whitespace in it." };
  return { ok: true, path: raw };
}

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

export type AsonCall = {
  path: string;
  method?: string;
  body?: unknown;
  /** An array REPEATS the parameter — `?lookupNames=A&lookupNames=B`, which is
   *  how their API takes a list. Comma-separating one instead is not an error
   *  on their side: `?lookupNames=A,B` answers 200 with a single row of nulls,
   *  which is the failure mode worth spending a type on. */
  query?: Record<string, string | number | boolean | string[] | undefined>;
};

/**
 * One call to Ason, with the token attached and every failure already in the
 * shape this app's screens render — `code`, `message`, `hint`.
 *
 * It never throws, for the reason `callLedger` does not: a handler that had to
 * tell "Ason said no" from "we could not reach Ason" by catching would
 * eventually catch one as the other, and they are different sentences.
 */
export async function callAson(
  connection: AsonConnection,
  call: AsonCall,
): Promise<LedgerResult> {
  const method = (call.method ?? "GET").toUpperCase();
  if (!METHODS.has(method)) {
    return failure("invalid_request", `${method} is not a method this proxy forwards.`, 400);
  }

  const checked = asonPath(call.path);
  if (!checked.ok) return failure("invalid_request", checked.why, 400);

  const filled = substitute(checked.path, connection);
  if (typeof filled !== "string") {
    return failure("not_connected", filled.error, 409, {
      hint: "Choose the tenant and payroll on Payroll → Connect Ason.",
    });
  }

  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(call.query ?? {})) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) {
      for (const one of value) if (one !== "") search.append(key, String(one));
      continue;
    }
    search.set(key, String(value));
  }
  const rendered = search.toString();
  const url = `${connection.baseUrl}${filled}${rendered ? `?${rendered}` : ""}`;

  const hasBody = call.body !== undefined && method !== "GET";

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${connection.token}`,
        Accept: "application/json",
        ...(hasBody ? { "Content-Type": "application/json" } : {}),
      },
      ...(hasBody ? { body: JSON.stringify(call.body) } : {}),
      cache: "no-store",
    });
  } catch {
    return failure("unavailable", `Couldn't reach Ason at ${connection.baseUrl}.`, 502, {
      hint: "Check the base URL on the credential, and that their API is up.",
    });
  }

  const text = await response.text();
  let body: unknown = null;
  try {
    body = text === "" ? null : JSON.parse(text);
  } catch {
    body = text;
  }

  if (response.ok) return { status: response.status, body };

  // THREE ERROR SHAPES, and the screen wants a sentence from any of them:
  //
  //   a bare string      "Case value start must be UTC"
  //   problem details    { detail, title }
  //   a .NET EXCEPTION   { StatusCode, Message, StackTrace } — PascalCase, and
  //                      the stack is a hundred lines of their internals. It
  //                      arrives on a 500 from inside their regulation scripts,
  //                      and rendering it whole put a C# stack trace in a
  //                      bookkeeping app's error panel.
  //
  // The stack is kept in `details` rather than dropped: it names the function
  // that threw, which is the only clue anybody has about what the engine wanted
  // — the one that sent this comment into existence was
  // `Swissdec5.CaseChange.EmployeeAddressFieldVisibility()`, a validation
  // reaching for an address the employee did not have yet.
  const problem = body as
    | { title?: string; detail?: string; Message?: string; StackTrace?: string; errors?: unknown }
    | string
    | null;
  const message =
    typeof problem === "string"
      ? problem.slice(0, 400)
      : (problem?.detail ??
        problem?.Message ??
        problem?.title ??
        `Ason answered HTTP ${response.status}.`);

  // A 500 is not a refusal. Their engine broke on the way through, which means
  // what you sent may be perfectly valid and something ELSE about this employee
  // is missing — a distinction worth drawing, because "invalid" sends somebody
  // to re-read a form that was already right.
  const faulted = response.status >= 500;

  return failure(
    response.status === 401
      ? "unauthorized"
      : response.status === 404
        ? "not_found"
        : faulted
          ? "engine_fault"
          : "refused",
    message,
    response.status,
    {
      hint:
        response.status === 401
          ? "The stored token was rejected. Reconnect on Payroll → Connect Ason."
          : faulted
            ? "This is a fault INSIDE Ason, not a rejection of what you sent — nothing was booked here, and it usually means the engine expected something else about this employee to exist first."
            : "This came from Ason, not from the ledger. Nothing was booked.",
      details:
        typeof problem === "object" && problem
          ? { ason: { ...problem, StackTrace: undefined }, stack: problem.StackTrace }
          : undefined,
    },
  );
}

/**
 * Verify a token BEFORE it is stored, and say whose it is.
 *
 * The same move the bexio step makes on the way in: one cheap authenticated
 * call, made with a token nobody has saved yet, so a wrong one fails on the
 * form in front of the person who can fix it rather than inside a sync three
 * weeks later. `GET /api/tenants` is that call, and what comes back — the
 * tenants this token can see — is also the list the connect screen has to show
 * next, so the check and the first step are one request.
 */
export async function probeAson(
  token: string,
  baseUrl: string,
): Promise<{ ok: true; tenants: unknown } | { ok: false; error: string }> {
  const clean = token.trim().replace(/^Bearer\s+/i, "");
  if (!clean) return { ok: false, error: "Paste the API token." };

  let response: Response;
  try {
    response = await fetch(`${baseUrl.replace(/\/+$/, "")}/api/tenants`, {
      headers: { Authorization: `Bearer ${clean}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (thrown) {
    const timedOut = thrown instanceof Error && /time|abort/i.test(thrown.name + thrown.message);
    return { ok: false, error: timedOut ? "Ason didn't answer in time." : "Couldn't reach Ason." };
  }

  if (response.status === 401 || response.status === 403) {
    return { ok: false, error: "Ason rejected that token." };
  }
  const text = await response.text();
  if (!response.ok) {
    return { ok: false, error: `Ason answered HTTP ${response.status}.` };
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    const items = Array.isArray(parsed)
      ? parsed
      : ((parsed as { items?: unknown[] } | null)?.items ?? []);
    return { ok: true, tenants: items };
  } catch {
    return { ok: false, error: "Ason did not answer with JSON, so that host is not their API." };
  }
}
