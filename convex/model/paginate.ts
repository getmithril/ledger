// Listing conventions.
//
// One envelope for every list endpoint, with an opaque cursor. Offsets are
// avoided deliberately: an agent paging through a ledger while another process
// posts to it would silently skip or repeat rows, and a skipped row in a
// general ledger export is a wrong trial balance.

import { fail } from "../lib/errors";

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 500;

export function readLimit(query: Record<string, string>): number {
  const raw = query.limit;
  if (raw === undefined) return DEFAULT_LIMIT;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    fail("invalid_field", "`limit` must be a positive integer.", { field: "limit" });
  }
  if (n > MAX_LIMIT) {
    fail("invalid_field", `\`limit\` must be at most ${MAX_LIMIT}.`, {
      field: "limit",
      hint: "Page with the `cursor` returned in `page.next_cursor`.",
    });
  }
  return n;
}

/**
 * `?search=` over a handful of fields, the same way everywhere.
 *
 * Substring, case-insensitive, no ranking. That is a deliberate ceiling rather
 * than a first cut: these lists are already filtered in code (see `pageOf`), the
 * fields worth matching are short — a document number, a party name, a
 * reference — and a scoring function would make the order of a result set
 * depend on something no caller can see or reproduce.
 *
 * Undefined fields are skipped, so callers can pass optional columns straight
 * in without the `?? ""` at every site.
 */
export function matches(needle: string, ...fields: (string | undefined)[]): boolean {
  const q = needle.trim().toLowerCase();
  if (!q) return true;
  return fields.some((f) => f !== undefined && f.toLowerCase().includes(q));
}

export type Page<T> = {
  data: T[];
  page: { count: number; has_more: boolean; next_cursor: string | null };
};

/** Cursor over an in-memory result set. Convex's own paginator is stream-based
 *  and does not compose with the post-filtering several of these endpoints do,
 *  so lists that must be filtered in code page over the filtered array. */
export function pageOf<T>(rows: T[], limit: number, cursor: string | undefined, key: (row: T) => string): Page<T> {
  let start = 0;
  if (cursor) {
    const idx = rows.findIndex((r) => key(r) === cursor);
    if (idx === -1) {
      fail("invalid_field", "`cursor` does not point at a row in this result set.", {
        field: "cursor",
        hint: "Cursors are only valid for the same filters they were issued with. Restart from the first page.",
      });
    }
    start = idx + 1;
  }
  const slice = rows.slice(start, start + limit);
  const hasMore = start + limit < rows.length;
  return {
    data: slice,
    page: {
      count: slice.length,
      has_more: hasMore,
      next_cursor: hasMore && slice.length > 0 ? key(slice[slice.length - 1]) : null,
    },
  };
}
