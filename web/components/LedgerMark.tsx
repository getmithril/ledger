// The product mark: the Mithril compass-star.
//
// The SAME artwork as `app/icon.svg` (the favicon) and `public/mithril-mark.svg`,
// which is where it came from — one star across the tab, the sign-in screen and
// every plate in between, because a product whose favicon and whose header
// disagree is two products to anybody glancing at a row of tabs.
//
// INLINE rather than an `<img src="/mithril-mark.svg">`, for the reasons the
// drawn mark it replaces was inline: it has to work at 26px in a header and at
// 44px on the sign-in screen, in both appearances, with no request and no
// flash. The file on disk is fill="#000000" and would vanish on the dark
// appearance; here the fill is `currentColor`, so `color` tints it — defaulting
// to `--mark-ink`, which is full graphite on light and the softer ink on dark
// (a near-black star on black is a hole, and a near-white one glares).
//
// The path data is potrace output and is not meant to be read or edited. It is
// copied verbatim from the asset beside it; to change the mark, replace both.
//
// NOT SQUARE: the artwork is 665×500. `size` is therefore its HEIGHT — the same
// thing Mithril's own `.ledger-brand-mark` fixes and lets the width follow —
// because height is what a mark beside a word has to agree with.

const RATIO = 665 / 500;

