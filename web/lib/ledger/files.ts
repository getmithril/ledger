// Which files this app is willing to show, and how.
//
// One list, read from both sides of the wire on purpose. The route handler uses
// it to decide whether a file is served `inline` or as a download, and the
// viewer uses it to decide whether to draw an `<img>`, an `<iframe>` or nothing
// at all. Two lists would drift, and the direction they drift in is a viewer
// that renders an empty box for a file the server has already refused to hand
// over inline — or worse, the reverse.
//
// The refusals are the interesting part. `text/html`, `image/svg+xml` and
// `application/xml` are absent because they are SCRIPT: they arrive from
// whoever can write to these books, they would be served from this app's own
// origin, and a receipt that can read the page it is displayed in is a receipt
// that can read the session displaying it. Those files are still stored, still
// listed and still downloadable — they are just never rendered here.

/** How a file can be shown. `null` is "download it and open it yourself". */
export type PreviewKind = "image" | "pdf" | "text" | null;

const IMAGES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);

/** What to do with a MIME type, which may arrive with a charset on it. */
export function previewKind(mimeType: string | undefined): PreviewKind {
  const type = (mimeType ?? "").split(";")[0].trim().toLowerCase();
  if (type === "application/pdf") return "pdf";
  if (IMAGES.has(type)) return "image";
  // A bank export or an EDI file. Rendered as itself rather than parsed —
  // `nosniff` on the response is what keeps markup inside it from becoming a
  // page.
  if (type === "text/plain" || type === "text/csv") return "text";
  return null;
}
