// The product mark: a ruled page with one column standing.
//
// Drawn rather than imported, for the same reason the palette is a set of CSS
// variables — it has to work at 20px in a sidebar and at 44px on the sign-in
// screen, in both appearances, with no request and no flash. Strokes are
// `currentColor` so a caller tints it by setting `color`, and the default is
// `--mark-ink`, which is full graphite on light and the softer ink on dark
// (near-white hairlines on black glare and the mark stops reading as drawn).

export function LedgerMark({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      className={className}
      style={{ color: "var(--mark-ink)" }}
      aria-hidden
    >
      {/* The page. A rounded square at the same 32/120 corner ratio every plate
          in the app uses, so the mark and an avatar beside it agree. */}
      <rect
        x="4.5"
        y="3.5"
        width="23"
        height="25"
        rx="4"
        stroke="currentColor"
        strokeWidth="1.6"
        opacity="0.9"
      />
      {/* Three rules. Shortening downward is what makes it read as written-on
          rather than as a barcode. */}
      <path
        d="M9.5 12h13M9.5 16h13M9.5 20h8"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        opacity="0.45"
      />
      {/* The figure column: one accent rule down the right, which is the only
          coloured thing in the mark and the reason it is legible at 20px. */}
      <path
        d="M22.5 10.5v11"
        stroke="var(--indigo)"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * An entity's mark: a rounded square of coloured initials.
 *
 * Deterministic from the entity id rather than random or stored, so one company
 * is always the same colour everywhere it appears — the switcher, the menu, the
 * list. That consistency is the whole point: a bookkeeper with three clients
 * open knows which books they are typing into by colour before they read the
 * name.
 */
const SWATCHES = [
  "var(--indigo)",
  "var(--cyan-text)",
  "#7A5C3E",
  "#3E5C7A",
  "#7A3E5C",
  "#5C7A3E",
  "#6B4F8A",
  "#A05252",
];

// FNV-1a, then fold the high bits down before taking the modulus.
//
// The obvious `h * 31 + c` hash mods badly against a small palette: 31 ≡ 7
// (mod 8), so short ids cluster and four entities in a row come out the same
// colour — which defeats the entire point of colouring them.
export function entitySwatch(id: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 15;
  h = Math.imul(h, 0x2545f491);
  h ^= h >>> 13;
  return SWATCHES[Math.abs(h) % SWATCHES.length];
}

export function entityInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function EntityAvatar({
  name,
  id,
  size = 26,
}: {
  name: string;
  id: string;
  size?: number;
}) {
  return (
    <span
      aria-hidden
      style={{
        width: size,
        height: size,
        flexShrink: 0,
        borderRadius: Math.max(6, Math.round(size * 0.28)),
        background: entitySwatch(id),
        color: "#fff",
        display: "grid",
        placeItems: "center",
        fontSize: Math.round(size * 0.42),
        fontWeight: 600,
        letterSpacing: "-0.02em",
        // The hairline sits inside the fill, so the mark still reads as a
        // distinct object against a sidebar of almost the same value.
        boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.14)",
      }}
    >
      {entityInitials(name)}
    </span>
  );
}
