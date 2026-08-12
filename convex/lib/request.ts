// Reading fields out of a request body, with errors an agent can act on.
//
// The pattern throughout: every accessor names the field it was looking at and
// says what it expected. A bare "invalid input" forces a caller to guess; these
// force nothing.

import { fail } from "./errors";

export type Json = Record<string, unknown>;

export function asObject(value: unknown, what = "The request body"): Json {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail("invalid_request", `${what} must be a JSON object.`, {
      hint: "Send Content-Type: application/json with an object at the top level.",
    });
  }
  return value as Json;
}

/** The shape an address is stored in. Snake_case on the wire, both ways. */
export type StoredAddress = {
  line1?: string;
  line2?: string;
  city?: string;
  region?: string;
  postalCode?: string;
  country?: string;
};

const ADDRESS_FIELDS = ["line1", "line2", "city", "region", "postal_code", "country"] as const;

/** Read a nested address.
 *
 *  Nested objects used to be passed to the database untouched, so a misspelled
 *  key inside one skipped this layer entirely and surfaced as a 500 with the
 *  storage validator pasted into the message. An object one level down gets the
 *  same treatment as the top level: named field, did-you-mean, no leak. */
export function readAddress(value: unknown, field = "address"): StoredAddress | undefined {
  if (value === null || value === undefined) return undefined;
  const raw = asObject(value, `\`${field}\``);
  // `postalCode` was the only spelling that ever worked, so it keeps working.
  const normalized: Json = { ...raw };
  if (normalized.postalCode !== undefined && normalized.postal_code === undefined) {
    normalized.postal_code = normalized.postalCode;
  }
  delete normalized.postalCode;
  rejectUnknown(normalized, ADDRESS_FIELDS, `\`${field}\``);

  const out: StoredAddress = {};
  for (const key of ["line1", "line2", "city", "region", "country"] as const) {
    const v = normalized[key];
    if (v !== undefined) out[key] = strField(v, `${field}.${key}`);
  }
  if (normalized.postal_code !== undefined) {
    out.postalCode = strField(normalized.postal_code, `${field}.postal_code`);
  }
  return out;
}

function strField(v: unknown, field: string): string {
  if (typeof v !== "string") {
    fail("invalid_field", `\`${field}\` must be a string.`, { field });
  }
  const s = v.trim();
  if (s.length > 400) {
    fail("invalid_field", `\`${field}\` must be at most 400 characters.`, { field });
  }
  return s;
}

export function str(body: Json, field: string, opts: { max?: number } = {}): string {
  const v = body[field];
  if (typeof v !== "string" || v.trim() === "") {
    fail(v === undefined ? "missing_field" : "invalid_field", `\`${field}\` is required and must be a non-empty string.`, {
      field,
    });
  }
  const s = (v as string).trim();
  if (opts.max && s.length > opts.max) {
    fail("invalid_field", `\`${field}\` must be at most ${opts.max} characters.`, { field });
  }
  return s;
}

export function optStr(body: Json, field: string, opts: { max?: number } = {}): string | undefined {
  const v = body[field];
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string") {
    fail("invalid_field", `\`${field}\` must be a string when provided.`, { field });
  }
  const s = (v as string).trim();
  if (opts.max && s.length > opts.max) {
    fail("invalid_field", `\`${field}\` must be at most ${opts.max} characters.`, { field });
  }
  return s || undefined;
}

/** An id that belongs to some other system — a payroll engine's employee id, a
 *  bank's transaction id, a payrun reference. Always a KEY, never a label.
 *
 *  The distinction is worth a validator because getting it wrong fails silently
 *  and then permanently. An external id is what an upsert MATCHES ON, so a
 *  caller that sends a description instead of the key does not get an error: it
 *  gets a second row that no later sync will ever match again. Both rows then
 *  answer to the same person and neither is complete — and where history is
 *  derived by joining on this exact value, as payroll history is, it comes back
 *  empty for both. Nothing downstream can tell which one is real.
 *
 *  Whitespace is the tell. Engine keys are uuids, integers and slugs; a value
 *  with a space in it is a sentence somebody assembled for a human to read. */
export function requireKeyShape(value: string, field: string): string {
  if (/\s/.test(value)) {
    fail("invalid_field", `\`${field}\` must be the other system's id, not a description of the record.`, {
      field,
      hint:
        "Send the key an upsert can match on — the engine's own id, e.g. " +
        '"dbe62eb4-d938-42ba-a3f4-b496015d260f". A human-readable name belongs in `name`, ' +
        "`first_name` and `last_name`, which are stored alongside it.",
      details: { received: value },
    });
  }
  return value;
}

export function num(body: Json, field: string): number {
  const v = body[field];
  if (typeof v !== "number" || !Number.isFinite(v)) {
    fail(v === undefined ? "missing_field" : "invalid_field", `\`${field}\` is required and must be a number.`, {
      field,
    });
  }
  return v as number;
}

