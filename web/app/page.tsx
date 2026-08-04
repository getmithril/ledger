"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { CHOOSE, CONNECT } from "@/lib/ledger/paths";
import { SOLO } from "@/lib/ledger/mode";
import { LedgerMark } from "@/components/LedgerMark";

/**
 * The front door, which is only ever a decision about where to send somebody.
 *
 * Nothing is rendered here beyond a held frame, because every answer is a
 * different screen. A CLIENT redirect rather than a server one, deliberately:
 * the decision needs this person's membership rows, and reaching those from a
 * server component means a second auth path to keep correct for one navigation.
 *
 * Two components again, picked by the module constant, so neither calls a hook
 * the other's backend cannot serve (see `lib/ledger/client.tsx`).
 */
export default function Home() {
  return SOLO ? <SoloHome /> : <AccountsHome />;
}

function SoloHome() {
  const router = useRouter();
  // There is one ledger and no choice to make about which, so this goes
  // straight to the chooser, which itself skips through when there is a single
  // entity. No connect screen exists in this mode.
  useEffect(() => {
    router.replace(CHOOSE);
  }, [router]);
  return <Held />;
}

function AccountsHome() {
  const router = useRouter();
  const connections = useQuery(api.connections.mine, {});

  useEffect(() => {
    if (connections === undefined) return;
    // `replace`, not `push`: this page is a junction and must not sit in the
    // history, or Back from the app lands here and bounces forward again.
    router.replace(connections.length === 0 ? CONNECT : CHOOSE);
  }, [connections, router]);

  return <Held />;
}

function Held() {
  return (
    <main className="ledger-ground min-h-screen grid place-items-center">
      {/* The mark alone, at rest. A spinner here would promise a wait; this
          decision resolves in one round trip and usually before first paint. */}
      <LedgerMark size={40} />
    </main>
  );
}
