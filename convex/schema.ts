// The Ledger data model.
//
// Shape of the world: an **organization** (the API consumer — an accounting
// firm, a product, a single company) owns many **entities**. An entity is one
// set of books: one jurisdiction, one functional currency, one chart of
// accounts, one fiscal calendar. QuickBooks calls this a "company file".
// Everything below except organizations/apiKeys is entity-scoped, and every
// index leads with `entityId` so the books of one company are never on the same
// scan path as another's.
//
// The ledger itself is `journalEntries` + `journalLines`, and it is the only
// source of truth for any number this API reports. Invoices, bills, payments
// and the rest are *documents*: they capture what a human or agent asserted,
// and each one posts a journal entry. Reports never read documents — they read
// lines. That separation is what makes the trial balance provably tie out no
// matter which document type produced the entry, and it is why a new document
// type can be added later without touching a single report.
//
// Amounts are integers in minor units (see lib/money.ts). Dates are
// `YYYY-MM-DD` strings (see lib/dates.ts).

import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { authTables } from "@convex-dev/auth/server";
import { PAYROLL_TABLES } from "./payroll"; // payroll module

/** The roles and capabilities are defined in lib/permissions.ts; only their
 *  shapes are here. Stored as plain strings rather than a union so that adding
 *  a capability is a code change and not a schema migration — `permissionsFor`
 *  filters an unknown one out, which is what makes removing one safe too. */
const organizationRole = v.union(
  v.literal("owner"),
  v.literal("admin"),
  v.literal("bookkeeper"),
  v.literal("viewer"),
);

const address = v.object({
  line1: v.optional(v.string()),
  line2: v.optional(v.string()),
  city: v.optional(v.string()),
  region: v.optional(v.string()), // US state / Swiss canton
  postalCode: v.optional(v.string()),
  country: v.optional(v.string()), // ISO 3166-1 alpha-2
});

/** A line on a source document, before it becomes journal lines. */
const documentLine = v.object({
  lineNo: v.number(),
  description: v.optional(v.string()),
  accountId: v.id("accounts"),
  accountCode: v.string(),
  quantity: v.optional(v.number()), // thousandths, so 1.5 units is 1500
  unitAmount: v.optional(v.number()), // minor units per unit
  netAmount: v.number(), // minor units, exclusive of tax
  taxCodeId: v.optional(v.id("taxCodes")),
  taxCode: v.optional(v.string()),
  taxAmount: v.number(),
  taxRatePpm: v.optional(v.number()),
  grossAmount: v.number(),
  dimensions: v.optional(v.record(v.string(), v.string())),
});

/** How much of a document a payment or credit note has been applied to. */
const allocation = v.object({
  documentType: v.union(v.literal("invoice"), v.literal("bill"), v.literal("credit_note")),
  documentId: v.string(), // public id, so allocations survive across tables
  amount: v.number(),
});