export function LedgerMark({
  size = 28,
  className,
  /** Tint. Only the surfaces that are themselves a fixed colour pass this — a
   *  photographic hero, where the appearance the reader chose says nothing
   *  about what the mark is sitting on. */
  color = "var(--mark-ink)",
}: {
  size?: number;
  className?: string;
  color?: string;
}) {
  return (
    <svg
      height={size}
      width={Math.round(size * RATIO)}
      viewBox="0 0 665 500"
      className={className}
      // `inline-block` and not `block`: one of the callers centres the mark with
      // `text-align`, which a block-level box ignores — it would sit against the
      // left edge of a screen that has been centred since it was written.
      style={{ color, display: "inline-block" }}
      aria-hidden
    >
      {/* The translate/scale pair is the tracer's own: it flips the y axis and
          brings the 6650×5000 outline down to the 665×500 box. */}
      <g transform="translate(0,500) scale(0.1,-0.1)" fill="currentColor" stroke="none">
        <path
          d="M3307 4768 c-4 -20 -38 -148 -142 -533 -63 -237 -222 -726 -270 -833
-25 -56 -30 -61 -44 -48 -9 7 -34 22 -56 33 -22 11 -105 54 -184 97 -79 43
-263 139 -410 214 -146 75 -313 160 -370 189 -57 29 -105 52 -107 50 -2 -2 18
-39 44 -83 100 -166 150 -251 182 -309 18 -33 39 -67 46 -76 8 -8 14 -19 14
-23 0 -4 13 -26 28 -49 15 -23 33 -53 40 -67 7 -14 22 -39 35 -57 12 -18 49
-75 82 -128 33 -53 84 -132 113 -177 29 -45 49 -85 45 -89 -11 -10 -162 -71
-268 -108 -49 -18 -112 -40 -140 -51 -131 -50 -648 -204 -840 -251 -71 -17
-134 -34 -139 -39 -4 -4 18 -14 50 -20 160 -32 592 -145 694 -181 30 -10 114
-36 185 -58 155 -46 329 -108 406 -145 l56 -27 -22 -42 c-11 -23 -33 -62 -47
-87 -25 -44 -70 -126 -132 -245 -28 -52 -131 -244 -232 -430 -18 -33 -51 -96
-74 -140 -23 -44 -49 -88 -58 -98 -28 -32 -4 -29 65 8 37 21 111 60 163 88 52
28 113 64 134 79 21 15 43 28 49 28 5 0 53 25 106 56 53 31 107 62 121 70 28
16 100 59 299 176 73 44 134 78 136 76 41 -46 212 -509 411 -1110 l78 -237 23
77 c13 42 42 142 64 222 23 80 45 152 50 162 5 9 31 90 59 180 138 450 226
698 249 706 7 2 20 -3 29 -11 17 -15 176 -109 267 -157 28 -15 100 -56 160
-90 61 -35 146 -83 190 -106 124 -65 269 -145 281 -155 11 -9 164 -89 164 -86
0 7 -77 149 -125 232 -32 55 -84 147 -115 205 -91 167 -209 378 -260 465 -55
92 -93 166 -88 170 12 11 99 48 188 79 58 21 119 45 136 52 64 28 613 192 844
251 80 21 147 39 149 40 12 7 -21 17 -187 57 -99 24 -185 46 -191 50 -6 4 -77
27 -158 51 -283 83 -560 183 -735 264 l-67 30 38 58 c21 32 62 99 91 148 29
50 61 101 70 115 9 14 34 57 55 95 21 39 44 77 50 85 7 8 37 60 67 115 31 55
75 134 98 175 55 96 139 253 140 261 0 8 -347 -167 -370 -186 -8 -6 -73 -41
-145 -77 -71 -36 -155 -80 -185 -97 -30 -17 -90 -49 -133 -71 -43 -21 -84 -44
-91 -49 -16 -14 -198 -103 -201 -99 -10 14 -87 210 -127 323 -107 304 -208
655 -281 972 -17 79 -35 143 -38 143 -4 0 -9 -10 -12 -22z m52 -678 c64 -265
166 -581 238 -738 18 -40 31 -78 27 -83 -3 -5 -31 -28 -62 -51 -31 -22 -72
-54 -89 -71 -18 -17 -35 -29 -37 -26 -3 2 -29 174 -58 382 -29 207 -55 377
-58 377 -3 0 -34 -161 -69 -357 -35 -197 -66 -363 -68 -370 -4 -11 -21 -1
-136 83 -23 17 -41 35 -40 40 1 5 16 45 34 89 84 217 98 256 119 335 12 47 30
111 41 142 10 31 35 126 54 210 20 84 42 168 48 187 l12 34 7 -29 c4 -16 21
-85 37 -154z m-1018 -604 c42 -22 125 -68 185 -100 60 -33 138 -74 174 -92
109 -56 107 -52 61 -120 -21 -33 -65 -81 -97 -109 -54 -47 -157 -115 -172
-115 -4 0 -38 49 -76 108 -39 59 -111 170 -161 247 -51 77 -105 163 -121 190
-16 28 -43 69 -61 93 -18 24 -33 47 -33 52 0 7 60 -24 301 -154z m2221 103
c-53 -80 -87 -134 -93 -149 -4 -9 -52 -88 -107 -175 -56 -88 -124 -197 -153
-242 -28 -46 -53 -83 -55 -83 -16 0 -144 99 -200 154 -82 82 -109 120 -100
141 3 8 48 36 99 63 119 60 253 132 342 184 107 61 289 157 293 154 2 -2 -10
-23 -26 -47z m-807 -504 c57 -78 148 -165 213 -202 95 -54 103 -62 91 -86 -17
-32 -159 -207 -168 -207 -17 0 -194 118 -260 174 -62 51 -143 137 -165 174 -5
9 12 32 54 70 65 59 170 142 181 142 3 0 27 -29 54 -65z m-756 20 c31 -19 81
-57 111 -84 l55 -49 -40 -58 c-80 -117 -314 -324 -366 -324 -15 0 -98 96 -131
151 -11 19 -29 43 -39 55 l-20 21 86 53 c101 62 184 135 240 213 22 31 42 56
44 57 2 0 29 -16 60 -35z m564 -523 l147 -146 -37 -40 c-21 -23 -103 -107
-182 -188 l-144 -146 -188 180 -188 181 181 188 181 188 41 -36 c23 -19 107
-101 189 -181z m-1040 54 l67 -91 -72 -8 c-130 -14 -642 -77 -671 -83 -16 -3
-27 -7 -25 -9 2 -2 170 -29 372 -59 203 -31 371 -57 373 -59 1 -2 -15 -28 -38
-58 -22 -30 -52 -73 -65 -95 l-25 -42 -67 28 c-278 114 -633 225 -831 260 -79
15 -97 26 -54 35 243 50 694 191 883 276 59 26 66 28 75 13 6 -9 40 -58 78
-108z m1762 84 c226 -95 283 -116 405 -152 119 -34 343 -94 423 -112 15 -4 27
-10 27 -15 0 -4 -62 -23 -137 -41 -184 -44 -487 -144 -651 -215 -75 -32 -137
-54 -140 -49 -4 5 -24 36 -46 69 -21 33 -52 74 -68 92 l-31 32 24 5 c13 3 175
26 359 51 184 26 337 48 339 51 2 2 -2 6 -10 8 -13 4 -584 102 -661 113 -23 3
-38 11 -38 19 0 8 4 14 9 14 5 0 32 36 61 80 29 44 55 80 59 80 3 0 38 -13 76
-30z m-1445 -460 c38 -22 102 -67 142 -98 76 -60 188 -179 188 -198 0 -14
-149 -152 -203 -188 l-38 -26 -27 32 c-71 87 -161 171 -240 224 l-88 59 50 75
c64 97 117 160 134 160 7 0 45 -18 82 -40z m1122 -35 c57 -71 108 -146 108
-160 0 -6 -36 -35 -80 -64 -77 -53 -198 -168 -234 -223 l-18 -28 -37 23 c-39
23 -98 69 -159 122 l-34 31 61 81 c94 125 287 289 330 281 8 -2 36 -30 63 -63z
m-1415 -332 c128 -81 264 -224 232 -244 -8 -4 -30 -18 -49 -30 -110 -66 -276
-169 -350 -215 -47 -30 -90 -54 -95 -54 -5 0 -18 -8 -29 -18 -25 -22 -144 -92
-156 -92 -10 0 105 207 207 375 31 50 56 94 133 238 23 42 44 77 46 77 2 0 30
-16 61 -37z m1641 -1 c12 -20 42 -71 65 -112 24 -41 59 -100 77 -130 19 -30
58 -95 88 -145 31 -49 67 -108 82 -130 32 -47 73 -125 68 -130 -2 -2 -31 13
-66 33 -84 50 -396 237 -452 271 -25 15 -77 47 -117 70 l-72 43 49 61 c26 34
66 78 87 98 40 39 141 108 158 108 6 0 20 -16 33 -37z m-953 -174 c9 -84 84
-625 91 -661 3 -16 7 -27 9 -25 2 2 31 165 65 363 34 198 64 362 66 364 2 2
18 -8 36 -23 18 -15 58 -43 88 -63 30 -20 57 -37 59 -39 2 -2 -15 -49 -37
-106 -41 -104 -49 -127 -120 -363 -46 -152 -119 -424 -128 -478 -3 -20 -10
-39 -14 -42 -4 -2 -19 37 -33 88 -99 358 -148 505 -244 740 -73 177 -73 159 7
209 19 12 57 41 84 65 26 24 52 41 56 38 4 -3 11 -33 15 -67z"
        />
        {/* The small companion mark inside the star's upper arm. */}
        <path
          d="M3326 2631 c-16 -94 -20 -102 -55 -134 -34 -31 -47 -36 -112 -42
-118 -12 -123 -20 -18 -35 89 -13 96 -16 137 -54 41 -39 43 -44 54 -128 6 -48
13 -86 15 -85 2 2 10 44 19 93 15 78 21 93 53 125 33 33 43 37 129 48 50 7 92
14 92 16 0 1 -44 11 -97 20 -88 16 -101 21 -134 54 -33 33 -37 43 -48 129 -7
50 -14 92 -15 92 -1 0 -10 -45 -20 -99z"
        />
      </g>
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
