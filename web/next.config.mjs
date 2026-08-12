/** @type {import('next').NextConfig} */
const nextConfig = {
  env: {
    // DERIVED, not declared. Solo mode is "there is a LEDGER_API_KEY on the
    // server", and the browser needs to know which shape it is in without ever
    // seeing the URL or the key. Making the operator set a separate mode flag
    // as well is making them keep two things in step; when they drift, the app
    // renders a sign-in page it has no backend for.
    //
    // THE KEY AND NOT THE URL, because a Ledger key is one organization: a
    // deployment holding one is serving one person's books, and a deployment
    // holding none has to open an organization per person as they sign up
    // (`convex/ledger.ts:provision`). The hosted shape knows its Ledger's URL
    // too — but on the CONVEX deployment, which is where the code that calls it
    // runs, so a `LEDGER_URL` here would be read by nothing.
    //
    // Read at BUILD time, so a deployment that changes it has to rebuild —
    // which is correct, because switching between having accounts and not
    // having them is not a runtime toggle.
    NEXT_PUBLIC_LEDGER_SOLO: process.env.LEDGER_API_KEY ? "1" : "0",
  },
  typescript: {
    // NOT a licence to ship broken types — `npm run typecheck` in this
    // directory still checks every file here, and is the gate that matters.
    //
    // What this turns off is Next checking the BACKEND on the way past. The
    // `@ledger/*` alias points at ../convex, so importing `api` pulls
    // convex/_generated/api.d.ts, which type-imports every backend module,
    // one of which (`convex/agent.ts`) imports `@brain/convex` — a
    // `file:../brain-convex` dependency on a SIBLING CHECKOUT. That directory
    // exists on a developer's machine and nowhere else, so no build that
    // starts from a git clone can resolve it, and the deploy fails on three
    // errors in a file this app does not own and cannot fix.
    //
    // The alias is worth keeping: it is what makes the client's Convex calls
    // typed against the real backend while a developer has both checkouts.
    ignoreBuildErrors: true,
  },
  experimental: {
    // Prefetch on hover rather than on viewport-enter: the sidebar lists every
    // section at once, so viewport prefetch would fire a render of all of them
    // on every page load to save ~150ms on the one actually clicked.
    dynamicOnHover: true,
  },
};
export default nextConfig;
