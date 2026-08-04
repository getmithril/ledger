import type { Metadata } from "next";
import "./globals.css";
import { ConvexAuthNextjsServerProvider } from "@convex-dev/auth/nextjs/server";
import { ConvexClientProvider } from "@/components/ConvexClientProvider";
import { SOLO } from "@/lib/ledger/mode";

export const metadata: Metadata = {
  title: "Ledger",
  description: "Double-entry bookkeeping, for the people who read it.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const page = (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Apply the saved appearance BEFORE first paint, so the app never
            flashes light → dark on load. "auto" follows the OS. */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              "(function(){try{var p=localStorage.getItem('ledger-appearance')||'light';var d=p==='auto'?(matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light'):p;document.documentElement.dataset.theme=d;}catch(e){}})();",
          }}
        />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        {/* Geist is asked for as a RANGE (`400..700`), not as four static
            instances. The instance list serves separate faces with no `wght`
            axis between them, and the sidebar's hover ramp (globals.css,
            `font-variation-settings`) then has nothing to interpolate — it
            snaps mid-transition instead of thickening. */}
        <link
          href="https://fonts.googleapis.com/css2?family=Geist:wght@400..700&family=Geist+Mono:wght@400..600&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>
        <ConvexClientProvider>{children}</ConvexClientProvider>
      </body>
    </html>
  );

  // The auth server provider reads and refreshes the session cookie against a
  // Convex deployment. In SOLO mode there is neither — wrapping the tree in it
  // would have it reach for a deployment that does not exist on every request.
  return SOLO ? page : <ConvexAuthNextjsServerProvider>{page}</ConvexAuthNextjsServerProvider>;
}
