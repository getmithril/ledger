import { query } from "./_generated/server";
import { getAuthUserId } from "@convex-dev/auth/server";
import { googleConfigured } from "./auth";

/** Who is signed in. Returns null rather than throwing when nobody is, because
 *  the sign-in page renders this too. */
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
 *  a NEXT_PUBLIC_ variable, so the button on screen cannot get out of step with
 *  the providers `convex/auth.ts` actually registered — a Google button on a
 *  deployment with no client id fails at the redirect, and Convex redacts the
 *  reason to "Server Error". */
export const authOptions = query({
  args: {},
  handler: async () => ({ google: googleConfigured() }),
});
