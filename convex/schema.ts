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
  // ---------------------------------------------------------------- tenancy
  organizations: defineTable({
    publicId: v.string(),
    name: v.string(),
    createdAt: v.number(),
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
    createdAt: v.number(),
    lastUsedAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
  })
    .index("by_hash", ["keyHash"])
    .index("by_org", ["organizationId"])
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
  // The two tables below are not accounting data. They exist because the agent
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

  /** What the client owes *us* before the books can move — one row per ask. */
  entityTodos: defineTable({
    publicId: v.string(),
    entityId: v.id("entities"),
    /** Imperative, addressed to the client: "Send the Q1 bank statements." */
    description: v.string(),
    status: v.union(v.literal("open"), v.literal("resolved"), v.literal("cancelled")),
    category: v.optional(v.string()), // "document" | "answer" | "approval" | "payment"
    priority: v.optional(v.union(v.literal("low"), v.literal("normal"), v.literal("high"))),
    dueDate: v.optional(v.string()),
    /** What in the books is stuck on this, so it can be closed automatically. */
    relatedType: v.optional(v.string()),
    relatedId: v.optional(v.string()),
    createdDate: v.string(),
    resolvedDate: v.optional(v.string()),
    resolutionNote: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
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
});
