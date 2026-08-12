"use client";

// The payslip, and everything else the engine printed.
//
// Ason returns its documents as JSON with the bytes base64 in a `content`
// field, which is why this is a small component and not a streaming route: the
// existing proxy already carries it, and the browser can turn it back into a
// file without anything on the server touching the payload.
//
// FETCHED ON THE CLICK, never with the page. A period's documents are the
// payroll journal, the accounting report and the ELM declaration; an employee's
// is their payslip. Loading all of them into a table nobody scrolled to would
// be a megabyte of base64 per month, held so that a button could be enabled.
//
// It downloads rather than previews. A payslip is somebody's pay, and this app
// has no business rendering one in a panel where the next person to walk past a
// screen can read it — the browser's own download is the boundary that already
// exists for that.

import { useState } from "react";
import { DownloadSimple } from "@phosphor-icons/react";
import { LedgerError } from "@/lib/ledger/client";
import { Button } from "@/components/shell/Page";
import { useAsonFetch } from "@/lib/ason/client";
import { itemsOf } from "@/lib/ason/format";

type AsonDocument = {
  id?: string;
  name?: string;
  content?: string;
  contentType?: string;
};

/** Base64 → a file the browser will save. A Blob rather than a `data:` URL:
 *  a payslip is small, a monthly journal for two hundred people is not, and
 *  browsers cap how long a URL may be. */
function download(document_: AsonDocument) {
  const content = document_.content;
  if (!content) return false;
  try {
    const binary = atob(content);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const blob = new Blob([bytes], { type: document_.contentType || "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = document_.name || "document";
    anchor.click();
    // Revoked on the next tick rather than immediately: Safari has not started
    // reading the blob when `click()` returns.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return true;
  } catch {
    return false;
  }
}

/**
 * A button that fetches whatever documents live at one Ason path and saves
 * them. One document downloads; several download one after another, which is
 * what "the documents for this period" means and is better than a second list
 * to click through.
 */
export function DocumentsButton({
  path,
  label,
  onFailure,
}: {
  path: string;
  label: string;
  onFailure: (message: string) => void;
}) {
  const fetchAson = useAsonFetch();
  const [busy, setBusy] = useState(false);

  return (
    <Button
      disabled={busy}
      onClick={() => {
        void (async () => {
          setBusy(true);
          try {
            const documents = itemsOf<AsonDocument>(await fetchAson(path));
            if (documents.length === 0) {
              onFailure("Ason has generated no documents for this yet.");
            } else if (!documents.map(download).some(Boolean)) {
              onFailure("Ason returned the document without any content in it.");
            }
          } catch (thrown) {
            onFailure(
              thrown instanceof LedgerError ? thrown.body.message : "Couldn't fetch that from Ason.",
            );
          }
          setBusy(false);
        })();
      }}
    >
      <DownloadSimple weight="bold" className="w-3.5 h-3.5" />
      {busy ? "Fetching…" : label}
    </Button>
  );
}
