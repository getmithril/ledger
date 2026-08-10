// Sign-in, for the people whose books these are.
//
// THIS IS THE ONLY IDENTITY STORE. It used to live in `web/`, which meant the
// app held an API key per organization in order to reach this deployment on a
// person's behalf, and two records of who somebody is that had to agree. A key
// minted FOR a person has to resolve to a person this deployment knows, and the
// OAuth grant an agent connects through has to authenticate against the same
// rows — so identity moved to where the books are, and `web/` keeps no database
// at all.
//
// The API itself is still reached with a bearer key and nothing here changes
// that: a session proves who you are to the app, `POST /v1/api-keys` turns that
// into a credential an agent can carry, and `convex/dispatch.ts` resolves the
// key back to this user. Sessions never authenticate `/v1`.

import { convexAuth } from "@convex-dev/auth/server";
import { Password } from "@convex-dev/auth/providers/Password";
import Google from "@auth/core/providers/google";

// Email and password always; Google only where it has been configured.
//
// The conditional is what makes this self-hostable without an OAuth client.
// Listing Google unconditionally would put a button on the sign-in page that
// fails at the redirect for every deployment that never set the two variables —
// and the failure surfaces as a redacted "Server Error", which is the least
// debuggable thing this could do to somebody on their first run.
//
// Deliberately NO email verification. An invitation carries its own entropy and
// is delivered out of band, so nothing depends on the address being proven —
// and requiring a mail provider would be the one thing standing between a
// self-hoster and a working deployment. The invitation is still bound to its
// address (`convex/schema.ts:invitations`), which is a different guarantee: it
// stops a forwarded link admitting somebody else, without requiring anyone to
// prove an address to sign up.
const providers = [
  Password(),
  ...(process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET ? [Google] : []),
];

/** Whether the sign-in page should offer Google. Read through the API rather
 *  than a build-time variable so one deployment's configuration cannot get out
 *  of step with the button the browser is showing. */
export function googleConfigured(): boolean {
  return Boolean(process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET);
}

function requireSiteUrl(): string {
  const site = process.env.SITE_URL;
  if (!site) {
    throw new Error(
      "Missing SITE_URL. Set it on this Convex deployment to the origin the app is served from, " +
        "with no trailing slash — `npx convex env set SITE_URL http://localhost:3000`.",
    );
  }
  return site.replace(/\/$/, "");
}

// A missing signing key is the one setup mistake with no readable symptom, so
// it is worth naming here even though nothing in this file touches the variable.
//
// `JWT_PRIVATE_KEY` and `JWKS` are read by the library when it mints a session.
// Without them `auth:signIn` throws, the app's auth proxy catches it so a stack
// trace cannot reach the browser, and the only thing on screen is "Cannot read
// properties of null (reading 'redirect')". The real error is in the Convex
// dashboard logs.

export const { auth, signIn, signOut, store, isAuthenticated } = convexAuth({
  providers,
  callbacks: {
    // Where a signed-in session's tokens get delivered, so this is a real
    // check. A relative path means "wherever SITE_URL points" and is always
    // safe; an absolute one must BE that origin, compared parsed so
    // `https://app.example.com.evil.test` cannot pass by sharing a prefix.
    async redirect({ redirectTo }) {
      if (redirectTo.startsWith("/") && !redirectTo.startsWith("//")) {
        return `${requireSiteUrl()}${redirectTo}`;
      }
      if (redirectTo.startsWith("?")) return `${requireSiteUrl()}${redirectTo}`;
      if (safeOrigin(redirectTo) === safeOrigin(requireSiteUrl())) return redirectTo;
      throw new Error(`Invalid \`redirectTo\` ${redirectTo}`);
    },
  },
});

function safeOrigin(candidate: string): string | null {
  try {
    const url = new URL(candidate);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}
