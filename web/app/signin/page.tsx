"use client";

import { useAuthActions } from "@convex-dev/auth/react";
import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "convex/react";
import { api } from "@ledger/_generated/api";
import { LedgerMark } from "@/components/LedgerMark";
import { SOLO } from "@/lib/ledger/mode";
import { AccountsOnly } from "@/components/AccountsOnly";

/**
 * Sign in — one screen, two modes.
 *
 * THE WHOLE FRONT DOOR. Nothing is asked here that this app could work out for
 * itself: the deployment is the one whoever runs this app operates, the
 * organization is opened on the next screen without being mentioned, and the
 * only thing a new account is ever asked to type is the name of their company.
 *
 * Email and password, plus Google where the deployment has it configured. No
 * email confirmation step, and that is a deliberate difference from products
 * that bind invitations to an address: here an invitation is a single-use CODE
 * carrying its own entropy (`convex/invites.ts`), so nothing depends on the
 * address being proven — and requiring a transactional-mail provider would put
 * a paid service between a self-hoster and their first sign-in.
 *
 * The Google button is drawn from a QUERY rather than a NEXT_PUBLIC_ variable,
 * so what is on screen cannot get out of step with the providers the deployment
 * actually registered. A Google button with no client id behind it fails at the
 * redirect, and Convex redacts the reason to "Server Error".
 */
export default function SignInPage() {
  // Before any hook: this page calls Convex, which solo mode has none of,
  // and `next build` prerenders it regardless of the middleware redirect.
  if (SOLO) return <AccountsOnly />;
  return <SignIn />;
}

function SignIn() {
  const { signIn } = useAuthActions();
  const router = useRouter();
  const options = useQuery(api.users.authOptions, {});

  // Where to land afterwards. Only a same-site PATH is honoured — an absolute
  // URL here would make the sign-in page an open redirect.
  const nextParam = useSearchParams().get("next");
  const next =
    nextParam && nextParam.startsWith("/") && !nextParam.startsWith("//") ? nextParam : "/";

  const [mode, setMode] = useState<"signIn" | "signUp">("signIn");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function run(fallback: string, fn: () => Promise<void>) {
    setError(null);
    setSubmitting(true);
    try {
      await fn();
    } catch (thrown) {
      // Errors from a Convex action are redacted to "Server Error" on a
      // production deployment, so each caller supplies copy that is true
      // whatever came back rather than showing a string nobody can act on.
      const raw = thrown instanceof Error ? thrown.message : String(thrown);
      setError(/server error/i.test(raw) || raw.length > 160 ? fallback : raw);
    } finally {
      setSubmitting(false);
    }
  }

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    data.set("flow", mode);
    void run(
      mode === "signIn"
        ? "That email and password don't match an account."
        : "Couldn't create that account — try a different address, or sign in.",
      async () => {
        await signIn("password", data);
        router.push(next);
      },
    );
  }

  return (
    <main className="ledger-ground min-h-screen grid place-items-center px-6 py-12">
      <div className="w-full max-w-[380px]">
        <div className="flex flex-col items-center text-center mb-7">
          <LedgerMark size={44} />
          <h1 className="text-[24px] font-semibold tracking-[-0.02em] mt-3 mb-1">
            {mode === "signIn" ? "Sign in to Ledger" : "Create an account"}
          </h1>
          <p className="subtle m-0">
            {mode === "signIn"
              ? "Your books, your reports, your filings."
              : "One screen after this and your books are open."}
          </p>
        </div>

        <form onSubmit={onSubmit} className="card p-5 flex flex-col gap-3">
          {/* First, because for most people it is one click against two fields
              and a password they have to remember. The email form stays below
              rather than behind a disclosure: a self-hosted deployment has no
              Google button at all, and that must not leave a card whose primary
              action is hidden. */}
          {options?.google && (
            <>
              <button
                type="button"
                onClick={() =>
                  void run("Couldn't start the Google sign-in.", async () => {
                    // The origin this page is actually being served from, so
                    // the OAuth round trip lands back where it started rather
                    // than on whatever SITE_URL happens to say.
                    await signIn("google", { redirectTo: `${window.location.origin}${next}` });
                  })
                }
                className="btn-ghost h-9 rounded-lg text-[13.5px] font-medium cursor-pointer inline-flex items-center justify-center gap-2.5"
              >
                <GoogleMark />
                Continue with Google
              </button>

              <div className="flex items-center gap-3 my-1">
                <span className="flex-1 h-px bg-[var(--rule)]" />
                <span className="mono text-[9.5px]">or</span>
                <span className="flex-1 h-px bg-[var(--rule)]" />
              </div>
            </>
          )}

          <label className="block">
            <span className="eyebrow">Email</span>
            <div className="field mt-1.5">
              <input name="email" type="email" autoComplete="email" required autoFocus />
            </div>
          </label>

          <label className="block">
            <span className="eyebrow">Password</span>
            <div className="field mt-1.5">
              <input
                name="password"
                type="password"
                autoComplete={mode === "signIn" ? "current-password" : "new-password"}
                required
                minLength={8}
              />
            </div>
          </label>

          {error && (
            <p role="alert" className="m-0 text-[13px] text-[var(--red)]">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="btn-primary h-9 rounded-lg text-[13.5px] font-medium border-none cursor-pointer disabled:opacity-50"
          >
            {submitting ? "…" : mode === "signIn" ? "Sign in" : "Create account"}
          </button>
        </form>

        <p className="subtle text-center mt-4">
          {mode === "signIn" ? "No account yet?" : "Already have one?"}{" "}
          <button
            type="button"
            className="link underline underline-offset-2 bg-transparent border-none p-0 cursor-pointer text-[13px] font-medium"
            onClick={() => {
              setMode(mode === "signIn" ? "signUp" : "signIn");
              setError(null);
            }}
          >
            {mode === "signIn" ? "Create one" : "Sign in"}
          </button>
        </p>
      </div>
    </main>
  );
}

/** Google's own mark, inline.
 *
 *  Inline rather than an <img>, because a remote asset on the sign-in page is a
 *  request to another origin before anybody has signed in, and a local file is
 *  one more thing to lose. Its four colours are fixed by Google's brand terms —
 *  they do not follow the theme, and `currentColor` here would be a licensing
 *  problem rather than a styling choice.
 *
 *  `aria-hidden` because the button already says "Continue with Google": a
 *  screen reader announcing the logo as well would read the word twice. */
function GoogleMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true" focusable="false">
      <path
        fill="#4285F4"
        d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z"
      />
      <path
        fill="#34A853"
        d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.81.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18Z"
      />
      <path fill="#FBBC05" d="M3.97 10.72a5.41 5.41 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33Z" />
      <path
        fill="#EA4335"
        d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.59C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58Z"
      />
    </svg>
  );
}