export default defineSchema({
  // ------------------------------------------------------------------ people
  //
  // IDENTITY LIVES HERE, not in the app in `web/`. That app used to hold the
  // accounts and reach this API with a key it stored per organization, which
  // meant two places knew who somebody was and one of them had to keep
  // credentials for the other. A key minted for a PERSON has to resolve to a
  // person this deployment stores, and the OAuth flow that mints one has to
  // authenticate against the same records, so there is one identity store and
  // this is it. `web/` keeps no database.

  // Convex Auth's tables — sessions, accounts, verification codes. Never
  // written to directly.
  ...authTables,

  /** The auth tables' `users`, inlined so it can carry one extra field.
   *  (@convex-dev/auth supports this explicitly — the shape below must keep
   *  every field and index it declares, or sign-in breaks.)
   *
   *  `platformRole` is OURS, not the customer's: it marks our own staff and
   *  grants operational visibility, never anything over a customer's books. An
   *  organization's admin is the customer's admin, which is why this cannot be
   *  an organization role. See lib/permissions.ts. */
  users: defineTable({
    name: v.optional(v.string()),
    image: v.optional(v.string()),
    email: v.optional(v.string()),
    emailVerificationTime: v.optional(v.number()),
    phone: v.optional(v.string()),
    phoneVerificationTime: v.optional(v.number()),
    isAnonymous: v.optional(v.boolean()),
    platformRole: v.optional(v.literal("operator")),
  })
    .index("email", ["email"])
    .index("phone", ["phone"]),

  /** A person's place in one organization.
   *
   *  `entityIds` is the only thing finer than the organization boundary, and
   *  `undefined` means every entity — now and in future — which is right for
   *  the person whose organization it is and a decision somebody has to make
   *  for anyone else. An EMPTY ARRAY is not the same thing and means no entity
   *  at all; see `mayReachEntity` for why they are kept apart. */
  members: defineTable({
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    role: organizationRole,
    entityIds: v.optional(v.array(v.string())),
    createdAt: v.number(),
  })
    .index("by_organization", ["organizationId"])
    .index("by_user", ["userId"])
    .index("by_organization_user", ["organizationId", "userId"]),

  /** An unredeemed invitation.
   *
   *  Only the token HASH is stored, exactly like an API key: a leaked database
   *  row must not be redeemable. The plaintext exists once, in the link the
   *  inviter sends.
   *
   *  The address is binding — accepting requires signing in AS it. A link that
   *  admits whoever holds it is a link that admits whoever it was forwarded to,
   *  and these grant access to somebody's books. */
  invitations: defineTable({
    publicId: v.string(),
    organizationId: v.id("organizations"),
    email: v.string(),
    role: organizationRole,
    entityIds: v.optional(v.array(v.string())),
    tokenHash: v.string(),
    invitedByUserId: v.id("users"),
    expiresAt: v.number(),
    acceptedAt: v.optional(v.number()),
    acceptedByUserId: v.optional(v.id("users")),
    revokedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_token_hash", ["tokenHash"])
    .index("by_organization", ["organizationId"])
    .index("by_public_id", ["publicId"]),

  // ---------------------------------------------------------------- tenancy
  organizations: defineTable({
    publicId: v.string(),
    name: v.string(),
    createdAt: v.number(),
    /** Per-role capability grants, overriding lib/permissions.ts's defaults.
     *  Only bookkeeper and viewer are meaningful — owner and admin always hold
     *  everything, so an edit here can never strand an organization. */
    rolePermissions: v.optional(
      v.object({
        bookkeeper: v.optional(v.array(v.string())),
        viewer: v.optional(v.array(v.string())),
      }),
    ),
    /** Email domains whose new sign-ups join automatically, as a viewer. */
    autoJoinDomains: v.optional(v.array(v.string())),
  }).index("by_public_id", ["publicId"]),

  apiKeys: defineTable({
    publicId: v.string(),
    organizationId: v.id("organizations"),
    name: v.string(),
    // Only a hash is stored. The plaintext key is returned exactly once, at
    // creation, and is unrecoverable afterwards.
    keyHash: v.string(),
    prefix: v.string(), // display-safe leading chars, e.g. "lk_live_9f3a"
    scopes: v.array(v.string()), // "read", "write", "admin"
    /** The person this key ACTS AS. Required — there is no such thing here as a
     *  key that belongs to an organization rather than to somebody in it.
     *
     *  Not provenance, authority. Every request the key makes is resolved
     *  against this member's role, capabilities and entity list, so revoking
     *  their membership or narrowing which books they reach takes the key with
     *  it, without anything having to remember to re-mint. That is why no
     *  permission is copied onto the key: a permission stored here is one that
     *  goes stale the first time somebody's job changes.
     *
     *  An agent that provisions itself through `POST /v1/bootstrap` gets a user
     *  too — a machine principal with no address, owner of the organization it
     *  just made. It cannot sign in, and it does not need to. */
    userId: v.id("users"),
    createdAt: v.number(),
    lastUsedAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
    /** When this key stops working, if it ever does.
     *
     *  Absent means a key that lives until it is revoked, which is what a key
     *  pasted into a server's configuration wants to be. It is set on keys
     *  minted for something that holds them less carefully — an agent, a
     *  session — where the window in which a leaked key is worth anything
     *  should be minutes rather than the rest of the key's life.
     *
     *  Expiry is not revocation and does not replace it: revocation is how you
     *  respond to a key you know has leaked, expiry is the bound on one you
     *  never find out about. Both are checked in the same place. */
    expiresAt: v.optional(v.number()),
  })
    .index("by_hash", ["keyHash"])
    .index("by_org", ["organizationId"])
    // Revoking somebody's membership has to take their keys with it, and that
    // is a lookup by person rather than by organization.
    .index("by_user", ["userId"])
    .index("by_public_id", ["publicId"]),

  // ---------------------------------------------------------------- entity
  entities: defineTable({
    publicId: v.string(),
    organizationId: v.id("organizations"),
    name: v.string(),
    legalName: v.optional(v.string()),
    /** Jurisdiction pack key — see convex/jurisdictions. */
    jurisdiction: v.string(), // "US" | "CH"
    /** State (US) or canton (CH). Drives sub-national sales tax. */
    subdivision: v.optional(v.string()),
    /** Currency the books are kept in. Every report is denominated here. */
    functionalCurrency: v.string(),
    fiscalYearEndMonth: v.number(), // 1-12
    fiscalYearEndDay: v.number(),
    accountingBasis: v.union(v.literal("accrual"), v.literal("cash")),
    taxId: v.optional(v.string()), // EIN (US), UID/MWST-Nr (CH)
    taxRegistered: v.boolean(),
    taxFilingFrequency: v.union(
      v.literal("monthly"),
      v.literal("quarterly"),
      v.literal("semiannual"),
      v.literal("annual"),
    ),
    /** Jurisdiction-specific accounting scheme, e.g. CH "effective" vs "saldo". */
    taxScheme: v.optional(v.string()),
    /**
     * The day these books become ours — `YYYY-MM-DD`.
     *
     * Almost no set of books opened here is the company's first, and the
     * question every agent asks in its first hour is the same one: from when
     * are we responsible? Before this date the numbers belong to whoever kept
     * them before, and what crosses the line is an opening balance rather than
     * a transaction to post.
     *
     * OPTIONAL, and absent is a real answer — a company that started last week
     * has no handover, and books opened by an API caller that never had a
     * mandate should not be made to invent one. Absent means "no date was
     * agreed", not "today".
     *
     * NOT ENFORCED. Nothing refuses a posting dated before it: a correction to
     * last year's figures is a normal thing to do, and a ledger that blocked it
     * would be wrong more often than the date is. It is a fact about the
     * engagement, kept where the agent reads facts about the company.
     */
    mandateStartDate: v.optional(v.string()),
    address: v.optional(address),
    status: v.union(v.literal("active"), v.literal("archived")),
    /** Monotonic counters for human-facing document numbers (INV-0007 etc). */
    counters: v.optional(v.record(v.string(), v.number())),
    externalId: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_public_id", ["publicId"])
    .index("by_org", ["organizationId"])
    .index("by_org_external", ["organizationId", "externalId"]),

  // --------------------------------------------------------------- ledger
  accounts: defineTable({
    publicId: v.string(),
    entityId: v.id("entities"),
    code: v.string(), // "1100", "3400"
    name: v.string(),
    type: v.union(
      v.literal("asset"),
      v.literal("liability"),
      v.literal("equity"),
      v.literal("income"),
      v.literal("expense"),
    ),
    subtype: v.string(), // "bank", "accounts_receivable", "cost_of_sales", ...
    /**
     * Neutral role name. This is the mechanism that makes the API portable
     * across jurisdictions: an agent posts to role "accounts_receivable" and
     * never has to know that it is account 1100 in the Swiss KMU chart and
     * 1200 in the US one. Unique per entity where set.
     */
    role: v.optional(v.string()),
    parentCode: v.optional(v.string()),
    /** Set only for accounts denominated in a foreign currency (e.g. a USD bank
     *  account on CHF books). Null means the functional currency. */
    currency: v.optional(v.string()),
    description: v.optional(v.string()),
    defaultTaxCode: v.optional(v.string()),
    isActive: v.boolean(),
    /** Seeded accounts the ledger itself depends on; cannot be deleted. */
    systemLocked: v.boolean(),
    externalId: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_entity_code", ["entityId", "code"])
    .index("by_entity_role", ["entityId", "role"])
    .index("by_entity", ["entityId"])
    .index("by_public_id", ["publicId"]),

  taxCodes: defineTable({
    publicId: v.string(),
    entityId: v.id("entities"),
    code: v.string(),
    name: v.string(),
    ratePpm: v.number(), // parts per million: 81000 = 8.1%, 86250 = 8.625%
    kind: v.union(
      v.literal("vat"),
      v.literal("sales_tax"),
      v.literal("zero_rated"),
      v.literal("exempt"),
      v.literal("reverse_charge"),
      v.literal("out_of_scope"),
    ),
    appliesTo: v.union(v.literal("sales"), v.literal("purchases"), v.literal("both")),
    /** Whether tax paid on purchases can be reclaimed. True for VAT input tax,
     *  false for US sales tax (which is a cost to the purchaser). */
    reclaimable: v.boolean(),
    /** Roles of the GL accounts tax posts to. */
    outputAccountRole: v.optional(v.string()),
    inputAccountRole: v.optional(v.string()),
    /** Which box/line of the jurisdiction's tax return this feeds. */
    reportBox: v.optional(v.string()),
    subdivision: v.optional(v.string()),
    note: v.optional(v.string()),
    isActive: v.boolean(),
    systemLocked: v.boolean(),
    createdAt: v.number(),
  })
    .index("by_entity_code", ["entityId", "code"])
    .index("by_entity", ["entityId"])
    .index("by_public_id", ["publicId"]),

  journalEntries: defineTable({
    publicId: v.string(),
    entityId: v.id("entities"),
    date: v.string(),
    periodKey: v.string(), // YYYY-MM
    memo: v.optional(v.string()),
    status: v.union(v.literal("draft"), v.literal("posted"), v.literal("void")),
    /** What produced this entry. Manual entries are source.type "manual". */
    sourceType: v.string(), // "manual" | "invoice" | "bill" | "payment" | ...
    sourceId: v.optional(v.string()), // public id of the document
    currency: v.string(), // functional currency of the entity at post time
    /** Sum of debits in functional currency; equals sum of credits. */
    totalBase: v.number(),
    reversalOf: v.optional(v.string()),
    reversedBy: v.optional(v.string()),
    externalId: v.optional(v.string()),
    createdBy: v.string(),
    createdAt: v.number(),
    postedAt: v.optional(v.number()),
    voidedAt: v.optional(v.number()),
  })
    .index("by_entity_date", ["entityId", "date"])
    .index("by_entity_period", ["entityId", "periodKey"])
    .index("by_entity_source", ["entityId", "sourceType", "sourceId"])
    .index("by_entity_external", ["entityId", "externalId"])
    .index("by_public_id", ["publicId"]),

  journalLines: defineTable({
    entityId: v.id("entities"),
    journalEntryId: v.id("journalEntries"),
    journalEntryPublicId: v.string(),
    lineNo: v.number(),
    accountId: v.id("accounts"),
    accountCode: v.string(),
    accountRole: v.optional(v.string()),
    description: v.optional(v.string()),
    /** Signed, in the line's own currency. Positive is a DEBIT, negative a
     *  CREDIT. One signed number instead of two nullable columns: an agent
     *  cannot produce the "both debit and credit set" state at all, and the
     *  API still renders debit/credit on the way out for human readers. */
    amount: v.number(),
    currency: v.string(),
    /** Same movement translated into the entity's functional currency. Reports
     *  only ever sum this, so a foreign-currency line needs no special case. */
    baseAmount: v.number(),
    fxRate: v.optional(v.number()), // scaled by FX_SCALE
    taxCodeId: v.optional(v.id("taxCodes")),
    taxCode: v.optional(v.string()),
    /** For a tax line: the net amount the tax was computed on. Lets the VAT
     *  return report turnover per rate without re-walking the source document. */
    taxableBase: v.optional(v.number()),
    taxDirection: v.optional(v.union(v.literal("output"), v.literal("input"))),
    partyId: v.optional(v.id("parties")),
    /** Denormalised so a line can name its party without an internal id
     *  crossing the wire, and so the subledger reads without a join. */
    partyPublicId: v.optional(v.string()),
    partyName: v.optional(v.string()),
    dimensions: v.optional(v.record(v.string(), v.string())),
    // Denormalized from the entry so report scans never need a second read.
    date: v.string(),
    periodKey: v.string(),
    status: v.union(v.literal("draft"), v.literal("posted"), v.literal("void")),
  })
    .index("by_entry", ["journalEntryId"])
    .index("by_entity_date", ["entityId", "date"])
    .index("by_entity_account_date", ["entityId", "accountId", "date"])
    .index("by_entity_party_date", ["entityId", "partyId", "date"])
    .index("by_entity_period", ["entityId", "periodKey"]),

  // ------------------------------------------------------------- documents
  parties: defineTable({
    publicId: v.string(),
    entityId: v.id("entities"),
    name: v.string(),
    kind: v.union(
      v.literal("customer"),
      v.literal("vendor"),
      v.literal("both"),
      v.literal("employee"),
    ),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
    taxId: v.optional(v.string()),
    address: v.optional(address),
    currency: v.optional(v.string()),
    paymentTermsDays: v.optional(v.number()),
    defaultAccountCode: v.optional(v.string()),
    defaultTaxCode: v.optional(v.string()),
    notes: v.optional(v.string()),
    isActive: v.boolean(),
    externalId: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_entity", ["entityId"])
    .index("by_entity_name", ["entityId", "name"])
    .index("by_entity_external", ["entityId", "externalId"])
    .index("by_public_id", ["publicId"]),

  invoices: defineTable({
    publicId: v.string(),
    entityId: v.id("entities"),
    number: v.string(),
    partyId: v.id("parties"),
    // The public id is denormalized alongside the internal one so serializers
    // never have to hand out a raw document id. An internal id that escapes the
    // API is worse than no id at all: it looks usable and resolves nowhere.
    partyPublicId: v.optional(v.string()),
    partyName: v.string(),
    issueDate: v.string(),
    dueDate: v.string(),
    currency: v.string(),
    fxRate: v.optional(v.number()),
    lines: v.array(documentLine),
    subtotal: v.number(),
    taxTotal: v.number(),
    total: v.number(),
    amountPaid: v.number(),
    amountCredited: v.number(),
    /** Given up on rather than collected. Kept apart from `amountPaid` so the
     *  document does not claim money that never arrived. */
    amountWrittenOff: v.optional(v.number()),
    amountDue: v.number(),
    status: v.union(
      v.literal("draft"),
      v.literal("open"),
      v.literal("partially_paid"),
      v.literal("paid"),
      v.literal("written_off"),
      v.literal("void"),
    ),
    memo: v.optional(v.string()),
    terms: v.optional(v.string()),
    reference: v.optional(v.string()),
    journalEntryId: v.optional(v.id("journalEntries")),
    externalId: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_entity_date", ["entityId", "issueDate"])
    .index("by_entity_status", ["entityId", "status"])
    .index("by_entity_party", ["entityId", "partyId"])
    .index("by_entity_number", ["entityId", "number"])
    .index("by_entity_external", ["entityId", "externalId"])
    .index("by_public_id", ["publicId"]),

  bills: defineTable({
    publicId: v.string(),
    entityId: v.id("entities"),
    number: v.string(),
    partyId: v.id("parties"),
    // The public id is denormalized alongside the internal one so serializers
    // never have to hand out a raw document id. An internal id that escapes the
    // API is worse than no id at all: it looks usable and resolves nowhere.
    partyPublicId: v.optional(v.string()),
    partyName: v.string(),
    issueDate: v.string(),
    dueDate: v.string(),
    currency: v.string(),
    fxRate: v.optional(v.number()),
    lines: v.array(documentLine),
    subtotal: v.number(),
    taxTotal: v.number(),
    total: v.number(),
    amountPaid: v.number(),
    amountCredited: v.number(),
    /** Given up on rather than collected. Kept apart from `amountPaid` so the
     *  document does not claim money that never arrived. */
    amountWrittenOff: v.optional(v.number()),
    amountDue: v.number(),
    status: v.union(
      v.literal("draft"),
      v.literal("open"),
      v.literal("partially_paid"),
      v.literal("paid"),
      v.literal("written_off"),
      v.literal("void"),
    ),
    memo: v.optional(v.string()),
    reference: v.optional(v.string()),
    journalEntryId: v.optional(v.id("journalEntries")),
    externalId: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_entity_date", ["entityId", "issueDate"])
    .index("by_entity_status", ["entityId", "status"])
    .index("by_entity_party", ["entityId", "partyId"])
    .index("by_entity_number", ["entityId", "number"])
    .index("by_entity_external", ["entityId", "externalId"])
    .index("by_public_id", ["publicId"]),

  creditNotes: defineTable({
    publicId: v.string(),
    entityId: v.id("entities"),
    number: v.string(),
    /** "customer" reduces AR (against an invoice); "vendor" reduces AP. */
    direction: v.union(v.literal("customer"), v.literal("vendor")),
    partyId: v.id("parties"),
    // The public id is denormalized alongside the internal one so serializers
    // never have to hand out a raw document id. An internal id that escapes the
    // API is worse than no id at all: it looks usable and resolves nowhere.
    partyPublicId: v.optional(v.string()),
    partyName: v.string(),
    date: v.string(),
    currency: v.string(),
    fxRate: v.optional(v.number()),
    lines: v.array(documentLine),
    subtotal: v.number(),
    taxTotal: v.number(),
    total: v.number(),
    amountApplied: v.number(),
    amountRemaining: v.number(),
    allocations: v.array(allocation),
    status: v.union(
      v.literal("open"),
      v.literal("partially_applied"),
      v.literal("applied"),
      v.literal("void"),
    ),
    reason: v.optional(v.string()),
    journalEntryId: v.optional(v.id("journalEntries")),
    externalId: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_entity_date", ["entityId", "date"])
    .index("by_entity_status", ["entityId", "status"])
    .index("by_entity_party", ["entityId", "partyId"])
    .index("by_entity_external", ["entityId", "externalId"])
    .index("by_public_id", ["publicId"]),

  payments: defineTable({
    publicId: v.string(),
    entityId: v.id("entities"),
    direction: v.union(v.literal("received"), v.literal("made")),
    partyId: v.optional(v.id("parties")),
    partyPublicId: v.optional(v.string()),
    partyName: v.optional(v.string()),
    date: v.string(),
    currency: v.string(),
    fxRate: v.optional(v.number()),
    amount: v.number(),
    /** GL account the cash moved through (a bank or cash account). */
    accountId: v.id("accounts"),
    accountCode: v.string(),
    allocations: v.array(allocation),
    unappliedAmount: v.number(),
    method: v.optional(v.string()),
    reference: v.optional(v.string()),
    memo: v.optional(v.string()),
    status: v.union(v.literal("posted"), v.literal("void")),
    journalEntryId: v.optional(v.id("journalEntries")),
    externalId: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_entity_date", ["entityId", "date"])
    .index("by_entity_party", ["entityId", "partyId"])
    .index("by_entity_external", ["entityId", "externalId"])
    .index("by_public_id", ["publicId"]),

  /** A direct spend with no bill: card purchases, cash outlays, receipts. */
  expenses: defineTable({
    publicId: v.string(),
    entityId: v.id("entities"),
    date: v.string(),
    partyId: v.optional(v.id("parties")),
    partyPublicId: v.optional(v.string()),
    partyName: v.optional(v.string()),
    paymentAccountId: v.id("accounts"),
    paymentAccountCode: v.string(),
    currency: v.string(),
    fxRate: v.optional(v.number()),
    lines: v.array(documentLine),
    subtotal: v.number(),
    taxTotal: v.number(),
    total: v.number(),
    memo: v.optional(v.string()),
    reference: v.optional(v.string()),
    status: v.union(v.literal("posted"), v.literal("void")),
    journalEntryId: v.optional(v.id("journalEntries")),
    externalId: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_entity_date", ["entityId", "date"])
    .index("by_entity_external", ["entityId", "externalId"])
    .index("by_public_id", ["publicId"]),

  // ------------------------------------------------------------------ bank
  bankAccounts: defineTable({
    publicId: v.string(),
    entityId: v.id("entities"),
    name: v.string(),
    accountId: v.id("accounts"), // the GL account it maps to
    accountCode: v.string(),
    currency: v.string(),
    institution: v.optional(v.string()),
    /** IBAN (CH) or routing+account (US). Stored as given; never validated
     *  against a bank, only against the jurisdiction's format. */
    identifier: v.optional(v.string()),
    openingBalance: v.optional(v.number()),
    isActive: v.boolean(),
    externalId: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_entity", ["entityId"])
    .index("by_entity_external", ["entityId", "externalId"])
    .index("by_public_id", ["publicId"]),

  bankTransactions: defineTable({
    publicId: v.string(),
    entityId: v.id("entities"),
    bankAccountId: v.id("bankAccounts"),
    date: v.string(),
    /** Signed: positive is money into the account. */
    amount: v.number(),
    currency: v.string(),
    description: v.string(),
    counterparty: v.optional(v.string()),
    balanceAfter: v.optional(v.number()),
    status: v.union(
      v.literal("unmatched"),
      v.literal("matched"),
      v.literal("categorized"),
      v.literal("ignored"),
    ),
    /** What this line was reconciled against, once it is no longer unmatched. */
    matchedType: v.optional(v.string()),
    matchedId: v.optional(v.string()),
    journalEntryId: v.optional(v.id("journalEntries")),
    reconciliationId: v.optional(v.id("reconciliations")),
    externalId: v.optional(v.string()),
    importedAt: v.number(),
  })
    .index("by_entity_date", ["entityId", "date"])
    .index("by_account_date", ["bankAccountId", "date"])
    .index("by_entity_status", ["entityId", "status"])
    .index("by_entity_external", ["entityId", "externalId"])
    .index("by_public_id", ["publicId"]),

  reconciliations: defineTable({
    publicId: v.string(),
    entityId: v.id("entities"),
    bankAccountId: v.id("bankAccounts"),
    statementDate: v.string(),
    statementBalance: v.number(),
    ledgerBalance: v.number(),
    difference: v.number(),
    clearedCount: v.number(),
    status: v.union(v.literal("balanced"), v.literal("out_of_balance")),
    createdAt: v.number(),
  })
    .index("by_entity_date", ["entityId", "statementDate"])
    .index("by_public_id", ["publicId"]),

  // ------------------------------------------------------- period & tax ops
  periods: defineTable({
    entityId: v.id("entities"),
    key: v.string(), // YYYY-MM
    status: v.union(v.literal("open"), v.literal("closed")),
    note: v.optional(v.string()),
    closedAt: v.optional(v.number()),
    closedBy: v.optional(v.string()),
  }).index("by_entity_key", ["entityId", "key"]),

  taxFilings: defineTable({
    publicId: v.string(),
    entityId: v.id("entities"),
    periodKey: v.string(),
    jurisdiction: v.string(),
    status: v.union(v.literal("draft"), v.literal("filed"), v.literal("superseded")),
    /** The computed return, frozen at filing time: an array of jurisdiction
     *  box codes with labels and amounts. Kept as an opaque snapshot so a later
     *  change to the rate table never rewrites history. */
    boxes: v.array(
      v.object({
        code: v.string(),
        label: v.string(),
        amount: v.number(),
        kind: v.optional(v.string()),
      }),
    ),
    netPayable: v.number(),
    currency: v.string(),
    computedAt: v.number(),
    filedAt: v.optional(v.number()),
    filedBy: v.optional(v.string()),
    reference: v.optional(v.string()),
    note: v.optional(v.string()),
  })
    .index("by_entity_period", ["entityId", "periodKey"])
    .index("by_entity", ["entityId"])
    .index("by_public_id", ["publicId"]),

  fxRates: defineTable({
    entityId: v.optional(v.id("entities")), // null = shared across the org
    date: v.string(),
    base: v.string(), // from
    quote: v.string(), // to
    scaledRate: v.number(), // quote units per 1 base, × 1e8
    source: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_pair_date", ["base", "quote", "date"])
    .index("by_entity_pair_date", ["entityId", "base", "quote", "date"]),

  // ----------------------------------------------- agent working memory
  //
  // The tables below are not accounting data. They exist because the agent
  // driving this API is not a long-lived process: it wakes up, works, and dies,
  // and everything it learned goes with it unless it wrote it down. The rest of
  // the schema records what is *true about the books*; these record what is true
  // about the engagement.

  /** One row per entity: the carry-over briefing a fresh session reads first. */
  entityStatus: defineTable({
    entityId: v.id("entities"),
    /** Free-form. Where the work stands, what is blocked, what to do next. */
    summary: v.string(),
    updatedAt: v.number(),
    updatedBy: v.string(),
  }).index("by_entity", ["entityId"]),

  /**
   * One session of agent work on these books: what it was asked, and what came
   * back.
   *
   * `entityStatus` above is the summary a session leaves for the next one. This
   * is the sessions themselves — the record that a question was asked at all,
   * which the summary is a deliberate compression of and therefore cannot
   * replace. "Why is this invoice voided" is answered by the audit log; "who
   * decided to void it, and what were they told" is answered here.
   *
   * NOTHING IN THIS TABLE RUNS ANYTHING. The agent lives on another host and is
   * reached by whoever opened the session — `web/app/api/agent/route.ts` in this
   * repo's UI. This API stores the transcript and hands it back, exactly as it
   * does for `entityStatus`: a write here is a record of work, never a trigger
   * for it. That is why `answer` and `transcript` arrive by PATCH rather than
   * appearing on their own.
   *
   * The transcript is stored on the row rather than in a table of its own — the
   * opposite of `threadMessages`, and for a reason that holds only here. A
   * thread accumulates turns over weeks from two sides; a session's transcript
   * arrives ONCE, complete, when the run finishes, and is never appended to
   * afterwards. A second table would buy indexing nothing queries and a join
   * every read.
   */
  agentSessions: defineTable({
    publicId: v.string(),
    entityId: v.id("entities"),
    /** What was asked FIRST. Kept verbatim and never rewritten — later turns
     *  are in `transcript`, so this stays the thing the title was derived from
     *  and the thing a list row is about. */
    prompt: v.string(),
    /**
     * A question that has been recorded but not yet put to the agent host.
     *
     * The two are separate events on purpose (see ops/sessions.ts): recording
     * survives a caller that crashes, and reaching an agent takes as long as it
     * takes. Whoever is driving the session sends this and then clears it, so a
     * question that was never delivered is still visible as one — and a poll
     * arriving later can deliver it rather than waiting for an answer to a
     * question nobody ever asked.
     */
    pendingPrompt: v.optional(v.string()),
    /**
     * Every piece of evidence this session has been handed — public document
     * ids, the same shape a thread message carries. Appended to by each turn
     * that brings files, so it is the whole record for the conversation.
     *
     * A STRUCTURED FIELD rather than ids mentioned in the prompt's prose,
     * because something other than the agent reads this: whoever drives the
     * session has to fetch these files and hand them to a host that takes
     * attachments, and a regex over somebody's sentence is not a contract
     * between two systems. The prompt still names them for the reader.
     *
     * Not claimed, exactly as in a thread (see `assertDocuments`): a receipt
     * sent to a session is evidence looking for a home, and its
     * `linked_type`/`linked_id` stay free for the bill it eventually proves.
     */
    documents: v.optional(v.array(v.string())),
    /**
     * The files belonging to the question in `pendingPrompt`, and outstanding
     * in exactly the same way it is.
     *
     * SEPARATE FROM `documents` because the two answer different questions. That
     * one is "what has this conversation been shown", which is the record, and
     * grows for ever. This one is "what does the turn about to be delivered come
     * with" — which is what the driver has to upload to the agent host, and what
     * it clears in the same breath as the prompt. Bridging `documents` instead
     * would re-send every earlier file on every follow-up.
     */
    pendingDocuments: v.optional(v.array(v.string())),
    /** A short line for a list. Derived from the prompt unless one was given. */
    title: v.string(),
    /**
     * `running` covers both "the agent is working" and "we stopped waiting" —
     * an answer outlives the request that asked for it, so the caller that gave
     * up is not the same event as the run failing. `expired` is the deadline
     * passing with nothing back, which is the only way a session ends without
     * the agent host having said anything.
     */
    status: v.union(
      v.literal("running"),
      v.literal("completed"),
      v.literal("failed"),
      v.literal("expired"),
    ),
    /** What the agent host calls this conversation and this turn. Opaque here:
     *  this API never dereferences them, and only the caller that opened the
     *  session knows which host they belong to. */
    agentChatId: v.optional(v.string()),
    agentRunId: v.optional(v.string()),
    /**
     * The `brain` component's own id for this conversation, when a deployment
     * has installed it (`convex/agent.ts`).
     *
     * Separate from `agentChatId`, which is the HOST's id and part of the API's
     * answer. This one is a pointer into a table on this deployment, it means
     * nothing to a caller, and it is the difference between a first question and
     * a follow-up: present means the conversation exists and the next question
     * is added to it.
     */
    brainComponentId: v.optional(v.string()),
    /** The answer, as prose. Present when `status` is `completed`. */
    answer: v.optional(v.string()),
    /** Why it ended badly, in the agent host's words. */
    error: v.optional(v.string()),
    /**
     * Every turn, oldest first. Absent until the run finishes.
     *
     * NOT JUST THE PROSE. A turn is what the agent said OR how it got there —
     * `kind` says which — because "what did this agent actually do to my books"
     * is a question the answer alone does not settle. An agent that reports a
     * reconciliation is making a claim; the tool calls under it are the
     * evidence, and an audit trail that keeps the claim and throws away the
     * evidence is the wrong half.
     *
     * `kind` ABSENT MEANS PROSE, which is what every row written before the
     * timeline existed is. No migration: the old rows read correctly under the
     * new field's default.
     */
    transcript: v.optional(
      v.array(
        v.object({
          role: v.string(),
          text: v.string(),
          isError: v.optional(v.boolean()),
          at: v.string(),
          /** `text` | `tool_use` | `tool_result` | `thinking` | `span`, in the
           *  agent host's own vocabulary. Deliberately a loose string rather
           *  than a union: a host that grows a sixth kind should widen this
           *  record, not fail to be written to it. */
          kind: v.optional(v.string()),
          toolName: v.optional(v.string()),
          /** Pairs a call to its result — the only thing saying two adjacent
           *  rows are one event. */
          toolUseId: v.optional(v.string()),
          durationMs: v.optional(v.number()),
        }),
      ),
    ),
    /** What the run cost, if the agent host reported it. Not money that moves
     *  through these books, so it is not in minor units and posts nothing. */
    costUsd: v.optional(v.number()),
    /** The name on the key that opened it — the same string the audit log
     *  records as its actor. */
    openedBy: v.string(),
    createdDate: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
    finishedAt: v.optional(v.number()),
  })
    .index("by_entity", ["entityId"])
    .index("by_entity_status", ["entityId", "status"])
    /** Questions recorded and not yet put to an agent host, across every entity.
     *  For the sweep in `convex/agent.ts`, which asks exactly this and would
     *  otherwise scan the table: undefined sorts before every string, so a range
     *  above the empty string is precisely the outstanding ones. */
    .index("by_pending", ["pendingPrompt"])
    .index("by_public_id", ["publicId"]),

  /**
   * A conversation about ONE topic, between whoever keeps the books and the
   * client whose books they are.
   *
   * This replaced a flat list of to-dos, one row per ask. Two things were wrong
   * with that, and they pulled in opposite directions. It was too FINE: a
   * fiduciary asks "send the Q1 statements, and while you're there, what was
   * the Helvetia payment?" in one breath, and splitting that into two rows made
   * the client answer twice something they think of once — every UI built on it
   * ended up re-batching the rows back into one reply, which is the model being
   * corrected by the screen. And it was one-DIRECTIONAL: there was no shape at
   * all for "I have a question for you", so anything the client started had
   * nowhere to go.
   *
   * What the to-do list got right, and what this keeps, is that SOMETHING has to
   * carry outstanding-ness. A pure message log cannot answer "are we blocked",
   * which is the one question `/status` exists to answer for a session that
   * remembers nothing. So the thread is the unit: it opens, it is waited on by
   * one side or the other, and it resolves — and the structure that used to sit
   * on a to-do (`due_date`, `category`, and the `related_*` pair naming what in
   * the books is stuck on it) sits here, on the topic, rather than on any one
   * message inside it.
   *
   * FEW THREADS, BIG MESSAGES. The model is email: a fiduciary with four things
   * to raise writes one message covering all four, and the client answers it
   * once. Four threads of one paragraph each is four things for them to track
   * and four places to reply — the to-do list again, wearing a different word.
   * A second FIRM-opened thread is refused while one is already waiting on the
   * client (`ops/threads.ts`), which is the cheap half of that rule enforced
   * rather than merely documented.
   */
  threads: defineTable({
    publicId: v.string(),
    entityId: v.id("entities"),
    /** A short line naming the topic — what a Slack thread's first line does. */
    subject: v.string(),
    status: v.union(v.literal("open"), v.literal("resolved")),
    /**
     * WHOSE MOVE IT IS. The signal that replaced `status: "open"` as the thing
     * worth counting, and it is strictly more than the to-do list could say:
     * to-dos modelled only what the client owed, deliberately, so the firm's own
     * queue lived in the summary as prose.
     *
     * Written on every message from the sender's point of view — posting hands
     * the thread to the other side unless the sender says otherwise ("let me
     * check with the bank" leaves it with the client). Derived by default and
     * stored, so a list query can index it and it cannot drift: nothing writes
     * it except posting a message.
     */
    waitingOn: v.union(v.literal("client"), v.literal("firm")),
    category: v.optional(v.string()), // "document" | "answer" | "approval" | "payment"
    priority: v.optional(v.union(v.literal("low"), v.literal("normal"), v.literal("high"))),
    dueDate: v.optional(v.string()),
    /** What in the books is stuck on this, so it can be closed automatically. */
    relatedType: v.optional(v.string()),
    relatedId: v.optional(v.string()),
    /** Denormalized from the last message, for a list that would otherwise be
     *  one query per row. Safe to denormalize because messages are append-only
     *  — nothing can edit a message out from under these. */
    messageCount: v.number(),
    lastMessageAt: v.number(),
    lastAuthor: v.union(v.literal("client"), v.literal("firm")),
    lastMessagePreview: v.string(),
    createdDate: v.string(),
    resolvedDate: v.optional(v.string()),
    resolutionNote: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_entity_status", ["entityId", "status"])
    .index("by_entity_waiting", ["entityId", "status", "waitingOn"])
    .index("by_entity", ["entityId"])
    .index("by_public_id", ["publicId"]),

  /** One turn in a thread. APPEND-ONLY: there is no edit and no delete, because
   *  this is the record of what was actually asked and actually answered, and a
   *  conversation you can rewrite is not evidence of anything. */
  threadMessages: defineTable({
    publicId: v.string(),
    threadId: v.id("threads"),
    /** Denormalized so a message can be found without its thread — the audit
     *  trail and any future per-entity search both want this. */
    entityId: v.id("entities"),
    author: v.union(v.literal("client"), v.literal("firm")),
    /** Who wrote it, as they should be named on screen. The API key's name when
     *  the firm writes; whatever the caller passed when the client does. */
    authorName: v.optional(v.string()),
    body: v.string(),
    /** Public document ids attached to this turn. Ids rather than a join table:
     *  a document already belongs to the entity and is already listable on its
     *  own, and this only records which turn brought it. */
    documents: v.optional(v.array(v.string())),
    createdDate: v.string(),
    createdAt: v.number(),
  })
    .index("by_thread", ["threadId", "createdAt"])
    .index("by_entity", ["entityId"])
    .index("by_public_id", ["publicId"]),

  /**
   * The old flat to-do list. KEPT ONLY SO THE MIGRATION CAN READ IT.
   *
   * Nothing writes here and no route reaches it — `convex/ops/threads.ts` has
   * replaced every use. It stays in the schema because a table absent from the
   * schema cannot be queried, and dropping it in the same deploy that adds
   * `threads` would strand the rows it is supposed to become. Remove it, and
   * `migrations.ts`, once `todosToThreads` has run everywhere this is deployed.
   */
  entityTodos: defineTable({
    publicId: v.string(),
    entityId: v.id("entities"),
    description: v.string(),
    status: v.union(v.literal("open"), v.literal("resolved"), v.literal("cancelled")),
    category: v.optional(v.string()),
    priority: v.optional(v.union(v.literal("low"), v.literal("normal"), v.literal("high"))),
    dueDate: v.optional(v.string()),
    relatedType: v.optional(v.string()),
    relatedId: v.optional(v.string()),
    createdDate: v.string(),
    resolvedDate: v.optional(v.string()),
    resolutionNote: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    /** Set by the migration, so a second run cannot duplicate the thread. */
    migratedToThread: v.optional(v.string()),
  })
    .index("by_entity_status", ["entityId", "status"])
    .index("by_entity", ["entityId"])
    .index("by_public_id", ["publicId"]),

  /** entity.md — durable narrative context and learnings about the company.
   *  Current version lives here; every prior version is kept below it. */
  entityDocs: defineTable({
    entityId: v.id("entities"),
    slug: v.string(), // "entity.md" today; room for more docs later
    content: v.string(),
    version: v.number(),
    updatedAt: v.number(),
    updatedBy: v.string(),
    changeNote: v.optional(v.string()),
  }).index("by_entity_slug", ["entityId", "slug"]),

  entityDocVersions: defineTable({
    entityId: v.id("entities"),
    slug: v.string(),
    version: v.number(),
    content: v.string(),
    changeNote: v.optional(v.string()),
    author: v.string(),
    createdAt: v.number(),
  }).index("by_entity_slug_version", ["entityId", "slug", "version"]),

  // ----------------------------------------------------------- dimensions
  //
  // Reporting axes: cost centre, project, department, whatever the business
  // steers by. A journal line carries `dimensions` as {axisKey: valueCode}, and
  // those keys and codes are validated against the two tables below before
  // anything posts.
  //
  // The validation is the point. A free-text tag on a journal line means a
  // typo'd "enginering" quietly becomes a fourth cost centre that nobody
  // notices until the year-end review, and no report can tell it from a real
  // one. Registering axes and values up front costs one call and makes that
  // impossible — an unknown value is rejected with the list of valid ones.

  dimensionAxes: defineTable({
    publicId: v.string(),
    entityId: v.id("entities"),
    /** Machine key used on journal lines, e.g. "cost_center". */
    key: v.string(),
    name: v.string(),
    description: v.optional(v.string()),
    /** Let lines invent values instead of requiring them to be registered.
     *  Off by default — see the note above. */
    allowAdHocValues: v.boolean(),
    isActive: v.boolean(),
    createdAt: v.number(),
  })
    .index("by_entity_key", ["entityId", "key"])
    .index("by_entity", ["entityId"])
    .index("by_public_id", ["publicId"]),

  dimensionValues: defineTable({
    publicId: v.string(),
    entityId: v.id("entities"),
    axisId: v.id("dimensionAxes"),
    axisKey: v.string(),
    code: v.string(),
    name: v.string(),
    description: v.optional(v.string()),
    /** Who owns this cost centre or project — surfaced on the axis listing so
     *  an unallocated balance has someone to ask about. */
    owner: v.optional(v.string()),
    parentCode: v.optional(v.string()),
    isActive: v.boolean(),
    externalId: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_axis_code", ["axisId", "code"])
    .index("by_entity_axis", ["entityId", "axisKey"])
    .index("by_public_id", ["publicId"]),

  // ------------------------------------------------------------- evidence
  documents: defineTable({
    publicId: v.string(),
    entityId: v.id("entities"),
    name: v.string(),
    mimeType: v.string(),
    size: v.optional(v.number()),
    /** Set once real bytes are held. A document with no storageId is a pointer
     *  to a file kept somewhere else, which is still a legitimate thing to
     *  record — `has_content` on the wire tells the two apart. */
    storageId: v.optional(v.id("_storage")),
    kind: v.optional(v.string()), // "receipt" | "invoice" | "statement" | ...
    notes: v.optional(v.string()),
    linkedType: v.optional(v.string()),
    linkedId: v.optional(v.string()),
    status: v.union(v.literal("stored"), v.literal("deleted")),
    /** Free-form slot for whatever read the file — reserved for a future
     *  extraction tool, which is deliberately not part of the ledger itself. */
    extraction: v.optional(
      v.object({
        status: v.string(),
        extractedBy: v.optional(v.string()),
        extractedAt: v.optional(v.number()),
        fields: v.optional(v.record(v.string(), v.string())),
      }),
    ),
    externalId: v.optional(v.string()),
    uploadedAt: v.number(),
    uploadedBy: v.string(),
    deletedAt: v.optional(v.number()),
  })
    .index("by_entity", ["entityId"])
    .index("by_entity_linked", ["entityId", "linkedType", "linkedId"])
    .index("by_public_id", ["publicId"]),

  // ---------------------------------------------------------- credentials
  /**
   * A secret for a system that is not this one, held on behalf of one entity.
   *
   * WHY THIS IS HERE AT ALL. The books are driven by an agent, and the work of
   * opening a set of books usually starts somewhere else — a bexio instance, a
   * payroll tool, a bank export portal. Somebody has to hold the token for that
   * system, and every alternative is worse than this one: in the agent's prompt
   * it is in a transcript forever; in the UI's own database only the UI can use
   * it; passed per call it has to be re-collected from the client every time.
   * Here it sits beside the books it belongs to, reachable by exactly the
   * callers that can already read those books.
   *
   * THIS IS NOT A CONNECTOR. Nothing in this codebase calls bexio, or any other
   * provider — no sync, no scheduled pull, no webhook. The ledger stores a
   * string and hands it back to an authorized caller; what happens next happens
   * in the agent. That boundary is the whole design: adding a connector would
   * make this API responsible for someone else's uptime and someone else's
   * schema, and reports would start depending on both.
   *
   * THE SECRET IS RECOVERABLE, which is the opposite of `apiKeys` above and the
   * reason the two are different tables rather than one. A key of ours is only
   * ever compared, so a hash is enough and a lost key is lost. Somebody else's
   * token has to be *presented* to them, so it is stored as given. That makes
   * this the most sensitive table in the schema:
   *
   *   - reading a secret needs `admin` scope, not `read` (`ops/credentials.ts`)
   *   - it is never included in a list or a get; only GET .../secret returns it
   *   - every reveal writes an audit row naming the key that did it
   *   - there is no soft delete. A revoked row that still holds the string is a
   *     liability pretending to be a record, so DELETE removes it and the audit
   *     log is what remembers it existed
   *   - it is stored as plaintext in this deployment, exactly like the tokens
   *     in every other product's database. Encrypting it with a key that lives
   *     next to it would be theatre; if you need more, do not put the token
   *     here and hand it to the agent per run instead.
   */
  credentials: defineTable({
    publicId: v.string(),
    entityId: v.id("entities"),
    /** Lowercase slug of the system it opens: "bexio", "abacus", "swiss22".
     *  Free-form on purpose — this table takes no view on which providers
     *  exist, and a new one must not need a deploy of the ledger. */
    provider: v.string(),
    /** What it is, for a human reading the list. Defaults to the provider. */
    name: v.string(),
    /** THE SECRET, as given. See the note above. */
    secret: v.string(),
    /** Display-safe tail — "…8f2a" — so two tokens for one provider can be told
     *  apart in a list without either being readable from it. */
    hint: v.string(),
    /** Non-secret facts the caller recorded alongside: the bexio company id,
     *  the account it belongs to, the scopes it was issued with. */
    metadata: v.optional(v.record(v.string(), v.string())),
    externalId: v.optional(v.string()),
    createdAt: v.number(),
    createdBy: v.string(),
    /** Stamped by every reveal, so a token nobody has used since March is
     *  visible as such without reading the audit log. */
    lastUsedAt: v.optional(v.number()),
  })
    .index("by_entity", ["entityId"])
    .index("by_entity_provider", ["entityId", "provider"])
    .index("by_public_id", ["publicId"]),

  // ------------------------------------------------------------- plumbing
  auditLog: defineTable({
    publicId: v.string(),
    organizationId: v.id("organizations"),
    entityId: v.optional(v.id("entities")),
    at: v.number(),
    actor: v.string(),
    action: v.string(), // "invoice.create", "period.close", ...
    resourceType: v.string(),
    resourceId: v.optional(v.string()),
    summary: v.string(),
    metadata: v.optional(v.record(v.string(), v.string())),
  })
    .index("by_entity_at", ["entityId", "at"])
    .index("by_org_at", ["organizationId", "at"]),

  /** Replay protection. An agent that times out mid-write and retries must not
   *  book the same invoice twice — the second call gets the first response. */
  idempotencyKeys: defineTable({
    organizationId: v.id("organizations"),
    key: v.string(),
    route: v.string(),
    requestHash: v.string(),
    responseJson: v.string(),
    responseStatus: v.number(),
    createdAt: v.number(),
  }).index("by_org_key", ["organizationId", "key"]),

  // ------------------------------------------------------------------- oauth
  //
  // So an agent can be given access to somebody's books without that person
  // ever handling a credential. The whole flow ends in an ordinary API key —
  // short-lived, minted for the person who clicked Allow — which is why there
  // is no second notion of a token here and no second thing to resolve on the
  // request path. `dispatch.ts` cannot tell an OAuth-issued key from one minted
  // in the app, because there is no difference.

  /** A client that registered itself (RFC 7591). Anyone may: registration is
   *  not authorization, and an MCP client that has to be entered into an
   *  allowlist by hand is one nobody can connect. What it can reach is decided
   *  by the person on the consent screen, not by this row. */
  oauthClients: defineTable({
    clientId: v.string(),
    name: v.string(),
    redirectUris: v.array(v.string()),
    createdAt: v.number(),
  }).index("by_client_id", ["clientId"]),

  /** An authorization code, between the consent click and the token call.
   *
   *  Single use and short lived, and it stores the PKCE challenge rather than
   *  anything secret: a code intercepted on the redirect is worthless without
   *  the verifier the client kept. */
  oauthCodes: defineTable({
    code: v.string(),
    clientId: v.string(),
    userId: v.id("users"),
    organizationId: v.id("organizations"),
    redirectUri: v.string(),
    codeChallenge: v.string(),
    scopes: v.array(v.string()),
    expiresAt: v.number(),
    usedAt: v.optional(v.number()),
    createdAt: v.number(),
  }).index("by_code", ["code"]),

  /** What lets an agent keep working after its key expires.
   *
   *  Only a hash is stored, like every other credential here. Rotated on use —
   *  a refresh token that survives being exchanged is one that stays valid in
   *  whatever log it leaked into. */
  oauthRefreshTokens: defineTable({
    tokenHash: v.string(),
    clientId: v.string(),
    userId: v.id("users"),
    organizationId: v.id("organizations"),
    scopes: v.array(v.string()),
    expiresAt: v.number(),
    revokedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_token_hash", ["tokenHash"])
    .index("by_user", ["userId"]),

  // ------------------------------------------------------------- payroll module
  // Its two tables are defined in `convex/payroll/schema.ts`. Deleting this one
  // line and the import at the top removes them from the data model.
  ...PAYROLL_TABLES,
});
