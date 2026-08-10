"use client";

import { ReactNode } from "react";
import { ConvexReactClient } from "convex/react";
import { ConvexAuthNextjsProvider } from "@convex-dev/auth/nextjs";
import { SOLO } from "@/lib/ledger/mode";

// The client points at the LEDGER deployment. This app has no Convex project
// of its own any more: sign-in, organizations and invitations all live where
// the books do, which is what removed the second identity store and the API
// keys this app used to hold on its behalf.
//
// In SOLO mode there is no deployment to reach and no accounts to hold — the
// books come through `app/api/ledger/route.ts` with a configured key — so the
// client is never constructed, which is what lets a self-hoster run this with
// two environment variables and no Convex project at all.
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
      "NEXT_PUBLIC_CONVEX_URL is not set, and LEDGER_API_KEY is not set either, so this app has no " +
        "backend to talk to. Point NEXT_PUBLIC_CONVEX_URL at your Ledger deployment (accounts mode), " +
        "or set LEDGER_URL and LEDGER_API_KEY (solo mode). See web/README.md.",
    );
  }
  return new ConvexReactClient(url);
}

export function ConvexClientProvider({ children }: { children: ReactNode }) {
  if (!client) return <>{children}</>;
  return <ConvexAuthNextjsProvider client={client}>{children}</ConvexAuthNextjsProvider>;
}
