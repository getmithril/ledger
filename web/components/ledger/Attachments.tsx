"use client";

// The evidence, beside the figures it produced.
//
// A bill's attachment is the bill — the thing a bookkeeper is checking the
// figures against. Under the lines it would be under three screens of them:
// scroll to the scan, scroll back to the total, and hold one of the two in your
// head. So it is a PANE ON THE RIGHT that stays where it is while the left
// column scrolls, and checking a line against the paper is a glance sideways.
//
// It sticks rather than following, and its height is capped against the
// VIEWPORT rather than the content: a document viewer that scrolls out of the
// window has given up the one thing it was for.
//
// Narrow windows get the same thing underneath instead. Two 300px columns is a
// worse version of both, so the grid at the call site collapses and this pane
// becomes the last block on the page.
//
// It renders only what `lib/ledger/files.ts` says is safe to render — see that
// file for why an uploaded SVG is a security question and not a formatting one.
// Anything else keeps its place in the switcher and its Download button, because
// a file this app will not draw is still evidence and still has to be reachable.

import { useState, type ReactNode } from "react";
import { Download, ArrowUpRight } from "lucide-react";
import type { LedgerDocument } from "@/lib/ledger/types";
import { fileUrl, type Scope } from "@/lib/ledger/paths";
import { previewKind } from "@/lib/ledger/files";
import { fileSize } from "@/lib/ledger/format";

/** Open and Download. Not `.icon-btn` — that is a 32px control built for a
 *  toolbar, and two of them make the pane's header taller than the section
 *  headings it sits level with. */
const TOOL =
  "inline-flex items-center justify-center shrink-0 h-7 w-7 rounded-lg no-underline " +
  "text-[var(--steel)] transition-colors hover:text-[var(--ink)] hover:bg-[rgba(var(--ink-rgb),0.06)]";

export function Attachments({ files, scope }: { files: LedgerDocument[]; scope: Scope | null }) {
  // Which one is on screen. `null` is nobody having chosen, which is the common
  // case — one attachment, and it is the document itself.
  const [chosen, setChosen] = useState<string | null>(null);
  const shown =
    // Not `chosen` directly: this component survives navigation from one bill to
    // the next, and an id from the previous one would leave the pane empty with
    // nothing on screen to say why.
    files.find((f) => f.id === chosen) ??
    // The first one this app can actually draw, so a receipt does not lose its
    // place to a CSV that was uploaded beside it.
    files.find((f) => f.has_content && previewKind(f.mime_type) !== null) ??
    files[0];

  if (!shown) return null;

  return (
    // Two boxes on purpose: the outer one is the grid cell and stretches to the
    // height of the column beside it, which is the distance the inner one has to
    // travel. A `sticky` element that is itself the full-height cell has nowhere
    // to move and silently does nothing.
    <div className="min-w-0">
      <div className="xl:sticky xl:top-0">
        <h2 className="eyebrow mb-2">Attached</h2>
        <section className="surface flex flex-col overflow-hidden h-[70vh] xl:h-[min(74vh,880px)]">
          <header className="flex items-center gap-2 shrink-0 px-3 py-2 border-b border-[var(--rule)]">
            <span className="min-w-0 flex-1 truncate text-[13px] font-medium" title={shown.name}>
              {shown.name}
            </span>
            <span className="shrink-0 text-[11px] text-[var(--steel)] tnum">
              {fileSize(shown.size)}
            </span>
            {shown.has_content && scope && (
              <>
                <a
                  href={fileUrl(scope, shown.id)}
                  target="_blank"
                  rel="noreferrer"
                  className={TOOL}
                  title="Open at full size in a new tab"
                  aria-label={`Open ${shown.name} in a new tab`}
                >
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </a>
                <a
                  href={fileUrl(scope, shown.id, { download: true })}
                  download={shown.name}
                  className={TOOL}
                  title="Download"
                  aria-label={`Download ${shown.name}`}
                >
                  <Download className="w-3.5 h-3.5" />
                </a>
              </>
            )}
          </header>

          {/* One attachment needs no switcher, and most documents have one. */}
          {files.length > 1 && (
            <nav className="flex gap-1 shrink-0 overflow-x-auto px-2 py-1.5 border-b border-[var(--rule)]">
              {files.map((file) => {
                const current = file.id === shown.id;
                return (
                  <button
                    key={file.id}
                    type="button"
                    onClick={() => setChosen(file.id)}
                    aria-current={current}
                    title={file.name}
                    className={`shrink-0 max-w-[170px] truncate rounded-md border-none px-2 py-1 text-[11.5px] cursor-pointer transition-colors ${
                      current
                        ? "bg-[rgba(var(--ink-rgb),0.08)] text-[var(--ink)] font-medium"
                        : "bg-transparent text-[var(--steel)] hover:bg-[rgba(var(--ink-rgb),0.04)]"
                    }`}
                  >
                    {file.name}
                  </button>
                );
              })}
            </nav>
          )}

          <Preview file={shown} scope={scope} />
        </section>
      </div>
    </div>
  );
}

/**
 * The file itself, or the reason there is nothing to look at.
 *
 * PDFs and text go in an `<iframe>` and images in an `<img>`, which is the whole
 * of the difference — the bytes come from this origin either way, from a route
 * handler that has already refused every type that could do anything other than
 * sit there.
 *
 * Mobile Safari renders only the first page of a framed PDF and there is no
 * fixing that from here, which is the other reason the header keeps an Open
 * button.
 */
function Preview({ file, scope }: { file: LedgerDocument; scope: Scope | null }) {
  const [failed, setFailed] = useState(false);
  const kind = previewKind(file.mime_type);
  const src = scope ? fileUrl(scope, file.id) : null;

  const body = () => {
    if (!file.has_content) {
      return (
        <Note>
          This record points at a file kept outside Ledger, so there is nothing
          stored here to show.
        </Note>
      );
    }
    if (!src || kind === null) {
      return (
        <Note>
          {file.mime_type} isn&apos;t shown here. Download it and open it in
          whatever reads it.
        </Note>
      );
    }
    if (failed) {
      return (
        <Note>
          Couldn&apos;t load this file. It may have been purged from storage — the record and the
          audit trail remain.
        </Note>
      );
    }
    if (kind === "image") {
      return (
        <img
          src={src}
          alt={file.name}
          onError={() => setFailed(true)}
          // Padded, unlike the frame below it: a photographed receipt has no
          // page edge of its own and sits on the panel looking like a mistake.
          className="max-h-full max-w-full object-contain p-3"
        />
      );
    }
    return (
      <iframe
        // `FitH` opens a scan at the width of the pane rather than at whatever
        // zoom the last PDF was left on. Ignored by viewers that don't know it.
        src={kind === "pdf" ? `${src}#view=FitH` : src}
        title={file.name}
        className="w-full h-full border-0 bg-[var(--paper)]"
      />
    );
  };

  return (
    <div className="flex-1 min-h-0 grid place-items-center bg-[rgba(var(--ink-rgb),0.03)]">
      {body()}
    </div>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="subtle m-0 max-w-[280px] px-4 text-center">{children}</p>;
}