export function optNum(body: Json, field: string): number | undefined {
  const v = body[field];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v)) {
    fail("invalid_field", `\`${field}\` must be a number when provided.`, { field });
  }
  return v as number;
}

export function bool(body: Json, field: string, fallback: boolean): boolean {
  const v = body[field];
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "boolean") {
    fail("invalid_field", `\`${field}\` must be true or false.`, { field });
  }
  return v as boolean;
}

export function enumOf<T extends string>(
  body: Json,
  field: string,
  allowed: readonly T[],
  fallback?: T,
): T {
  const v = body[field];
  if (v === undefined || v === null || v === "") {
    if (fallback !== undefined) return fallback;
    fail("missing_field", `\`${field}\` is required.`, {
      field,
      hint: `One of: ${allowed.join(", ")}.`,
    });
  }
  if (typeof v !== "string" || !allowed.includes(v as T)) {
    fail("invalid_field", `\`${field}\` must be one of: ${allowed.join(", ")}.`, {
      field,
      details: { allowed, received: v },
    });
  }
  return v as T;
}

export function arr(body: Json, field: string, opts: { min?: number; max?: number } = {}): unknown[] {
  const v = body[field];
  if (!Array.isArray(v)) {
    fail(v === undefined ? "missing_field" : "invalid_field", `\`${field}\` is required and must be an array.`, {
      field,
    });
  }
  const a = v as unknown[];
  if (opts.min !== undefined && a.length < opts.min) {
    fail("invalid_field", `\`${field}\` must contain at least ${opts.min} item(s).`, { field });
  }
  if (opts.max !== undefined && a.length > opts.max) {
    fail("invalid_field", `\`${field}\` must contain at most ${opts.max} items.`, {
      field,
      hint: "Split the request into batches.",
    });
  }
  return a;
}

export function optRecord(body: Json, field: string): Record<string, string> | undefined {
  const v = body[field];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "object" || Array.isArray(v)) {
    fail("invalid_field", `\`${field}\` must be an object of string values.`, { field });
  }
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (typeof val !== "string") {
      fail("invalid_field", `\`${field}.${k}\` must be a string.`, { field: `${field}.${k}` });
    }
    out[k] = val as string;
  }
  return out;
}

/** Reject fields the endpoint does not know about.
 *
 *  This is deliberately strict, and it is a kindness. A silently ignored
 *  `tax_rate` on an invoice line is a wrong set of books that nobody notices
 *  for a quarter; a 400 saying "unknown field `tax_rate` — did you mean
 *  `tax_code`?" is fixed in one retry. */
export function rejectUnknown(body: Json, known: readonly string[], where: string): void {
  const extra = Object.keys(body).filter((k) => !known.includes(k));
  if (extra.length === 0) return;
  const suggestions = extra
    .map((k) => ({ k, near: nearest(k, known) }))
    .filter((s) => s.near)
    .map((s) => `\`${s.k}\` → did you mean \`${s.near}\`?`);
  fail("invalid_field", `Unknown field(s) on ${where}: ${extra.map((k) => `\`${k}\``).join(", ")}.`, {
    field: extra[0],
    hint:
      (suggestions.length ? suggestions.join(" ") + " " : "") +
      `Accepted fields: ${known.join(", ")}.`,
    details: { unknown: extra, accepted: known },
  });
}

/** The same strictness for the query string.
 *
 *  A body field and a query parameter are the same promise to the caller, and
 *  an ignored one is worse in the query string because that is where the date
 *  filters live: `?as_at=2025-12-31` on a report that reads `as_of` returns a
 *  clean 200 describing today instead of the year the caller asked for, and
 *  nothing in the response says so. */
export function rejectUnknownQuery(
  query: Record<string, string>,
  known: readonly string[],
  where: string,
): void {
  const extra = Object.keys(query).filter((k) => !known.includes(k));
  if (extra.length === 0) return;
  const suggestions = extra
    .map((k) => ({ k, near: nearest(k, known) }))
    .filter((s) => s.near)
    .map((s) => `\`${s.k}\` → did you mean \`${s.near}\`?`);
  fail("invalid_field", `Unknown query parameter(s) on ${where}: ${extra.map((k) => `\`${k}\``).join(", ")}.`, {
    field: extra[0],
    hint:
      (suggestions.length ? suggestions.join(" ") + " " : "") +
      (known.length
        ? `Accepted query parameters: ${known.join(", ")}.`
        : "This endpoint takes no query parameters."),
    details: { unknown: extra, accepted: known },
  });
}

function nearest(input: string, candidates: readonly string[]): string | null {
  let best: string | null = null;
  let bestScore = Infinity;
  for (const c of candidates) {
    const d = editDistance(input, c);
    if (d < bestScore) {
      bestScore = d;
      best = c;
    }
  }
  return bestScore <= Math.max(2, Math.floor(input.length / 3)) ? best : null;
}

function editDistance(a: string, b: string): number {
  const prev = new Array(b.length + 1).fill(0).map((_, i) => i);
  const cur = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j];
  }
  return prev[b.length];
}
