"use client";

// A screen that only exists when this deployment has accounts.
//
// `/signin`, `/connect` and `/join` all talk to a Convex deployment that solo
// mode does not have. `middleware.ts` redirects them at run time, but that is
// not enough on its own: `next build` PRERENDERS every route, and a page whose
// body calls `useQuery` throws "Could not find Convex client" during the export
// — the build fails on a page nobody can reach.
//
// So each of those pages branches on the module constant BEFORE its first hook
// and renders this instead. Belt (build) and braces (runtime), and the two
// mechanisms fail in opposite directions, which is why both are here.

import Link from "next/link";
import { LedgerMark } from "./LedgerMark";

export function AccountsOnly() {
  return (
    <main className="ledger-ground min-h-screen px-6 py-14">
      <div className="mx-auto w-full max-w-[420px] text-center">
        <LedgerMark size={40} />
        <h1 className="text-[22px] font-semibold tracking-[-0.02em] mt-3 mb-1">
          Nothing to sign in to
        </h1>
        <p className="subtle m-0">
          This deployment runs in solo mode: one ledger, no accounts, configured on the server.
        </p>
        <p className="mt-4 m-0">
          <Link href="/" className="link text-[13px] font-medium underline underline-offset-2">
            Go to the books
          </Link>
        </p>
      </div>
    </main>
  );
}
