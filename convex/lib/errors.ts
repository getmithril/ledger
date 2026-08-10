// Structured, actionable errors.
//
// The single biggest difference between an API a human integrates once and an
// API an agent drives continuously is what happens when a call is wrong. A
// human reads the docs, fixes the call, and never sees the error again. An
// agent reads *the error* — it is the only documentation available at the
// moment it matters — and it has one or two attempts before it gives up and
// invents something. So every failure here carries four things:
//
//   code   — stable, machine-matchable, never reworded
//   message— what went wrong, in plain language
//   hint   — what to do instead, concretely, naming the field or endpoint
//   field  — the exact JSON path that was wrong, when there is one
//
// `details` carries structured extras (e.g. the actual debit/credit totals on
// an unbalanced entry) so the agent does not have to parse them out of prose.

export type LedgerErrorCode =
  // auth
  | "unauthorized"
  | "forbidden"
  | "invalid_api_key"
  | "expired_api_key"
  // request shape
  | "invalid_request"
  | "missing_field"
  | "invalid_field"
  | "unsupported_method"
  | "not_found"
  | "conflict"
  | "idempotency_conflict"
  // domain
  | "entity_not_found"
  | "account_not_found"
  | "account_ambiguous"
  | "account_inactive"
  | "party_not_found"
  | "tax_code_not_found"
  | "unbalanced_entry"
  | "period_closed"
  | "invalid_period"
  | "invalid_date_range"
  | "currency_mismatch"
  | "missing_fx_rate"
  | "document_not_open"
  | "overallocated"
  | "implausible_settlement"
  | "already_posted"
  | "already_void"
  | "immutable"
  | "unsupported_jurisdiction"
  | "internal";

const STATUS_BY_CODE: Record<LedgerErrorCode, number> = {
  unauthorized: 401,
  forbidden: 403,
  invalid_api_key: 401,
  expired_api_key: 401,
  invalid_request: 400,
  missing_field: 400,
  invalid_field: 400,
  unsupported_method: 405,
  not_found: 404,
  conflict: 409,
  idempotency_conflict: 409,
  entity_not_found: 404,
  account_not_found: 404,
  account_ambiguous: 409,
  account_inactive: 422,
  party_not_found: 404,
  tax_code_not_found: 404,
  unbalanced_entry: 422,
  period_closed: 422,
  invalid_period: 400,
  invalid_date_range: 400,
  currency_mismatch: 422,
  implausible_settlement: 422,
  missing_fx_rate: 422,
  document_not_open: 422,
  overallocated: 422,
  already_posted: 409,
  already_void: 409,
  immutable: 409,
  unsupported_jurisdiction: 400,
  internal: 500,
};

export type LedgerErrorBody = {
  code: LedgerErrorCode;
  message: string;
  hint?: string;
  field?: string;
  details?: Record<string, unknown>;
  docs?: string;
};

export class LedgerError extends Error {
  readonly body: LedgerErrorBody;

  constructor(body: LedgerErrorBody) {
    super(`${body.code}: ${body.message}`);
    this.name = "LedgerError";
    this.body = body;
  }

  get status(): number {
    return STATUS_BY_CODE[this.body.code] ?? 500;
  }
}

export function fail(
  code: LedgerErrorCode,
  message: string,
  extra: Omit<LedgerErrorBody, "code" | "message"> = {},
): never {
  throw new LedgerError({ code, message, ...extra });
}

/** Convex serializes thrown errors as strings across the action/mutation boundary.
 *  We tunnel the structured body through the message so the HTTP layer can
 *  rebuild it verbatim rather than degrading everything to a 500. */
const TUNNEL = "__LEDGER_ERROR__";

export function encodeError(e: LedgerError): string {
  return TUNNEL + JSON.stringify(e.body);
}

export function decodeError(raw: unknown): LedgerError | null {
  const s = typeof raw === "string" ? raw : raw instanceof Error ? raw.message : "";
  const at = s.indexOf(TUNNEL);
  if (at === -1) return null;
  // Convex may append its own framing after the payload; scan for the JSON object.
  const json = s.slice(at + TUNNEL.length);
  const end = matchingBrace(json);
  if (end === -1) return null;
  try {
    return new LedgerError(JSON.parse(json.slice(0, end + 1)) as LedgerErrorBody);
  } catch {
    return null;
  }
}

function matchingBrace(s: string): number {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}
