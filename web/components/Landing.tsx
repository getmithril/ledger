import Link from "next/link";
import { LedgerMark } from "@/components/LedgerMark";
import { SIGN_IN } from "@/lib/ledger/paths";

/**
 * The front page, for somebody who is not signed in.
 *
 * ONE SCREEN, on purpose. Everything this product claims is either provable in
 * a minute by running it or unprovable by a marketing page, so there is a
 * headline, a sentence and two doors — one into the app, one into the source.
 *
 * THE ART IS THE BACKGROUND, not an element beside it. `cover` on a 16:9 image
 * in a viewport of roughly the same ratio means the picture's own blue field
 * fills the left, so the copy sits on paint rather than on a colour we matched
 * by eye. `--hero-blue` is sampled from that field and only shows at ratios
 * extreme enough that `cover` leaves a gap — a phone held upright, mostly.
 */
export function Landing() {
  return (
    <main
      className="relative min-h-dvh w-full overflow-hidden"
      style={{ backgroundColor: "var(--hero-blue)" }}
    >
      <div
        aria-hidden
        className="absolute inset-0 bg-[url('/hero.jpg')] bg-cover bg-right bg-no-repeat"
      />

      {/* A soft scrim, left to right. White on this blue already clears AA on
          its own, so this is not there to make the text legible — it is there
          so the copy keeps its contrast on a narrow viewport, where `cover`
          crops the art leftward and the scales drift under the words. */}
      <div
        aria-hidden
        className="absolute inset-0 bg-gradient-to-r from-black/35 via-black/15 to-transparent"
      />

      <div className="relative mx-auto flex min-h-dvh w-full max-w-[1400px] flex-col px-6 py-8 sm:px-10 lg:px-16">
        <header className="flex items-center gap-2.5">
          {/* White, not `--mark-ink`. This header sits on a photograph, so the
              appearance the reader chose says nothing about what the mark is
              standing on — and the word beside it is already white for the same
              reason. */}
          <LedgerMark size={26} color="#fff" />
          <span className="text-[15px] font-semibold tracking-[-0.01em] text-white">Ledger</span>
        </header>

        <div className="flex flex-1 items-center">
          <div className="max-w-[34rem] py-16">
            <p className="mono text-[10px] uppercase tracking-[0.14em] text-white/70">
              Double-entry bookkeeping as an API
            </p>

            <h1 className="mt-4 mb-0 text-[clamp(2.25rem,6vw,3.75rem)] font-semibold leading-[1.04] tracking-[-0.03em] text-white">
              Books an agent can actually keep.
            </h1>

            <p className="mt-5 mb-0 max-w-[30rem] text-[16px] leading-[1.6] text-white/85">
              QuickBooks&rsquo; surface area — chart of accounts, invoices, bills, payments, bank
              reconciliation, financial statements, tax returns — with every convention chosen for a
              caller that reads the error message instead of the docs site.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link
                href={SIGN_IN}
                className="inline-flex h-10 items-center rounded-lg bg-white px-5 text-[13.5px] font-medium text-[#0a3d63] no-underline transition-opacity hover:opacity-90"
              >
                Open your books
              </Link>
              <a
                href="https://github.com/getmithril/ledger"
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-10 items-center rounded-lg border border-white/35 px-5 text-[13.5px] font-medium text-white no-underline transition-colors hover:border-white/70"
              >
                Read the source
              </a>
            </div>

            <p className="mt-6 mb-0 text-[13px] text-white/60">
              AGPL-3.0. Runs on your own machine, with no account anywhere.
            </p>
          </div>
        </div>
      </div>
    </main>
  );
}
