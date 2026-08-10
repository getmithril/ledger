// Which of the two shapes this deployment is running in.
//
//   SOLO      One person, one Ledger, no accounts. `LEDGER_URL` and
//             `LEDGER_API_KEY` are set on the server; a Next.js route handler
//             holds the key and proxies. No second Convex deployment, no
//             sign-in, no chooser. This is the self-hosting path: two
//             environment variables and `npm run dev`.
//
//   ACCOUNTS  Many people, ONE Ledger — the one whoever runs this app operates.
//             This app's own Convex deployment holds accounts, sessions and the
//             user↔entity map; `convex/ledger.ts` holds a key per organization
//             and knows the Ledger's URL from its own environment. Signing up
//             opens an organization and a first set of books in one step
//             (`ledger.provision`), so nobody is ever shown a deployment URL or
//             an API key. This is the hosted path.
//
// The person using this app never picks between them and never sees the other
// one's screens. Everything above `lib/ledger/client.tsx` is identical under
// both; that file and this constant are the whole of the difference.
//
// ONE VARIABLE DECIDES IT, and it is derived rather than declared:
// `next.config.mjs` sets `NEXT_PUBLIC_LEDGER_SOLO` from whether `LEDGER_API_KEY`
// is present at build time. THE KEY IS WHAT DECIDES, because a key is one
// organization — a deployment holding one is serving one person's books, and a
// deployment holding none must give every person their own. Asking somebody to
// set a mode flag *and* the values it implies is asking them to get the two out
// of step, and the failure when they do is an app that renders a sign-in page
// it has no backend for.
//
// The URL and the key are deliberately NOT `NEXT_PUBLIC_`. Only the boolean
// crosses into the browser bundle; the credential stays on the server, in both
// modes, which is the one invariant this whole app is built around.

export const SOLO = process.env.NEXT_PUBLIC_LEDGER_SOLO === "1";

/** The organization id used in `/l/<organizationId>/<entityId>` when there are
 *  no accounts and so no organizations to have ids. A literal rather than an
 *  empty segment, so every route keeps one shape and `paths.ts` needs no mode
 *  branch. */
export const SOLO_ORGANIZATION_ID = "solo";
