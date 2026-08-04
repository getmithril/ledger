"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAction, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { LedgerMark } from "@/components/LedgerMark";
import { CHOOSE } from "@/lib/ledger/paths";
import { errorMessage } from "@/lib/ledger/errors";
import { SOLO } from "@/lib/ledger/mode";
import { AccountsOnly } from "@/components/AccountsOnly";

/**
 * Point this app at a Ledger deployment.
 *
 * TWO DOORS, and which one is on top matters. "Start a new organization" is
 * first because it is the whole of signing up — `POST /v1/bootstrap` is
 * unauthenticated by design, so somebody who has never seen Ledger can name
 * their firm and be in the product without finding a key, a console, or a
 * terminal. "I already have a key" is second, for the people who ran the API
 * first and the agent second, which is most of the existing audience.
 *
 * The API key is typed into a password field and is never read back. It goes
 * straight to this app's Convex deployment, which verifies it against the
 * Ledger URL before storing it (`convex/ledger.ts`) — a key that turns out to
 * be wrong is an error on this screen rather than a connection that exists and
 * fails on every page afterwards.
 */
export default function ConnectPage() {
  // Before any hook: this page calls Convex, which solo mode has none of,
  // and `next build` prerenders it regardless of the middleware redirect.
  if (SOLO) return <AccountsOnly />;
  return <Connect />;
}

function Connect() {
  const router = useRouter();
  const connections = useQuery(api.connections.mine, {});
  const bootstrap = useAction(api.ledger.bootstrap);
  const connect = useAction(api.ledger.connect);

  const [mode, setMode] = useState<"new" | "existing">("new");
  const [baseUrl, setBaseUrl] = useState("");
  const [orgName, setOrgName] = useState("");
  const [signupToken, setSignupToken] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [label, setLabel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === "new") {
        await bootstrap({
          baseUrl,
          name: orgName,
          ...(signupToken.trim() ? { signupToken } : {}),
        });
      } else {
        await connect({ baseUrl, apiKey, ...(label.trim() ? { name: label } : {}) });
      }
      router.replace(CHOOSE);
    } catch (thrown) {
      // `convex/ledger.ts` throws `ConvexError`, whose payload reaches the
      // browser intact — those messages name the URL and say what answered, so
      // they are shown as written. The fallback is per-mode: telling somebody
      // to "check the key" on the screen where they never entered one is how a
      // wrong URL looks like a wrong credential.
      setError(
        errorMessage(
          thrown,
          mode === "new"
            ? "Couldn't reach that ledger. Check the URL."
            : "Couldn't connect. Check the URL and the key.",
        ),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="ledger-ground min-h-screen px-6 py-14">
      <div className="mx-auto w-full max-w-[480px]">
        <div className="flex flex-col items-center text-center mb-7">
          <LedgerMark size={40} />
          <h1 className="text-[22px] font-semibold tracking-[-0.02em] mt-3 mb-1">
            Connect a ledger
          </h1>
          <p className="subtle m-0">
            This app keeps no books of its own — it reads a Ledger deployment over its API.
          </p>
        </div>

        <div
          role="radiogroup"
          aria-label="How to connect"
          className="flex gap-2 p-1 rounded-xl mb-4"
          style={{ background: "rgba(var(--ink-rgb),0.05)", boxShadow: "inset 0 0 0 1px var(--line)" }}
        >
          {(
            [
              ["new", "Start a new organization"],
              ["existing", "I have an API key"],
            ] as const
          ).map(([value, text]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={mode === value}
              onClick={() => {
                setMode(value);
                setError(null);
              }}
              className="flex-1 h-8 rounded-lg border-none cursor-pointer text-[13px] font-medium transition-colors"
              style={{
                color: mode === value ? "var(--ink)" : "var(--steel)",
                background: mode === value ? "var(--surface)" : "transparent",
                boxShadow: mode === value ? "var(--glass-edge), var(--sh-sm)" : "none",
              }}
            >
              {text}
            </button>
          ))}
        </div>

        <form onSubmit={submit} className="card p-5 flex flex-col gap-3.5">
          <label className="block">
            <span className="eyebrow">Ledger URL</span>
            <span className="block subtle text-xs mt-0.5 mb-1.5">
              The deployment&rsquo;s HTTP endpoint — <code className="text-[11.5px]">npx convex dev</code>{" "}
              prints it, and writes it to its{" "}
              <code className="text-[11.5px]">.env.local</code> as{" "}
              <code className="text-[11.5px]">CONVEX_SITE_URL</code>. A local one is a{" "}
              <code className="text-[11.5px]">127.0.0.1</code> address.
            </span>
            <div className="field">
              <input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="http://127.0.0.1:3211"
                autoFocus
                required
                spellCheck={false}
                autoCapitalize="off"
              />
            </div>
          </label>

          {mode === "new" ? (
            <>
              {/* The trap this exists to close: an organization is Ledger's
                  tenant boundary, so bootstrapping one on a deployment that is
                  already full of books shows you an empty app and no reason
                  why. */}
              <p className="subtle m-0 -mt-1">
                This opens an <strong>empty</strong> organization. It won&rsquo;t show entities that
                already exist on that deployment under a different one — for those, use{" "}
                <em>I have an API key</em> with that organization&rsquo;s key.
              </p>
              <label className="block">
                <span className="eyebrow">Organization name</span>
                <div className="field mt-1.5">
                  <input
                    value={orgName}
                    onChange={(e) => setOrgName(e.target.value)}
                    placeholder="My accounting firm"
                    required
                    maxLength={200}
                  />
                </div>
              </label>
              <label className="block">
                <span className="eyebrow">Signup token</span>
                <span className="block subtle text-xs mt-0.5 mb-1.5">
                  Only if that deployment sets <code className="text-[11.5px]">LEDGER_SIGNUP_TOKEN</code>.
                  Leave blank otherwise.
                </span>
                <div className="field">
                  <input
                    value={signupToken}
                    onChange={(e) => setSignupToken(e.target.value)}
                    type="password"
                    spellCheck={false}
                  />
                </div>
              </label>
            </>
          ) : (
            <>
              <label className="block">
                <span className="eyebrow">API key</span>
                <span className="block subtle text-xs mt-0.5 mb-1.5">
                  An <strong>admin</strong> key, so this app can issue narrower keys for anyone you
                  invite. It is stored on your own Convex deployment and never sent to the browser.
                </span>
                <div className="field">
                  <input
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    type="password"
                    placeholder="lk_live_…"
                    required
                    spellCheck={false}
                    autoCapitalize="off"
                  />
                </div>
              </label>
              <label className="block">
                <span className="eyebrow">Name it (optional)</span>
                <div className="field mt-1.5">
                  <input
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder="Production"
                    maxLength={100}
                  />
                </div>
              </label>
            </>
          )}

          {error && (
            <p role="alert" className="m-0 text-[13px] text-[var(--red)]">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="btn-primary h-9 rounded-lg text-[13.5px] font-medium border-none cursor-pointer disabled:opacity-50"
          >
            {busy ? "Connecting…" : mode === "new" ? "Create and connect" : "Connect"}
          </button>
        </form>

        {(connections?.length ?? 0) > 0 && (
          <p className="text-center mt-4">
            <Link href={CHOOSE} className="link text-[13px] font-medium underline underline-offset-2">
              Back to your ledgers
            </Link>
          </p>
        )}
      </div>
    </main>
  );
}
