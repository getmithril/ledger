"use client";

import { use, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import { api } from "@ledger/_generated/api";
import { LedgerMark } from "@/components/LedgerMark";
import { CHOOSE, SIGN_IN, joinHref } from "@/lib/ledger/paths";
import { ROLE_META } from "@ledger/lib/permissions";
import { errorMessage } from "@/lib/ledger/errors";
import { SOLO } from "@/lib/ledger/mode";
import { AccountsOnly } from "@/components/AccountsOnly";

/**
 * Accepting an invitation.
 *
 * Renders SIGNED OUT, which is the whole reason `/join` is public in
 * `middleware.ts`: an invitation is by definition sent to somebody who may not
 * have an account, and bouncing them to a sign-in page that says nothing about
 * where they were going is how invitations go unaccepted. So the ledger's name
 * and the role on offer are shown first, and the sign-in link carries `next`
 * back to this page.
 *
 * `preview` deliberately reveals only those two things — no entity list, no
 * member list, no base URL — because anyone with the link can read it.
 */
export default function JoinPage({ params }: { params: Promise<{ code: string }> }) {
  // Before any hook — see `components/AccountsOnly.tsx`.
  if (SOLO) return <AccountsOnly />;
  return <Join params={params} />;
}

function Join({ params }: { params: Promise<{ code: string }> }) {
  const { code } = use(params);
  const router = useRouter();
  const me = useQuery(api.users.me, {});
  const invite = useQuery(api.invitations.preview, { code });
  const redeem = useMutation(api.invitations.accept);

  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function accept() {
    setError(null);
    setBusy(true);
    try {
      await redeem({ code });
      router.replace(CHOOSE);
    } catch (thrown) {
      setError(errorMessage(thrown, "Couldn't accept that invitation."));
    } finally {
      setBusy(false);
    }
  }

  if (invite === undefined) return <Frame>{null}</Frame>;

  // One null for every reason a code is worth nothing — unknown, withdrawn,
  // already used, expired. Told apart on the server and deliberately not out
  // here: an unredeemable code that says WHY is a code that answers questions
  // for whoever found it.
  if (invite === null) {
    return (
      <Frame title="Nothing to accept" blurb="That invitation link isn't valid any more.">
        <p className="subtle text-center m-0">Ask whoever sent it for a new one.</p>
      </Frame>
    );
  }

  return (
    <Frame
      title={`Join ${invite.organization ?? "these books"}`}
      blurb={`You've been invited as a ${ROLE_META[invite.role].label.toLowerCase()}.`}
    >
      <div className="card p-5">
        <p className="subtle m-0 mb-4">{ROLE_META[invite.role].blurb}</p>

        {me ? (
          <>
            <button
              type="button"
              onClick={accept}
              disabled={busy}
              className="btn-primary w-full h-9 rounded-lg text-[13.5px] font-medium border-none cursor-pointer disabled:opacity-50"
            >
              {busy ? "Joining…" : "Accept invitation"}
            </button>
            <p className="subtle text-center m-0 mt-3">
              Joining as {me.email ?? "your account"}.
            </p>
          </>
        ) : (
          <Link
            // `next` brings them straight back here once they're in, so the
            // code is accepted by the account they just made rather than
            // forgotten on a redirect to the front door.
            href={`${SIGN_IN}?next=${encodeURIComponent(joinHref(code))}`}
            className="btn-primary w-full h-9 rounded-lg text-[13.5px] font-medium no-underline inline-flex items-center justify-center"
          >
            Sign in to accept
          </Link>
        )}

        {error && (
          <p role="alert" className="m-0 mt-3 text-[13px] text-[var(--red)]">
            {error}
          </p>
        )}
      </div>
    </Frame>
  );
}

function Frame({
  title,
  blurb,
  children,
}: {
  title?: string;
  blurb?: string;
  children: React.ReactNode;
}) {
  return (
    <main className="ledger-ground min-h-screen px-6 py-14">
      <div className="mx-auto w-full max-w-[420px]">
        <div className="flex flex-col items-center text-center mb-7">
          <LedgerMark size={40} />
          {title && (
            <h1 className="text-[22px] font-semibold tracking-[-0.02em] mt-3 mb-1">{title}</h1>
          )}
          {blurb && <p className="subtle m-0">{blurb}</p>}
        </div>
        {children}
      </div>
    </main>
  );
}
