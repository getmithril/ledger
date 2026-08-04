// Two string problems that are security problems.
//
// Everything here throws `ConvexError` rather than `Error`, because these are
// messages a person is meant to READ — "that is not a URL", naming what they
// typed. Convex redacts a plain `Error` to "Server Error" on its way to the
// browser and keeps the real text in the logs, so a plain throw here would make
// a typo indistinguishable from an outage. See `lib/ledger/errors.ts`.

import { ConvexError } from "convex/values";

/**
 * Normalize what somebody typed into a Ledger base URL.
 *
 * Origin only — scheme, host, port — with everything else discarded. A stored
 * path would be prepended to every request and is the difference between
 * calling `/v1/entities` and calling `/anything/v1/entities`, so it is dropped
 * rather than trusted. `https://` is assumed when no scheme is given, because
 * every real deployment has one and defaulting to `http` would silently send an
 * API key in the clear.
 *
 * Throws on anything that is not a URL, which is what turns a typo on the
 * connect screen into a message rather than a request to a host that isn't
 * there.
 */
/**
 * The scheme to assume when somebody typed a host with none.
 *
 * `https` everywhere, because a Ledger URL carries an API key and defaulting to
 * `http` would send it in the clear — except on loopback, where the request
 * never leaves the machine and there is nothing to intercept. That exception is
 * not a convenience: the documented way to run Ledger is a local deployment on
 * `127.0.0.1`, which is served over plain HTTP and has no certificate to
 * present, so without it the normal setup fails at the connect screen with a
 * message about a URL that was correct.
 *
 * The host is read by parsing rather than by matching the string, so that
 * `127.0.0.1.evil.test` — which starts with a loopback address and is not one —
 * is judged on its hostname like anything else.
 */
function defaultScheme(hostAndPath: string): "http" | "https" {
  let hostname: string;
  try {
    hostname = new URL(`http://${hostAndPath}`).hostname;
  } catch {
    return "https";
  }
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" ? "http" : "https";
}

export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new ConvexError("Enter the Ledger URL.");
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `${defaultScheme(trimmed)}://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new ConvexError(
      `"${raw}" is not a URL. It is the Ledger's CONVEX_SITE_URL — http://127.0.0.1:3211 for one running locally.`,
    );
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ConvexError("The Ledger URL must be http or https.");
  }
  return url.origin;
}

/**
 * Join a normalized origin to an API path.
 *
 * The path is the thing a signed-in person can influence, so it is checked
 * rather than concatenated: it must start with `/v1/`, and it may not contain
 * a `..` segment or a second `//`. Without that, `path = "//evil.test/v1/x"`
 * parses as a protocol-relative URL and this function would hand the
 * organization's API key to another host.
 *
 * Only the PATH is checked, not the query string. Both forbidden sequences are
 * meaningful in a path and unremarkable in a value — a document search for
 * `a//b`, a memo filter containing `..` — and rejecting those would be a
 * confusing failure with no security benefit, since a query string cannot
 * change which host is called.
 */
export function apiUrl(baseUrl: string, path: string): string {
  const [pathname] = path.split("?");
  if (!pathname.startsWith("/v1/") && pathname !== "/v1") {
    throw new ConvexError(`Refusing to call "${path}" — every Ledger endpoint is under /v1.`);
  }
  if (pathname.includes("..") || pathname.includes("//")) {
    throw new ConvexError(`Refusing to call "${path}".`);
  }
  return `${baseUrl}${path}`;
}

/**
 * The entity id a path is about, or null if it is not entity-scoped.
 *
 * Every set of books in Ledger is addressed as `/v1/entities/:entityId/…`, so
 * this one regex is the entire surface over which the entity allowlist has to
 * be enforced — which is exactly why the check lives on the path rather than on
 * a parameter each caller remembers to pass. A path with no entity in it
 * (`/v1/entities`, `/v1/discover`) returns null and is judged on its own terms
 * by the caller.
 */
export function entityIdOf(path: string): string | null {
  const m = /^\/v1\/entities\/([^/?#]+)/.exec(path);
  return m ? decodeURIComponent(m[1]) : null;
}
