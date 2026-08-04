import { NextResponse } from "next/server";
import {
  convexAuthNextjsMiddleware,
  createRouteMatcher,
  nextjsMiddlewareRedirect,
} from "@convex-dev/auth/nextjs/server";
import { SOLO } from "@/lib/ledger/mode";

// One host, two states: signed in, or /signin.
//
// Deliberately simpler than a marketing/app split — this repository ships the
// product, and whoever self-hosts it puts whatever they like in front. Adding a
// second host here would be configuration every self-hoster has to understand
// before their first page loads.
const isSignInPage = createRouteMatcher(["/signin"]);

// An invitation link is, by definition, opened by somebody who may have no
// account yet, so it must render signed out. It reveals only the ledger's label
// and the role being offered (`convex/invites.ts:preview`).
const isPublicPage = createRouteMatcher(["/join(.*)"]);

// The screens that only exist because there are accounts. In SOLO mode they
// have no backend behind them, so they are sent to the front door rather than
// left to render a sign-in form that can never succeed.
const isAccountsOnlyPage = createRouteMatcher(["/signin", "/connect", "/join(.*)"]);

const accountsMiddleware = convexAuthNextjsMiddleware(
  async (request, { convexAuth }) => {
    // `/api/auth` is Convex Auth's own token-exchange endpoint, served BY this
    // middleware — there is no route handler behind it. So it must be matched
    // (see `config` below) and then passed straight through: redirecting or
    // gating it returns the sign-in HTML where the client expects JSON, which
    // surfaces as `Unexpected token '<', "<!DOCTYPE "... is not valid JSON`.
    if (request.nextUrl.pathname.startsWith("/api")) return;

    const authed = await convexAuth.isAuthenticated();
    if (isPublicPage(request)) return;

    if (isSignInPage(request)) {
      // Already signed in ⇒ there is nothing to do on /signin, unless it is
      // carrying a `next` — somebody midway through an invitation.
      if (authed) {
        const next = request.nextUrl.searchParams.get("next");
        return nextjsMiddlewareRedirect(request, next?.startsWith("/") ? next : "/");
      }
      return;
    }

    if (!authed) {
      // Carry where they were going, so signing in lands on the page they
      // asked for rather than on the switcher. Only the PATH — an absolute URL
      // here would make the sign-in page an open redirect.
      const next = request.nextUrl.pathname + request.nextUrl.search;
      return nextjsMiddlewareRedirect(
        request,
        next === "/" ? "/signin" : `/signin?next=${encodeURIComponent(next)}`,
      );
    }
  },
  { convexUrl: process.env.NEXT_PUBLIC_CONVEX_URL },
);

/** SOLO mode has no sessions to check, so there is nothing to gate. The only
 *  work left is keeping the accounts-only screens from rendering. */
function soloMiddleware(request: Request) {
  const url = new URL(request.url);
  if (url.pathname.startsWith("/api")) return NextResponse.next();
  if (isAccountsOnlyPage({ nextUrl: url } as never)) {
    return NextResponse.redirect(new URL("/", request.url));
  }
  return NextResponse.next();
}

export default SOLO ? soloMiddleware : accountsMiddleware;

export const config = {
  // Everything except static assets and Next internals, PLUS /api — which the
  // handler above lets through untouched. Excluding /api here instead would
  // leave nothing serving the auth exchange.
  matcher: ["/((?!.*\\..*|_next).*)", "/", "/(api|trpc)(.*)"],
};
