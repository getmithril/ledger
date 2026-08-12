// Public identifiers.
//
// Convex document ids are opaque and table-scoped; they tell a reader nothing.
// Every resource here also carries a prefixed public id — `inv_9f3ak2...` — for
// the same reason Stripe does it: an agent that has an id in hand can tell what
// kind of thing it is without a round-trip, and an id pasted into the wrong
// field fails loudly at the boundary instead of silently resolving to something
// plausible. Public ids are what cross the API; internal ids never do.

export const PREFIXES = {
  organization: "org",
  apiKey: "key",
  entity: "ent",
  account: "acc",
  taxCode: "tax",
  party: "pty",
  journalEntry: "je",
  invoice: "inv",
  bill: "bill",
  creditNote: "cn",
  payment: "pay",
  expense: "exp",
  bankAccount: "bank",
  bankTransaction: "btx",
  reconciliation: "rec",
  dimensionAxis: "dim",
  dimensionValue: "dv",
  taxFiling: "fil",
  thread: "thr",
  threadMessage: "msg",
  agentSession: "ses",
  document: "doc",
  credential: "cred",
  audit: "aud",
  member: "mem",
  // Not "inv" — that is an invoice, and an id whose prefix is ambiguous is
  // exactly the failure prefixes exist to prevent.
  invitation: "invt",
  // payroll module. Not "pay" — that is a payment, and a payroll run reversed
  // by mistake because its id looked like one is the failure above, again.
  payrollRun: "prun",
  payrollWageType: "pwt",
  payrollEmployee: "emp",
} as const;

export type ResourceKind = keyof typeof PREFIXES;

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

function randomSuffix(length: number): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return out;
}

export function newId(kind: ResourceKind): string {
  return `${PREFIXES[kind]}_${randomSuffix(20)}`;
}

export function isKind(publicId: string, kind: ResourceKind): boolean {
  return publicId.startsWith(PREFIXES[kind] + "_");
}

/** API keys are `lk_<env>_<40 chars>`. Only the hash is persisted. */
export function newApiKey(env: "live" | "test" = "live"): string {
  return `lk_${env}_${randomSuffix(40)}`;
}

/** SHA-256, hex. Available in Convex's runtime via WebCrypto. */
export async function hashApiKey(key: string): Promise<string> {
  const data = new TextEncoder().encode(key);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function keyPrefix(key: string): string {
  return key.slice(0, 12);
}

/** Stable hash of a request body, for detecting an idempotency key reused with
 *  different content — which is a bug on the caller's side, not a retry. */
export async function hashPayload(value: unknown): Promise<string> {
  const data = new TextEncoder().encode(stableStringify(value));
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return (
    "{" +
    keys
      .map((k) => JSON.stringify(k) + ":" + stableStringify((value as Record<string, unknown>)[k]))
      .join(",") +
    "}"
  );
}
