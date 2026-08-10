"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "convex/react";
import { api } from "@ledger/_generated/api";
import { CHOOSE, NEW } from "@/lib/ledger/paths";
import { SOLO } from "@/lib/ledger/mode";
import { LedgerMark } from "@/components/LedgerMark";
import { Landing } from "@/components/Landing";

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
  // Signed out, this address is the front page rather than a junction — which
  // is why `/` is public in `middleware.ts`. Signed in it goes back to being a
  // decision about where to send somebody, and nothing marketing-shaped is
  // rendered.
  const me = useQuery(api.users.me, {});
  const organizations = useQuery(api.organizations.mine, me ? {} : "skip");

  useEffect(() => {
    if (!me || organizations === undefined) return;
    // `replace`, not `push`: this page is a junction and must not sit in the
    // history, or Back from the app lands here and bounces forward again.
    //
    // Nobody to connect to and nothing to choose from ⇒ the first thing a new
    // account sees is the form that opens its books. The organization behind
    // them is opened by that form's submit and is never mentioned.
    router.replace(organizations.length === 0 ? `${NEW}?first=1` : CHOOSE);
  }, [me, organizations, router]);

  if (me === undefined) return <Held />;
  if (me === null) return <Landing />;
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
