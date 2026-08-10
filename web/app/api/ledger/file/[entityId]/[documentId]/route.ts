// The bytes behind a document, at an address the browser can point at.
//
// Everything else in this app reads Ledger through the POST proxy beside this
// file, and gets JSON back. Evidence cannot work that way: an `<img>` and an
// `<iframe>` take a URL, not a fetch, and the URL may not carry a key — which
// is the same invariant the proxy exists for. So this is a GET, on this origin,
// that resolves the session's key server-side and streams the file back.
//
// GET AND NOT THE PROXY, and narrow on purpose. The proxy accepts any `/v1`
// path with any method, which is safe because a JSON POST cannot be made
// cross-site without a preflight; a GET can be, by any page with an `<img>`
// tag. It cannot READ the response — the same-origin policy still holds — but
// the narrower this is the less there is to reason about, so it takes an entity
// and a document and builds the path itself rather than accepting one.
//
// WHAT IT WILL NOT RENDER INLINE is the other half. These files are uploaded by
// whoever can write to the books, they are served from this app's own origin,
// and an HTML or SVG upload rendered inline would run its script against the
// signed-in session. Only the types `lib/ledger/files.ts` names are handed to
// the browser to display; everything else is sent as a download, which executes
// nothing. That list is shared with the viewer so the two cannot disagree.

import { previewKind } from "@/lib/ledger/files";
import { streamLedger, failure, type LedgerResult } from "@/lib/ledger/server";

export const dynamic = "force-dynamic";

/** Public ids are `doc_9f3ak2…` — a prefix, an underscore, and base-36. The
 *  shape is checked here so that nothing a person can type reaches the path
 *  builder, even though `apiUrl` would refuse the dangerous forms anyway. */
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The filename Ledger sent, if it sent one. Quotes and backslashes go, so it
 *  cannot end the header early, and so do control characters. */
function filenameOf(disposition: string | null): string | null {
  const m = disposition ? /filename="([^"]*)"/.exec(disposition) : null;
  // eslint-disable-next-line no-control-regex
  const name = m?.[1]?.replace(/["\\]|[\u0000-\u001f]/g, "").trim();
  return name || null;
}

/**
 * `Content-Disposition`, for a filename that is not necessarily ASCII.
 *
 * A header value may only hold ASCII, and "Rechnung Zürich.pdf" is the ordinary
 * case here rather than the exotic one — this is a ledger for jurisdictions
 * whose alphabets have accents in them. So the name goes out twice, in the form
 * RFC 6266 defines: a plain `filename` with the unrepresentable characters
 * replaced, for anything old, and a `filename*` that every current browser
 * prefers and reads as UTF-8.
 */
function disposition(inline: boolean, name: string | null): string {
  const kind = inline ? "inline" : "attachment";
  if (!name) return kind;
  const ascii = name.replace(/[^\x20-\x7e]/g, "_");
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function json({ status, body }: LedgerResult) {
  return Response.json(body, { status });
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ entityId: string; documentId: string }> },
) {
  const { entityId, documentId } = await params;
  if (!ID.test(entityId) || !ID.test(documentId)) {
    return json(failure("invalid_request", "That is not a document id.", 400));
  }

  const url = new URL(request.url);
  // In SOLO mode there is no organization and `callLedger` ignores this; in
  // ACCOUNTS mode it decides whose key is minted, and Ledger decides from the
  // key whether these books may be read at all.
  const organizationId = url.searchParams.get("organizationId");

  const result = await streamLedger({
    organizationId,
    path: `/v1/entities/${entityId}/documents/${documentId}/content`,
  });
  if (!(result instanceof Response)) return json(result);

  const type = (result.headers.get("Content-Type") ?? "application/octet-stream")
    .split(";")[0]
    .trim()
    .toLowerCase();
  const name = filenameOf(result.headers.get("Content-Disposition"));
  // `?download` is the Download button. The viewer omits it and gets whatever
  // the type allows, which for an unrenderable file is a download either way.
  const inline = previewKind(type) !== null && !url.searchParams.has("download");

  const headers = new Headers({
    "Content-Type": type,
    "Content-Disposition": disposition(inline, name),
    // Without this a browser may sniff `application/octet-stream` into HTML and
    // render the thing `previewKind` just refused to render.
    "X-Content-Type-Options": "nosniff",
    // A receipt is somebody's accounting evidence behind a session-scoped key.
    // It does not belong in a shared cache, and it does not belong on the disk
    // of a machine after they sign out.
    "Cache-Control": "private, no-store",
  });
  // Forwarded only when nothing decompressed the body on the way here, since
  // the length upstream declared is then the length of what we are passing on.
  // Wrong here is worse than absent: a browser holds a truncated download open
  // waiting for bytes that already arrived.
  const length = result.headers.get("Content-Length");
  if (length && !result.headers.get("Content-Encoding")) headers.set("Content-Length", length);

  return new Response(result.body, { headers });
}
