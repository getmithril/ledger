// The Swiss commercial register (Zefix), and the reason a CH company is asked
// for almost nothing during onboarding.
//
// A name is enough to get back the UID, the legal form, the canton and the
// registered address — all four of them fields on a Ledger entity, and three of
// them fixed at creation. Asking a founder to type their own UID is asking them
// to fetch a document; asking the register is one call and it is authoritative,
// so the company confirms its identity in a click instead of transcribing it.
//
// PURE, deliberately: this half only knows the shapes the register returns and
// how they become entity fields. The network half is `app/api/zefix/route.ts`,
// a server route rather than a browser fetch — zefix.ch sends no CORS headers,
// and a lookup from the visitor's own machine would tell a third party who is
// looking up what, from their IP.
//
// EVERYTHING DEGRADES TO NULL. The register is somebody else's surface: an
// unknown legal form, a missing canton, a reshaped payload. Each becomes a null
// that leaves the manual field in place. Onboarding must not be blocked by
// Zefix being down or by a company too new to be in it.

/** One search hit, normalized. */
export type ZefixHit = {
  ehraid: number;
  /** The register's name, which is the legal name. */
  name: string;
  /** Pretty form — "CHE-281.844.617". Ledger's CH pack checksum-validates it. */
  uid: string;
  /** Domicile town, the register's `legalSeat`. */
  seat: string;
  /** Canton code — "ZH" — which is Ledger's `subdivision` for a CH entity. */
  canton: string | null;
  /** German label as published: "Gesellschaft mit beschränkter Haftung". */
  legalFormLabel: string | null;
  /** "EXISTIEREND" | "GELOESCHT" | … */
  status: string;
  /** The cantonal register's own extract, for anyone who wants to check. */
  excerptUrl: string | null;
};

/** A hit plus what the detail endpoint adds. */
export type ZefixDetail = ZefixHit & {
  /** Structured, because Ledger's address is structured. */
  address: {
    line1?: string;
    postalCode?: string;
    city?: string;
    country: "CH";
  } | null;
  purpose: string | null;
};

// ── legal form ──────────────────────────────────────────────────────────────
// Only the label is kept. Ledger has no legal-form field — an AG and a GmbH
// keep the same books — so this is shown to the person confirming the entry and
// goes no further.

const LEGAL_FORM_LABEL_BY_ID: Record<number, string> = {
  1: "Einzelunternehmen",
  2: "Kollektivgesellschaft",
  3: "Aktiengesellschaft",
  4: "Gesellschaft mit beschränkter Haftung",
  5: "Genossenschaft",
  6: "Verein",
  7: "Stiftung",
  8: "Institut des öffentlichen Rechts",
  9: "Zweigniederlassung",
  10: "Kommanditgesellschaft",
  11: "Zweigniederlassung einer ausl. Gesellschaft",
};

function legalFormLabel(id: unknown): string | null {
  return typeof id === "number" ? (LEGAL_FORM_LABEL_BY_ID[id] ?? null) : null;
}

// ── canton ──────────────────────────────────────────────────────────────────
// The search payload carries no canton, but every row links its CANTONAL
// extract and those are hosted per canton (zh.chregister.ch, ge.chregister.ch).
// The detail payload also publishes `registryOfficeCanton`, used as the
// fallback for the few cantons serving extracts from their own domain.

const CANTONS = new Set([
  "ZH", "BE", "LU", "UR", "SZ", "OW", "NW", "GL", "ZG", "FR", "SO", "BS", "BL",
  "SH", "AR", "AI", "SG", "GR", "AG", "TG", "TI", "VD", "VS", "NE", "GE", "JU",
]);

export function cantonFromExcerptUrl(url: unknown): string | null {
  if (typeof url !== "string") return null;
  const match = /^https?:\/\/([a-z]{2})\./i.exec(url);
  const code = match?.[1]?.toUpperCase();
  return code && CANTONS.has(code) ? code : null;
}

export function normalizeCanton(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  return CANTONS.has(code) ? code : null;
}

// ── UID ─────────────────────────────────────────────────────────────────────

/** "CHE281844617" / "che-281.844.617" → "CHE-281.844.617". Anything that is not
 *  a nine-digit CHE number is returned as given, for the register to reject. */
export function formatUid(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const digits = raw.replace(/[^0-9]/g, "");
  if (!/^che/i.test(raw) || digits.length !== 9) return raw.trim();
  return `CHE-${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6)}`;
}

/** Does this query read as a UID rather than a name? The search endpoint takes
 *  both through its `name` field — its dedicated `uid` field 500s — so this only
 *  decides whether to tidy the string into canonical shape first. */
export function looksLikeUid(query: string): boolean {
  return /^che[\s\-.]?\d[\d\s\-.]{8,}$/i.test(query.trim());
}

// ── normalizers ─────────────────────────────────────────────────────────────

type Raw = Record<string, unknown>;

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

export function normalizeHit(raw: unknown): ZefixHit | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Raw;
  const ehraid = typeof r.ehraid === "number" ? r.ehraid : Number(r.ehraid);
  const name = str(r.name);
  if (!Number.isFinite(ehraid) || !name) return null;
  const excerptUrl = str(r.cantonalExcerptWeb) || null;
  return {
    ehraid,
    name,
    uid: formatUid(r.uidFormatted ?? r.uid),
    seat: str(r.legalSeat),
    canton: cantonFromExcerptUrl(excerptUrl),
    legalFormLabel: legalFormLabel(r.legalFormId),
    status: str(r.status),
    excerptUrl,
  };
}

/** The register's address object → Ledger's. `street` and `houseNumber` are
 *  separate fields there and one line here, which is the only reshaping: a
 *  Swiss address is street, number, four-digit postcode, town, and Ledger's
 *  `line1` / `postalCode` / `city` hold exactly that. */
function normalizeAddress(raw: unknown): ZefixDetail["address"] {
  if (!raw || typeof raw !== "object") return null;
  const a = raw as Raw;
  const line1 = [str(a.street), str(a.houseNumber)].filter(Boolean).join(" ");
  const postalCode = str(a.swissZipCode);
  const city = str(a.town);
  if (!line1 && !postalCode && !city) return null;
  return {
    ...(line1 ? { line1 } : {}),
    ...(postalCode ? { postalCode } : {}),
    ...(city ? { city } : {}),
    country: "CH",
  };
}

export function normalizeDetail(raw: unknown): ZefixDetail | null {
  const hit = normalizeHit(raw);
  if (!hit) return null;
  const r = raw as Raw;
  const pubs = Array.isArray(r.shabPub) ? (r.shabPub as Raw[]) : [];
  const cantonFromPub = pubs
    .map((p) => normalizeCanton(p.registryOfficeCanton))
    .find((c): c is string => Boolean(c));
  return {
    ...hit,
    canton: hit.canton ?? cantonFromPub ?? null,
    address: normalizeAddress(r.address),
    purpose: str(r.purpose) || null,
  };
}

/** The `list` array off a search response, normalized and de-nulled. */
export function normalizeSearch(payload: unknown): ZefixHit[] {
  if (!payload || typeof payload !== "object") return [];
  const list = (payload as Raw).list;
  if (!Array.isArray(list)) return [];
  return list.map(normalizeHit).filter((h): h is ZefixHit => h !== null);
}

/** A company that has been struck off should not be pickable — its books are
 *  not what anybody is opening today. */
export function isActive(hit: ZefixHit): boolean {
  return hit.status.toUpperCase() === "EXISTIEREND";
}
