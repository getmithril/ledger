// Who is signed in, for the screens that need to say so.
//
// Session-authenticated Convex functions, like `organizations.ts` — see
// model/session.ts for why this app has two front doors and what keeps them
// from disagreeing. Nothing here reads books.

import { query } from "./_generated/server";
import { getAuthUserId } from "@convex-dev/auth/server";
import { googleConfigured } from "./auth";

/** Returns null rather than throwing when nobody is signed in, because the
 *  sign-in page renders this too. */
export const me = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const user = await ctx.db.get(userId);
    if (!user) return null;
    return { _id: user._id, name: user.name ?? null, email: user.email ?? null };
  },
});

/** Whether to draw the Google button. Read from the deployment rather than from
 *  a build-time variable, so the button on screen cannot get out of step with
 *  the providers `convex/auth.ts` actually registered — a Google button on a
 *  deployment with no client id fails at the redirect, and Convex redacts the
 *  reason to "Server Error". */
export const authOptions = query({
  args: {},
  handler: async () => ({ google: googleConfigured() }),
});
