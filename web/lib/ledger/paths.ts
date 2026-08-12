// Addresses, in one place.
//
// Every screen lives under `/l/<organizationId>/<entityId>/…`, and both ids are in
// the URL rather than in a cookie or a store on purpose: a bookkeeper works two
// companies at once in two tabs, and a "current entity" held anywhere but the
// address makes the second tab silently change what the first one is showing.
// It also makes every link in this app shareable and every page reloadable.
//
// `href()` is the only thing that knows the shape. A page that builds a path by
// template literal is a page that breaks the day the shape changes.

export type Scope = { organizationId: string; entityId: string };

/** An app address inside one entity's books. `to` is a leaf like "/invoices". */
export function href(scope: Scope, to = ""): string {
  return `/l/${scope.organizationId}/${scope.entityId}${to}`;
}

/** The API path for one entity's sub-resource. The mirror of `href`, for
 *  `useLedger` — so a page states its route once and derives both. */
export function api(entityId: string, to = ""): string {
  return `/v1/entities/${entityId}${to}`;
}

/**
 * Where a stored document's BYTES are, on this origin.
 *
 * Not a Ledger path: `useLedger` returns JSON and a file is not JSON, so this
 * one address goes to a route handler of ours that resolves the key and streams
 * it back (`app/api/ledger/file/…`). It is here beside the others because it is
 * still an address, and the only thing allowed to know its shape.
 *
 * `download` asks for it as a file rather than as something to look at. The
 * difference is one header; the same URL without it is what an `<img>` or an
 * `<iframe>` is given.
 */
export function fileUrl(scope: Scope, documentId: string, options?: { download?: boolean }): string {
  const search = new URLSearchParams({ organizationId: scope.organizationId });
  if (options?.download) search.set("download", "1");
  return `/api/ledger/file/${encodeURIComponent(scope.entityId)}/${encodeURIComponent(documentId)}?${search}`;
}

/**
 * The resource itself, which is where a session is OPENED.
 *
 * Separate from the read path below because the `limit` belongs to the read and
 * Ledger checks query parameters against the route they were sent to — posting
 * a question to `?limit=100` is a 400 that names the parameter, not a session.
 */
export const SESSIONS_RESOURCE = "/sessions";

/**
 * The session list, and there is only one place it is shown: the sidebar.
 *
 * The page that used to hold a second, longer copy of it is gone — a list on
 * screen at all times does not need a page-shaped version of itself — so this
 * one path is the whole record, one cache entry, and one `invalidate` when a
 * session is started. `NEW_SESSION` below is a screen for STARTING one, which
 * is a different thing and shows no list at all.
 */
export const SESSIONS = `${SESSIONS_RESOURCE}?limit=100`;

/**
 * The screen you start one on.
 *
 * It sits under `/sessions/` beside the sessions themselves because that is
 * what it is about, and `new` can never collide with a session's id — Ledger's
 * are `ses_…` — so Next's static segment winning over the dynamic one is the
 * right answer here rather than a coincidence to be nervous about.
 */
export const NEW_SESSION = `${SESSIONS_RESOURCE}/new`;

/**
 * The session being READ, if that is what is on screen.
 *
 * The composer asks this before it decides what a message means: on a session's
 * own page the next thing you type is the next thing you are saying to it, and
 * anywhere else it is a new question. Derived from the address rather than
 * passed down, because the composer is docked in the shell and has no page
 * above it to be told by.
 *
 * `new` is excluded, and that exclusion is load-bearing: the screen that STARTS
 * a session lives at `…/sessions/new`, and a composer that read it as a session
 * id would post the first question to `/sessions/new/messages` — a follow-up to
 * a conversation that does not exist.
 */
export function sessionOnScreen(pathname: string): string | null {
  const found = /^\/l\/[^/]+\/[^/]+\/sessions\/([^/]+)\/?$/.exec(pathname);
  return found && found[1] !== "new" ? found[1] : null;
}

/** Whether the screen on the address is the one that starts a session. */
export function startingSession(pathname: string): boolean {
  return /^\/l\/[^/]+\/[^/]+\/sessions\/new\/?$/.test(pathname);
}

export const SIGN_IN = "/signin";
/** Opening a set of books — the screen after signing up, and the one that adds
 *  a second company later. The same address in both modes. */
export const NEW = "/new";
export const CHOOSE = "/choose";
export const joinHref = (code: string) => `/join/${code}`;
