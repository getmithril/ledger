"use client";

// A Ledger failure, shown as Ledger wrote it.
//
// THE ERROR IS THE DOCUMENTATION. Every failure from this API carries a stable
// `code`, a plain-language `message`, a `hint` saying what to do instead, and
// the exact `field` that was wrong — that is a deliberate design decision in the
// API, and the correct thing for a UI to do with it is get out of the way. So
// this component renders all four rather than mapping codes to copy of its own:
// a lookup table here would be a second, worse set of error messages that goes
// stale the first time Ledger improves one.
//
// The one thing it adds is a retry, because roughly half of what lands here is
// a deployment that was asleep.

import { Warning } from "@phosphor-icons/react";
import type { ApiErrorBody } from "@/lib/ledger/types";
import { Button } from "@/components/shell/Page";

export function ApiError({
  error,
  onRetry,
  /** Set when there are stale rows still on screen underneath. The wording
   *  changes from "this failed" to "this may be behind", because the reader can
   *  see figures and telling them the screen is empty would be false. */
  stale,
}: {
  error: ApiErrorBody;
  onRetry?: () => void;
  stale?: boolean;
}) {
  return (
    <div
      role="alert"
      className="surface px-4 py-3.5 flex items-start gap-3"
      style={{ borderColor: "color-mix(in oklab, var(--red) 35%, var(--rule))" }}
    >
      <Warning weight="duotone" className="w-[18px] h-[18px] shrink-0 mt-0.5 text-[var(--red)]" />
      <div className="min-w-0 flex-1">
        <p className="m-0 text-[14px] font-medium">
          {stale ? "Couldn't refresh — showing the last figures we had." : error.message}
        </p>
        {stale && <p className="subtle m-0 mt-1">{error.message}</p>}
        {error.hint && <p className="subtle m-0 mt-1">{error.hint}</p>}
        {error.field && (
          <p className="subtle m-0 mt-1">
            Field: <code className="text-[12px]">{error.field}</code>
          </p>
        )}
        <p className="mono m-0 mt-2 text-[10px]">{error.code}</p>
      </div>
      {onRetry && (
        <Button onClick={onRetry} label="Try again">
          Try again
        </Button>
      )}
    </div>
  );
}
