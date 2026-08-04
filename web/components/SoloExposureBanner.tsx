"use client";

// "Anyone who can open this page can read your books."
//
// Solo mode has no authentication and cannot have any — its premise is that
// there are no accounts, so `app/api/ledger/route.ts` answers anybody who can
// reach it. That is exactly right on localhost or behind a private network, and
// it is a data breach on a public hostname.
//
// A warning in the server log would not do: nobody reads those, and the person
// who deployed it is the person who needs to know. So it is on screen, once,
// where they cannot miss it — and only when the host is something other than
// localhost, because a permanent banner in development is a banner people learn
// to look past.
//
// NOT A BLOCK. Refusing to serve would break the legitimate case — solo mode
// behind Tailscale, a reverse proxy with its own auth, a VPN — and this app is
// not in a position to detect any of those. It states the situation and leaves
// the decision where it belongs.

import { useEffect, useState } from "react";
import { Warning } from "@phosphor-icons/react";
import { SOLO } from "@/lib/ledger/mode";

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\]|.*\.local)$/i;

export function SoloExposureBanner() {
  // Rendered from an effect rather than at first paint: the hostname is a
  // browser fact, and reading it during render would differ between the server
  // and the client and trip hydration.
  const [exposed, setExposed] = useState(false);

  useEffect(() => {
    if (!SOLO) return;
    setExposed(!LOCAL.test(window.location.hostname));
  }, []);

  if (!exposed) return null;

  return (
    <div
      role="alert"
      className="surface px-4 py-3 mb-4 flex items-start gap-2.5"
      style={{ borderColor: "color-mix(in oklab, var(--amber) 55%, var(--rule))" }}
    >
      <Warning weight="duotone" className="w-4 h-4 shrink-0 mt-0.5 text-[var(--amber)]" aria-hidden />
      <p className="m-0 text-[13px]">
        <strong className="font-medium">This deployment has no sign-in.</strong>{" "}
        <span className="text-[var(--steel)]">
          It is running in solo mode on a public hostname, so anyone who can reach this address can
          read and write these books. Put it behind a private network, or run with accounts instead
          — see <code className="text-[11.5px]">web/README.md</code>.
        </span>
      </p>
    </div>
  );
}
