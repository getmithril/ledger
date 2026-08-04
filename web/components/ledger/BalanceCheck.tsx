"use client";

// "This ties out", stated plainly.
//
// The balance sheet and the trial balance both come back with a `balanced`
// flag, and it is worth surfacing rather than assuming — not because it is
// expected to fail, but because it CANNOT fail in a correct ledger. Every
// report in Ledger is computed from journal lines only, never from the
// documents that produced them, so an unbalanced result means the ledger is
// broken and not the report. Showing the check is how a reader knows the
// difference between "this number is surprising" and "this system is wrong".
//
// Deliberately quiet when it passes. A green banner on every report every day
// is chrome; the sentence is there for the reader who wants to confirm it, and
// the alarm is there for the day it matters.

import { CheckCircle, WarningCircle } from "@phosphor-icons/react";

export function BalanceCheck({ balanced, detail }: { balanced: boolean; detail: string }) {
  return (
    <div
      className="surface px-4 py-3 flex items-start gap-2.5"
      style={
        balanced
          ? undefined
          : { borderColor: "color-mix(in oklab, var(--red) 45%, var(--rule))" }
      }
      role={balanced ? undefined : "alert"}
    >
      {balanced ? (
        <CheckCircle
          weight="duotone"
          className="w-4 h-4 shrink-0 mt-0.5 text-[var(--cyan-text)]"
          aria-hidden
        />
      ) : (
        <WarningCircle weight="duotone" className="w-4 h-4 shrink-0 mt-0.5 text-[var(--red)]" aria-hidden />
      )}
      <p className="m-0 text-[13px]">
        <strong className="font-medium">{balanced ? "Balanced." : "Does not balance."}</strong>{" "}
        <span className="text-[var(--steel)]">{detail}</span>
        {!balanced && (
          <span className="block mt-1">
            Every figure here is computed from journal lines, so this points at the ledger rather
            than at the report.
          </span>
        )}
      </p>
    </div>
  );
}
