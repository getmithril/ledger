"use client";

// A currency, as the flag of the place that issues it.
//
// Three characters of uppercase mono all look alike at a glance — CHF, CZK and
// CNY are the same shape — and in a ledger the currency is the thing that
// decides whether two figures may be added at all. A flag is recognised before
// it is read, which is the whole job of this column.
//
// The images are VENDORED into `public/flags` (HatScripts/circle-flags, MIT —
// see the licence beside them) rather than loaded from the project's CDN, as
// the original does. This app is self-hosted next to somebody's books: a table
// of rows that each fetch an image from a third party tells that party which
// ledgers are being read and when, and stops rendering the day the host moves.
// Thirty-three files, twenty kilobytes, no request off the box.
//
// An unknown code falls through to the dotted `xx` placeholder rather than to a
// broken image — a currency this list has not heard of must still print.

/** ISO 4217 → the flag that stands for it. Not a country map: EUR belongs to a
 *  union and USD is used well beyond the US, so the value is a FILE NAME in
 *  `public/flags`, chosen for recognition rather than for jurisdiction. */
const CURRENCY_FLAGS: Record<string, string> = {
  USD: "us", EUR: "european_union", GBP: "gb", CHF: "ch", JPY: "jp",
  CNY: "cn", CAD: "ca", AUD: "au", NZD: "nz", SEK: "se",
  NOK: "no", DKK: "dk", PLN: "pl", CZK: "cz", HUF: "hu",
  SGD: "sg", HKD: "hk", INR: "in", BRL: "br", ZAR: "za",
  TRY: "tr", RUB: "ru", ILS: "il", AED: "ae", KRW: "kr",
  THB: "th", MXN: "mx",
};

export function CurrencyFlag({
  code,
  size = 14,
  /** Print the code beside the flag. On its own the flag is an ornament — the
   *  code is what a person types into a filter and reads back off a statement,
   *  so the pair is the default and the bare flag is for the places already
   *  tight enough to have a tooltip do the talking. */
  showCode = true,
}: {
  code: string | undefined;
  size?: number;
  showCode?: boolean;
}) {
  if (!code) return null;
  const upper = code.toUpperCase();
  const flag = CURRENCY_FLAGS[upper] ?? "xx";
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap" title={upper}>
      {/* Plain <img>, not next/image: these are fixed-size SVGs served straight
          from `public`, so there is nothing for an optimiser to resize and a
          loader in front of them would only add a round trip. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={`/flags/${flag}.svg`}
        alt=""
        width={size}
        height={size}
        loading="lazy"
        className="block shrink-0 rounded-full"
        style={{ width: size, height: size }}
      />
      {showCode && (
        <span className="font-mono text-[10.5px] tracking-[0.04em] text-[var(--steel)]">
          {upper}
        </span>
      )}
    </span>
  );
}
