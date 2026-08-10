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

// Pages that must render SIGNED OUT, because they are opened by somebody who
// may not have an account yet:
//
//   /join           an invitation link, by definition sent to a stranger. It
//                   reveals only the organization's name and the role offered.
//   /oauth/consent  where an MCP client sends somebody to approve a connection.
//                   Bouncing it through the middleware would strip the request,
//                   and it already renders its own "sign in first" that carries
//                   the whole thing through — see the page.
//   /               the front page. Signed in it is still a junction and still
//                   redirects; signed out it is the only thing a visitor sees,
//                   and sending them to /signin instead would mean this product
//                   has no front door at all.
const isPublicPage = createRouteMatcher(["/", "/join(.*)", "/oauth/consent"]);

// The screens that only exist because there are accounts. In SOLO mode they
// have no backend behind them, so they are sent to the front door rather than
// left to render a sign-in form that can never succeed.
//
// `/new` is deliberately NOT one of them: opening a set of books is the same
// act in both shapes, and solo mode reaches Ledger for it through the route
// handler that holds its key.
const isAccountsOnlyPage = createRouteMatcher(["/signin", "/join(.*)", "/oauth/consent"]);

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
      // carrying a `next` — somebody midway through an invitation or an OAuth
      // consent. Same encoding trap as above: `next` usually has a query of its
      // own, so it cannot go through `.pathname`.
      if (authed) {
        const next = request.nextUrl.searchParams.get("next");
        const safe = next?.startsWith("/") && !next.startsWith("//") ? next : "/";
        return NextResponse.redirect(new URL(safe, request.url));
      }
      return;
    }

    if (!authed) {
      // Carry where they were going, so signing in lands on the page they
      // asked for rather than on the switcher. Only the PATH — an absolute URL
      // here would make the sign-in page an open redirect.
      const next = request.nextUrl.pathname + request.nextUrl.search;
      if (next === "/") return nextjsMiddlewareRedirect(request, "/signin");

      // NOT `nextjsMiddlewareRedirect` for this one. It does `url.pathname =
      // <what you pass>`, and assigning a string containing `?` to `.pathname`
      // percent-encodes it — so `/signin?next=…` becomes the literal path
      // `/signin%3Fnext=…`, which is a 404 with the original query still
      // hanging off the end. The URL is built here instead.
      const target = request.nextUrl.clone();
      target.pathname = "/signin";
      target.search = `?next=${encodeURIComponent(next)}`;
      return NextResponse.redirect(target);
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
