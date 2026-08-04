"use client";

import { ReactNode } from "react";
import { ConvexReactClient } from "convex/react";
import { ConvexAuthNextjsProvider } from "@convex-dev/auth/nextjs";
import { SOLO } from "@/lib/ledger/mode";

// In SOLO mode there is no Convex deployment at all — the books are reached
// through `app/api/ledger/route.ts` and there are no accounts to hold. So the
// client is never constructed, which is what lets a self-hoster run this with
// two environment variables and no Convex project.
//
// The constant is checked before the client is built rather than inside the
// component, so `new ConvexReactClient(undefined!)` never happens.
const client = SOLO ? null : buildClient();

function buildClient(): ConvexReactClient {
  const url = process.env.NEXT_PUBLIC_CONVEX_URL;
  // Caught HERE rather than by a `!` and a null-pointer three screens later. It
  // is the single most likely thing to be wrong on a first run: `npx convex
  // dev` writes it, and skipping that step leaves an app that builds, serves,
  // and then fails at the websocket with nothing on screen.
  if (!url) {
    throw new Error(
      "NEXT_PUBLIC_CONVEX_URL is not set, and LEDGER_URL is not set either, so this app has no " +
        "backend to talk to. Either run `npx convex dev` in web/ (accounts mode), or set " +
        "LEDGER_URL and LEDGER_API_KEY (solo mode). See web/README.md.",
    );
  }
  return new ConvexReactClient(url);
}

export function ConvexClientProvider({ children }: { children: ReactNode }) {
  if (!client) return <>{children}</>;
  return <ConvexAuthNextjsProvider client={client}>{children}</ConvexAuthNextjsProvider>;
}
