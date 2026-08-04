/** @type {import('next').NextConfig} */
const nextConfig = {
  env: {
    // DERIVED, not declared. Solo mode is "there is a LEDGER_URL on the
    // server", and the browser needs to know which shape it is in without ever
    // seeing the URL or the key. Making the operator set a separate mode flag
    // as well is making them keep two things in step; when they drift, the app
    // renders a sign-in page it has no backend for.
    //
    // Read at BUILD time, so a deployment that changes `LEDGER_URL` has to
    // rebuild — which is correct, because switching between having accounts and
    // not having them is not a runtime toggle.
    NEXT_PUBLIC_LEDGER_SOLO: process.env.LEDGER_URL ? "1" : "0",
  },
  experimental: {
    // Prefetch on hover rather than on viewport-enter: the sidebar lists every
    // section at once, so viewport prefetch would fire a render of all of them
    // on every page load to save ~150ms on the one actually clicked.
    dynamicOnHover: true,
  },
};
export default nextConfig;
