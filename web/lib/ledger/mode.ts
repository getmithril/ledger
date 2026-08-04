// Which of the two shapes this deployment is running in.
//
//   SOLO      One person, one Ledger, no accounts. `LEDGER_URL` and
//             `LEDGER_API_KEY` are set on the server; a Next.js route handler
//             holds the key and proxies. No second Convex deployment, no
//             sign-in, no connect screen, no chooser. This is the self-hosting
//             path: two environment variables and `npm run dev`.
//
//   ACCOUNTS  Many people, many ledgers. This app's own Convex deployment holds
//             accounts, sessions and the user↔entity map, and `convex/ledger.ts`
//             holds the keys. This is the hosted path.
//
// ONE VARIABLE DECIDES IT, and it is derived rather than declared:
// `next.config.mjs` sets `NEXT_PUBLIC_LEDGER_SOLO` from whether `LEDGER_URL` is
// present at build time. Asking somebody to set a mode flag *and* the values it
// implies is asking them to get the two out of step — and the failure when they
// do is an app that renders a sign-in page it has no backend for.
//
// The URL and the key are deliberately NOT `NEXT_PUBLIC_`. Only the boolean
// crosses into the browser bundle; the credential stays on the server, in both
// modes, which is the one invariant this whole app is built around.

export const SOLO = process.env.NEXT_PUBLIC_LEDGER_SOLO === "1";

/** The connection id used in `/l/<connectionId>/<entityId>` when there are no
 *  connections to have ids. A literal rather than an empty segment, so every
 *  route in the app keeps one shape and `paths.ts` needs no mode branch. */
export const SOLO_CONNECTION_ID = "solo";
