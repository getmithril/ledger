"use client";

// The Allow screen.
//
// The one place a person decides that an agent may act as them. Ledger's
// `/oauth/authorize` sends the browser here rather than rendering something
// itself, because this is where the session cookie is and because a consent
// screen is a page — the thing being decided deserves more than HTML assembled
// in a string inside an HTTP handler.
//
// IT NAMES WHAT IT GRANTS. "Allow access to your account" is the sentence that
// makes consent screens meaningless; this one says which organization, at which
// role, and lists the capabilities in the same words the settings screen uses.
// If somebody belongs to more than one organization they pick, because "my
// books" is ambiguous for exactly the people who have most to lose by it.

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import { api } from "@ledger/_generated/api";
import { CAPABILITY_META, type Capability } from "@ledger/lib/permissions";
import { LedgerMark } from "@/components/LedgerMark";
import { SIGN_IN } from "@/lib/ledger/paths";
import { errorMessage } from "@/lib/ledger/errors";

export default function ConsentPage() {
  return (
    <Suspense fallback={<Frame>{null}</Frame>}>
      <Consent />
    </Suspense>
  );
}

function Consent() {
  const params = useSearchParams();
  const clientId = params.get("client_id") ?? "";
  const redirectUri = params.get("redirect_uri") ?? "";
  const codeChallenge = params.get("code_challenge") ?? "";
  const state = params.get("state") ?? "";
  const scope = params.get("scope") ?? undefined;

  const me = useQuery(api.users.me, {});
  const request = useQuery(
    api.oauth.consentRequest,
    clientId && redirectUri ? { clientId, redirectUri } : "skip",
  );
  const approve = useMutation(api.oauth.approve);

  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (me === undefined) return <Frame>{null}</Frame>;

  if (me === null) {
    // Carry the whole request through sign-in, so somebody who was signed out
    // lands back on this decision rather than on the front door.
    const next = `/oauth/consent?${params.toString()}`;
    return (
      <Frame title="Sign in first" blurb="You need to be signed in to connect an application.">
        <a
          href={`${SIGN_IN}?next=${encodeURIComponent(next)}`}
          className="btn-primary w-full h-9 rounded-lg text-[13.5px] font-medium no-underline inline-flex items-center justify-center"
        >
          Sign in
        </a>
      </Frame>
    );
  }

  if (request === undefined) return <Frame>{null}</Frame>;

  // Null covers an unknown client and a redirect_uri it never registered, and
  // deliberately does not say which. Telling an attacker which half of their
  // guess was right is the whole value of the check.
  if (request === null) {
    return (
      <Frame title="Can't connect that" blurb="This request isn't valid.">
        <p className="subtle text-center m-0">
          The application asking for access isn&rsquo;t registered, or is asking to be sent
          somewhere it didn&rsquo;t register. Nothing has been granted.
        </p>
      </Frame>
    );
  }

  if (request.organizations.length === 0) {
    // A dead end otherwise: opening books from here would lose the request, and
    // the person would have to start the connection again from whatever sent
    // them. `next` brings them back to this decision with it intact.
    const openBooks = `/new?first=1&next=${encodeURIComponent(`/oauth/consent?${params.toString()}`)}`;
    return (
      <Frame
        title="Open your books first"
        blurb={`${request.client.name} needs a set of books to work on.`}
      >
        <a
          href={openBooks}
          className="btn-primary w-full h-9 rounded-lg text-[13.5px] font-medium no-underline inline-flex items-center justify-center"
        >
          Open your books
        </a>
        <p className="subtle text-center m-0 mt-3">
          You&rsquo;ll come straight back here to finish connecting.
        </p>
      </Frame>
    );
  }

  const organizationId = chosen ?? request.organizations[0].id;
  const organization = request.organizations.find((o) => o.id === organizationId)!;

  async function allow() {
    setError(null);
    setBusy(true);
    try {
      const { code } = await approve({
        clientId,
        redirectUri,
        organizationId,
        codeChallenge,
        scope,
      });
      const target = new URL(redirectUri);
      target.searchParams.set("code", code);
      if (state) target.searchParams.set("state", state);
      window.location.href = target.toString();
    } catch (thrown) {
      setError(errorMessage(thrown, "Couldn't authorize that."));
      setBusy(false);
    }
  }

  function deny() {
    const target = new URL(redirectUri);
    target.searchParams.set("error", "access_denied");
    if (state) target.searchParams.set("state", state);
    window.location.href = target.toString();
  }

  return (
    <Frame
      title={`Connect ${request.client.name}?`}
      blurb={`It will act as you — ${me.email ?? "your account"} — in the books you choose.`}
    >
      <div className="card p-5 flex flex-col gap-4">
        {request.organizations.length > 1 && (
          <label className="block">
            <span className="eyebrow">Which organization</span>
            <select
              className="mt-1.5 w-full"
              value={organizationId}
              onChange={(e) => setChosen(e.target.value)}
            >
              {request.organizations.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
        )}

        <div>
          <span className="eyebrow">It will be able to</span>
          <ul className="mt-1.5 mb-0 pl-4 flex flex-col gap-1">
            {organization.capabilities.map((c) => (
              <li key={c} className="text-[13px]">
                {CAPABILITY_META[c as Capability]?.label ?? c}
              </li>
            ))}
          </ul>
          <p className="subtle m-0 mt-2">
            {organization.entityCount === null
              ? "Across every set of books in this organization."
              : `Across ${organization.entityCount} of this organization's sets of books.`}{" "}
            It can never do more than you can, and it stops the moment your access does.
          </p>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={allow}
            disabled={busy}
            className="btn-primary flex-1 h-9 rounded-lg text-[13.5px] font-medium border-none cursor-pointer disabled:opacity-50"
          >
            {busy ? "Connecting…" : "Allow"}
          </button>
          <button
            type="button"
            onClick={deny}
            disabled={busy}
            className="flex-1 h-9 rounded-lg text-[13.5px] font-medium cursor-pointer surface disabled:opacity-50"
          >
            Deny
          </button>
        </div>

        {error && (
          <p role="alert" className="m-0 text-[13px] text-[var(--red)]">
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
    <main className="min-h-dvh flex items-center justify-center p-6">
      <div className="w-full max-w-[420px] flex flex-col gap-5">
        <div className="flex flex-col items-center gap-3 text-center">
          <LedgerMark size={28} />
          {title && <h1 className="m-0 text-[19px] font-semibold tracking-[-0.01em]">{title}</h1>}
          {blurb && <p className="subtle m-0">{blurb}</p>}
        </div>
        {children}
      </div>
    </main>
  );
}
