// The route table.
//
// One list drives three things: URL matching, the read/write split that decides
// whether a request runs as a Convex query or a mutation, and the self-describing
// manifest at GET /v1/discover. They cannot drift apart because there is nothing
// to keep in sync — a route that exists is documented, and a route that is
// documented exists.
//
// The `summary` and `hint` fields are written for a machine reader that has
// never seen this API and will not be reading a docs site. That is also the
// shape an MCP tool definition needs, so the manifest is the input to the MCP
// server rather than a second description of the same thing.

import { PAYROLL_ROUTES } from "../payroll/routes"; // payroll module

export type RouteKind = "query" | "mutation";

export type Route = {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  /** Path pattern with :params, e.g. /v1/entities/:entityId/invoices/:docId */
  path: string;
  op: string;
  kind: RouteKind;
  /** Anonymous routes: bootstrap only. */
  public?: boolean;
  /** Routes that carry file bytes rather than JSON. The HTTP layer stores or
   *  streams the blob around the normal dispatch path. */
  binary?: "upload" | "download";
  scope: "none" | "read" | "write" | "admin";
  group: string;
  summary: string;
  /** Query-string parameters this route understands. */
  params?: Record<string, string>;
  /** Body fields, for the manifest. */
  body?: Record<string, string>;
  hint?: string;
};

const E = "/v1/entities/:entityId";

/** Every list endpoint pages the same way. */
const PAGE = {
  limit: "Rows per page, 1–500. Defaults to 50.",
  cursor: "Opaque cursor from `page.next_cursor`.",
} as const;

/** Every void takes the same two, and neither is required. */
const VOID = {
  reason: "Why it is being reversed. Goes on the audit row.",
  date: "Date to post the reversal on; defaults to today.",
} as const;

export const ROUTES: Route[] = [
  // ------------------------------------------------------------- discovery
  {
    method: "GET", path: "/v1/discover", op: "discover", kind: "query", public: true, scope: "none",
    group: "Discovery",
    summary: "Every endpoint this API exposes, with parameters. Start here.",
  },
  {
    method: "GET", path: "/v1/health", op: "health", kind: "query", public: true, scope: "none",
    group: "Discovery",
    summary: "Liveness, and where this deployment keeps its data.",
  },
  {
    method: "POST", path: "/v1/bootstrap", op: "bootstrapOrganization", kind: "mutation", public: true, scope: "none",
    group: "Discovery",
    summary: "Create an organization and its first API key. The only unauthenticated write.",
    body: { name: "Organization name.", key_name: "Optional label for the key.", signup_token: "Required only where the deployment sets LEDGER_SIGNUP_TOKEN." },
  },
  {
    method: "GET", path: "/v1/jurisdictions", op: "listJurisdictions", kind: "query", public: true, scope: "none",
    group: "Discovery",
    summary: "Supported jurisdictions and their tax systems.",
  },
  {
    method: "GET", path: "/v1/jurisdictions/:code", op: "getJurisdiction", kind: "query", public: true, scope: "none",
    group: "Discovery",
    summary: "One jurisdiction in full: chart of accounts, tax codes, filing rules, booking guidance.",
    params: { subdivision: "State or canton, to see its specific tax codes." },
  },

  // ---------------------------------------------------------------- keys
  {
    method: "GET", path: "/v1/api-keys", op: "listApiKeys", kind: "query", scope: "admin",
    group: "Access", summary: "List API keys on this organization.",
  },
  {
    method: "POST", path: "/v1/api-keys", op: "createApiKey", kind: "mutation", scope: "admin",
    group: "Access", summary: "Issue a new API key. The secret is returned once.",
    body: {
      name: "Label.",
      scopes: 'Array of "read", "write", "admin".',
      expires_in:
        "Lifetime in seconds, 60 to 31536000. Omit for a key that lives until it is revoked. " +
        "A key handed to something that will hold it less carefully than a config file wants a short one.",
    },
  },
  {
    method: "DELETE", path: "/v1/api-keys/:keyId", op: "revokeApiKey", kind: "mutation", scope: "admin",
    group: "Access", summary: "Revoke a key.",
  },

  // -------------------------------------------------------------- entities
  {
    method: "GET", path: "/v1/entities", op: "listEntities", kind: "query", scope: "read",
    group: "Entities", summary: "Sets of books this key can see.",
    params: {
      status: "active (default) or archived.",
      ...PAGE,
    },
  },
  {
    method: "POST", path: "/v1/entities", op: "createEntity", kind: "mutation", scope: "write",
    group: "Entities",
    summary: "Open a set of books. Seeds the jurisdiction's chart of accounts and tax codes.",
    body: {
      name: "Trading name.",
      legal_name: "Registered name, if it differs from the trading name.",
      jurisdiction: 'Country pack: "US" or "CH".',
      subdivision: "State (US) or canton (CH) — drives sales tax.",
      functional_currency: "ISO 4217; defaults to the jurisdiction's.",
      fiscal_year_end: "MM-DD; defaults to the jurisdiction's.",
      accounting_basis: '"accrual" (default) or "cash".',
      tax_id: "EIN or UID; format-validated per jurisdiction.",
      tax_registered: "false if the entity is below the registration threshold.",
      tax_filing_frequency: "monthly | quarterly | semiannual | annual.",
      tax_scheme: "Jurisdiction scheme code, e.g. CH effective | saldo.",
      mandate_start_date:
        "YYYY-MM-DD — the day these books become yours. Before it the figures are the previous " +
        "bookkeeper's and what crosses the line is an opening balance. Nothing is refused on it; " +
        "it is a fact about the engagement, not a period lock.",
      address: "{line1, line2, city, region, postal_code, country}.",
      seed_chart_of_accounts: "false to open the books empty instead of seeding the jurisdiction's chart.",
      external_id: "Your own id. Makes creation idempotent.",
    },
  },
  {
    method: "GET", path: E, op: "getEntity", kind: "query", scope: "read",
    group: "Entities", summary: "One entity with its jurisdiction profile.",
  },
  {
    method: "PATCH", path: E, op: "updateEntity", kind: "mutation", scope: "write",
    group: "Entities",
    summary: "Update entity settings. The functional currency is immutable by design.",
    body: {
      name: "Trading name.",
      legal_name: "Registered name, if it differs.",
      subdivision: "State (US) or canton (CH).",
      accounting_basis: "accrual | cash.",
      tax_id: "EIN or UID; format-validated per jurisdiction.",
      tax_registered: "false if the entity is below the registration threshold.",
      tax_filing_frequency: "monthly | quarterly | semiannual | annual.",
      tax_scheme: "Jurisdiction scheme code, e.g. CH effective | saldo.",
      mandate_start_date: "YYYY-MM-DD — the day these books became yours. null clears it.",
      address: "{line1, line2, city, region, postal_code, country}.",
      status: "active | archived.",
    },
  },
  {
    method: "GET", path: `${E}/overview`, op: "overview", kind: "query", scope: "read",
    group: "Entities",
    summary: "Where the books stand: cash, AR/AP, what needs attention, the carry-over status.",
    hint: "The cheapest first call of a session.",
  },

  // ------------------------------------------------------- chart of accounts
  {
    method: "GET", path: `${E}/accounts`, op: "listAccounts", kind: "query", scope: "read",
    group: "Chart of accounts", summary: "The chart of accounts.",
    params: {
      type: "asset | liability | equity | income | expense.",
      role: "Filter by neutral role, e.g. accounts_receivable.",
      search: "Match code or name.",
      include_inactive: "true to include archived accounts.",
      ...PAGE,
    },
  },
  {
    method: "POST", path: `${E}/accounts`, op: "createAccount", kind: "mutation", scope: "write",
    group: "Chart of accounts", summary: "Add an account.",
    body: {
      code: "Account number.",
      name: "Account name.",
      type: "asset|liability|equity|income|expense.",
      subtype: "Which line of the statements it appears on, e.g. other_current_liability.",
      role: "Optional neutral role, e.g. deferred_revenue — makes it addressable as role:<role>.",
      parent_code: "Roll this account up under another.",
      currency: "Only for an account held in one foreign currency.",
      description: "What belongs in it.",
      default_tax_code: "Tax code to assume on lines that name this account.",
      is_active: "false to archive.",
      external_id: "Your id; makes creation idempotent.",
    },
  },
  {
    method: "GET", path: `${E}/accounts/:accountRef`, op: "getAccount", kind: "query", scope: "read",
    group: "Chart of accounts",
    summary: "One account. Accepts its id, code, name, or role:<role>.",
  },
  {
    method: "PATCH", path: `${E}/accounts/:accountRef`, op: "updateAccount", kind: "mutation", scope: "write",
    group: "Chart of accounts", summary: "Rename, re-role, or archive an account.",
    body: {
      name: "Account name.",
      type: "asset|liability|equity|income|expense.",
      subtype: "Which line of the statements it appears on.",
      role: "Neutral role, e.g. deferred_revenue.",
      parent_code: "Roll this account up under another.",
      currency: "Only for an account held in one foreign currency.",
      description: "What belongs in it.",
      default_tax_code: "Tax code to assume on lines that name this account.",
      is_active: "false to archive.",
      external_id: "Your id.",
    },
    hint: "`code` is immutable — an account number that moves invalidates every report already issued.",
  },
  {
    method: "GET", path: `${E}/tax-codes`, op: "listTaxCodes", kind: "query", scope: "read",
    group: "Chart of accounts", summary: "Tax codes and rates on this entity.",
    params: {
      applies_to: "sales | purchases.",
      include_inactive: "true to include archived codes.",
      ...PAGE,
    },
  },
  {
    method: "POST", path: `${E}/tax-codes`, op: "createTaxCode", kind: "mutation", scope: "write",
    group: "Chart of accounts", summary: "Add a tax code — e.g. a combined local sales tax rate.",
    body: {
      code: "Short code.",
      name: "Description.",
      rate_ppm: "Parts per million: 8.1% is 81000, 8.625% is 86250.",
      rate_bp: "Basis points, still accepted where the rate has at most two decimals: 8.1% is 810.",
      kind: "vat|sales_tax|zero_rated|exempt|reverse_charge|out_of_scope.",
      applies_to: "sales|purchases|both.",
      reclaimable: "true if purchase tax under this code is recoverable (VAT), false if it is a cost (US sales tax).",
      output_account_role: "Where tax collected is credited. Defaults to tax_output.",
      input_account_role: "Where recoverable tax is debited. Defaults to tax_input.",
      report_box: "Which box of the jurisdiction's return this code feeds.",
      subdivision: "State or canton this rate belongs to.",
      note: "Guidance for whoever picks this code.",
      is_active: "false to archive.",
    },
  },
  {
    method: "PATCH", path: `${E}/tax-codes/:taxCodeRef`, op: "updateTaxCode", kind: "mutation", scope: "write",
    group: "Chart of accounts", summary: "Change a tax code. Already-posted entries keep their original rate.",
    body: {
      name: "Description.",
      rate_ppm: "Parts per million: 8.1% is 81000, 8.625% is 86250.",
      rate_bp: "Basis points, where the rate has at most two decimals.",
      kind: "vat|sales_tax|zero_rated|exempt|reverse_charge|out_of_scope.",
      applies_to: "sales|purchases|both.",
      reclaimable: "true if purchase tax under this code is recoverable.",
      output_account_role: "Where tax collected is credited.",
      input_account_role: "Where recoverable tax is debited.",
      report_box: "Which box of the return this code feeds.",
      subdivision: "State or canton this rate belongs to.",
      note: "Guidance for whoever picks this code.",
      is_active: "false to archive.",
    },
    hint: "`code` is immutable. A rate change applies to entries posted after it — never to entries already filed.",
  },

  // ---------------------------------------------------------------- parties
  {
    method: "GET", path: `${E}/parties`, op: "listParties", kind: "query", scope: "read",
    group: "Customers & vendors", summary: "Customers, vendors, employees.",
    params: {
      kind: "customer | vendor | employee.",
      search: "Match name or email.",
      include_inactive: "true to include archived parties.",
      ...PAGE,
    },
  },
  {
    method: "POST", path: `${E}/parties`, op: "createParty", kind: "mutation", scope: "write",
    group: "Customers & vendors", summary: "Create a customer or vendor.",
    body: {
      name: "Legal or trading name.",
      kind: "customer|vendor|both|employee.",
      email: "Primary contact address.",
      phone: "Contact number.",
      tax_id: "Their VAT/UID/EIN.",
      address: "{line1, line2, city, region, postal_code, country}.",
      currency: "The currency you normally invoice or are invoiced in.",
      payment_terms_days: "Days to due date; drives the default due_date on their documents.",
      default_account_code: "Account to assume on their document lines.",
      default_tax_code: "Tax code to assume on their document lines.",
      notes: "Anything worth carrying between sessions.",
      is_active: "false to archive.",
      external_id: "Your id; makes this idempotent.",
    },
  },
  {
    method: "GET", path: `${E}/parties/:partyRef`, op: "getParty", kind: "query", scope: "read",
    group: "Customers & vendors", summary: "One party, by id or exact name.",
  },
  {
    method: "PATCH", path: `${E}/parties/:partyRef`, op: "updateParty", kind: "mutation", scope: "write",
    group: "Customers & vendors", summary: "Update a party.",
    body: {
      name: "Legal or trading name.",
      kind: "customer|vendor|both|employee.",
      email: "Primary contact address.",
      phone: "Contact number.",
      tax_id: "Their VAT/UID/EIN.",
      address: "{line1, line2, city, region, postal_code, country}.",
      currency: "The currency you normally invoice or are invoiced in.",
      payment_terms_days: "Days to due date.",
      default_account_code: "Account to assume on their document lines.",
      default_tax_code: "Tax code to assume on their document lines.",
      notes: "Anything worth carrying between sessions.",
      is_active: "false to archive.",
      external_id: "Your id.",
    },
  },

  // --------------------------------------------------------------- invoices
  {
    method: "GET", path: `${E}/invoices`, op: "listInvoices", kind: "query", scope: "read",
    group: "Sales", summary: "Sales invoices.",
    params: {
      status: "Comma-separated: draft,open,partially_paid,paid,written_off,void.",
      party: "Filter by customer.",
      search: "Match the number, the customer's name, the reference or the memo.",
      overdue: "true for past-due only.",
      unpaid: "true for anything outstanding.",
      from: "Issued on/after.",
      to: "Issued on/before.",
      ...PAGE,
    },
  },
  {
    method: "POST", path: `${E}/invoices`, op: "createInvoice", kind: "mutation", scope: "write",
    group: "Sales",
    summary: "Raise a sales invoice. Posts to the ledger unless status is draft.",
    body: {
      customer: "Party id, exact name, or external id.",
      issue_date: "YYYY-MM-DD; defaults to today.",
      due_date: "Defaults to issue date plus the customer's terms.",
      lines: "[{account, amount, tax_code, description, dimensions}] — amounts in minor units.",
      tax_inclusive: "true if line amounts already include tax.",
      currency: "Defaults to the entity's functional currency.",
      create_party_if_missing: "true to create the customer on the fly.",
      documents: "[document_id] — attach evidence uploaded beforehand, in the same call.",
    },
    hint: "Amounts are integers in minor units. 1 234.56 USD is 123456.",
  },
  {
    method: "GET", path: `${E}/invoices/:docId`, op: "getInvoice", kind: "query", scope: "read",
    group: "Sales", summary: "One invoice with the journal entry it posted.",
    params: {
      expand: "false to omit the journal entry.",
    },
  },
  {
    method: "POST", path: `${E}/invoices/:docId/post`, op: "postInvoice", kind: "mutation", scope: "write",
    group: "Sales", summary: "Post a draft invoice to the ledger.",
    hint: "No body. The invoice already carries its lines; posting only moves it out of draft.",
  },
  {
    method: "POST", path: `${E}/invoices/:docId/void`, op: "voidInvoice", kind: "mutation", scope: "write",
    group: "Sales", summary: "Void an unpaid invoice and reverse its entry.",
    body: VOID,
    hint: "A paid invoice cannot be voided — issue a credit note instead.",
  },
  {
    method: "POST", path: `${E}/invoices/:docId/write-off`, op: "writeOffInvoice", kind: "mutation", scope: "write",
    group: "Sales",
    summary: "Write off a receivable that will not be collected, and close it in the ageing.",
    body: {
      amount: "How much to write off, in the invoice's own currency. Defaults to the whole outstanding balance.",
      account: "Where the loss goes. Defaults to role:bad_debt.",
      date: "When it was judged uncollectible; defaults to today.",
      reason: "Why — the bankruptcy, the settlement, the decision. Goes on the memo and the audit row.",
    },
    hint:
      "Not a credit note and not a void: the sale happened and the tax on it was declared, so revenue " +
      "and an already-filed return must not move. Doing this as a manual journal instead posts the right " +
      "trial balance and leaves the invoice open, so the ageing report and the control account disagree.",
  },

  // ------------------------------------------------------------------ bills
  {
    method: "GET", path: `${E}/bills`, op: "listBills", kind: "query", scope: "read",
    group: "Purchases", summary: "Purchase bills.",
    params: {
      status: "Comma-separated: draft,open,partially_paid,paid,written_off,void.",
      party: "Filter by vendor.",
      search: "Match the number, the vendor's name, the reference or the memo.",
      overdue: "true for past-due only.",
      unpaid: "true for anything outstanding.",
      from: "Issued on/after.",
      to: "Issued on/before.",
      ...PAGE,
    },
  },
  {
    method: "POST", path: `${E}/bills`, op: "createBill", kind: "mutation", scope: "write",
    group: "Purchases", summary: "Record a vendor bill.",
    body: {
      vendor: "Party id, exact name, or external id.",
      lines: "[{account, amount, tax_code}] — recoverable tax is split out automatically.",
      tax_inclusive: "true if the vendor's amounts include tax.",
      documents: "[document_id] — attach the vendor PDF in the same call.",
    },
  },
  {
    method: "GET", path: `${E}/bills/:docId`, op: "getBill", kind: "query", scope: "read",
    group: "Purchases", summary: "One bill with its journal entry.",
    params: {
      expand: "false to omit the journal entry.",
    },
  },
  {
    method: "POST", path: `${E}/bills/:docId/post`, op: "postBill", kind: "mutation", scope: "write",
    group: "Purchases", summary: "Post a draft bill.",
    hint: "No body. The bill already carries its lines; posting only moves it out of draft.",
  },
  {
    method: "POST", path: `${E}/bills/:docId/void`, op: "voidBill", kind: "mutation", scope: "write",
    group: "Purchases", summary: "Void an unpaid bill and reverse its entry.",
    body: VOID,
  },
  {
    method: "POST", path: `${E}/bills/:docId/write-off`, op: "writeOffBill", kind: "mutation", scope: "write",
    group: "Purchases",
    summary: "Write off a payable that will never be paid, and close it in the ageing.",
    body: {
      amount: "How much to write off, in the bill's own currency. Defaults to the whole outstanding balance.",
      account: "Where the gain goes. Defaults to role:bad_debt.",
      date: "When it was released; defaults to today.",
      reason: "Why — the statute of limitations, the settlement, the vendor gone. Goes on the memo and the audit row.",
    },
  },

  // ----------------------------------------------------------- credit notes
  {
    method: "GET", path: `${E}/credit-notes`, op: "listCreditNotes", kind: "query", scope: "read",
    group: "Sales", summary: "Credit notes, both customer and vendor side.",
    params: {
      direction: "customer | vendor.",
      status: "Comma-separated.",
      from: "Issued on/after.",
      to: "Issued on/before.",
      ...PAGE,
    },
  },
  {
    method: "POST", path: `${E}/credit-notes`, op: "createCreditNote", kind: "mutation", scope: "write",
    group: "Sales",
    summary: "Credit a customer or vendor, reversing revenue and tax in the current period.",
    body: {
      direction: '"customer" (default) reduces receivables; "vendor" reduces payables.',
      party: "Who is being credited. `customer` and `vendor` are accepted as the direction-specific aliases.",
      customer: "Alias for `party` on a customer credit note.",
      vendor: "Alias for `party` on a vendor credit note.",
      date: "YYYY-MM-DD; defaults to today.",
      currency: "Must be the currency of anything it is applied to.",
      fx_rate: "Override the rate on file for this date.",
      lines: "Same shape as an invoice line; state amounts positive.",
      tax_inclusive: "true if the amounts already include tax.",
      default_tax_code: "Tax code to assume on lines that name none.",
      apply_to: "[{invoice|bill, amount}] to apply it immediately.",
      reason: "Why it was raised.",
      number: "Your own credit-note number; one is generated otherwise.",
      documents: "[document_id] — attach the paper in the same call.",
      external_id: "Your id; makes this idempotent.",
    },
  },
  {
    method: "GET", path: `${E}/credit-notes/:creditNoteId`, op: "getCreditNote", kind: "query", scope: "read",
    group: "Sales", summary: "One credit note.",
  },
  {
    method: "POST", path: `${E}/credit-notes/:creditNoteId/apply`, op: "applyCreditNote", kind: "mutation", scope: "write",
    group: "Sales", summary: "Apply an open credit note to one or more documents.",
    body: { apply_to: "[{invoice|bill, amount}] — amount in the document's own currency. Omit `amount` to apply what is left, up to what the document owes." },
  },

  // --------------------------------------------------------------- payments
  {
    method: "GET", path: `${E}/payments`, op: "listPayments", kind: "query", scope: "read",
    group: "Money", summary: "Payments in and out.",
    params: {
      direction: "received | made.",
      party: "Filter by party.",
      search: "Match the party's name, the reference or the memo.",
      unapplied: "true for payments with money left to allocate.",
      from: "Paid on/after.",
      to: "Paid on/before.",
      ...PAGE,
    },
  },
  {
    method: "POST", path: `${E}/payments`, op: "createPayment", kind: "mutation", scope: "write",
    group: "Money",
    summary: "Record a payment and settle the documents it pays.",
    body: {
      direction: '"received" or "made".',
      party: "Who paid or was paid. `customer` and `vendor` are accepted as the direction-specific aliases.",
      customer: "Alias for `party` on a received payment.",
      vendor: "Alias for `party` on a payment made.",
      date: "YYYY-MM-DD; defaults to today.",
      amount: "Minor units, positive.",
      currency: "The currency the money moved in; defaults to the account's.",
      fx_rate: "Override the rate on file for this date.",
      account: 'Cash/bank account — id, code, or "role:bank".',
      allocations: "[{invoice|bill, amount}] — what it settles. Amounts are in the document's own currency.",
      auto_apply: '"oldest_first" to allocate automatically across that party\'s open documents.',
      fees: "Bank or processor fee withheld from the payment, so the cash leg is what actually moved.",
      method: "How it was paid — bank_transfer, card, cash, cheque.",
      reference: "The payment reference the counterparty will quote.",
      memo: "Memo for the journal entry.",
      external_id: "Your id; makes this idempotent.",
    },
  },
  {
    method: "GET", path: `${E}/payments/:paymentId`, op: "getPayment", kind: "query", scope: "read",
    group: "Money", summary: "One payment.",
  },
  {
    method: "POST", path: `${E}/payments/:paymentId/void`, op: "voidPayment", kind: "mutation", scope: "write",
    group: "Money", summary: "Void a payment, reverse the entry, and reopen what it settled.",
    body: VOID,
  },

  // --------------------------------------------------------------- expenses
  {
    method: "GET", path: `${E}/expenses`, op: "listExpenses", kind: "query", scope: "read",
    group: "Money", summary: "Direct spend with no bill behind it.",
    params: {
      status: "Comma-separated.",
      search: "Match the vendor's name, the reference or the memo.",
      from: "Spent on/after.",
      to: "Spent on/before.",
      ...PAGE,
    },
  },
  {
    method: "POST", path: `${E}/expenses`, op: "createExpense", kind: "mutation", scope: "write",
    group: "Money",
    summary: "Record a card or cash purchase — bill and payment in one document.",
    body: {
      date: "YYYY-MM-DD; defaults to today.",
      vendor: "Who was paid. Optional. `party` is accepted as an alias.",
      party: "Alias for `vendor`.",
      paid_from: "The account the money left — id, code, or \"role:bank\".",
      account: "Shorthand for a single-line expense, instead of `lines`.",
      currency: "The currency it was paid in; defaults to the entity's functional currency.",
      fx_rate: "Override the rate on file for this date.",
      lines: "[{account, amount, tax_code, description, dimensions}].",
      tax_inclusive: "true if the amounts already include tax.",
      default_tax_code: "Tax code to assume on lines that name none.",
      create_party_if_missing: "true to create the vendor on the fly.",
      documents: "[document_id] — attach the receipt in the same call.",
      memo: "Memo for the journal entry.",
      reference: "The vendor's own reference.",
      external_id: "Your id; makes this idempotent.",
    },
  },
  {
    method: "GET", path: `${E}/expenses/:expenseId`, op: "getExpense", kind: "query", scope: "read",
    group: "Money", summary: "One expense.",
  },
  {
    method: "POST", path: `${E}/expenses/:expenseId/void`, op: "voidExpense", kind: "mutation", scope: "write",
    group: "Money", summary: "Void an expense and reverse its entry.",
    body: VOID,
  },

  // -------------------------------------------------------- journal entries
  {
    method: "GET", path: `${E}/journal-entries`, op: "listJournalEntries", kind: "query", scope: "read",
    group: "Ledger", summary: "Journal entries in a period.",
    params: {
      period: '"2025-03", "2025-Q1", "2025", this_month, last_quarter, ytd…',
      from: "Posted on/after.",
      to: "Posted on/before.",
      status: "posted | void.",
      source_type: "manual | invoice | bill | payment | …",
      include_void: "true to include reversed entries.",
      expand: "false to omit lines.",
      ...PAGE,
    },
  },
  {
    method: "POST", path: `${E}/journal-entries`, op: "createJournalEntry", kind: "mutation", scope: "write",
    group: "Ledger",
    summary: "Post a manual journal entry. The escape hatch for anything the documents cannot express.",
    body: {
      date: "YYYY-MM-DD.",
      lines: "[{account, amount, description, party, tax_code, dimensions, currency, fx_rate}] with signed amounts (positive debits), or [{account, debit}] / [{account, credit}].",
      memo: "Why this entry exists.",
      status: '"posted" (default) or "draft".',
      currency: "Default currency for the lines; defaults to the entity's functional currency.",
      fx_rate: "Default rate for the lines, overriding what is on file for the date.",
      source_type: "What produced this entry, if not a person. Defaults to \"manual\".",
      documents: "[document_id] — attach the supporting paper in the same call.",
      external_id: "Your id; makes this idempotent.",
    },
    hint: "Debits must equal credits in the functional currency. `party` on a line puts the movement in that party's ledger — needed whenever a manual entry touches receivables or payables.",
  },
  {
    method: "GET", path: `${E}/journal-entries/:journalEntryId`, op: "getJournalEntry", kind: "query", scope: "read",
    group: "Ledger", summary: "One entry with all its lines.",
  },
  {
    method: "POST", path: `${E}/journal-entries/:journalEntryId/void`, op: "voidJournalEntry", kind: "mutation", scope: "write",
    group: "Ledger", summary: "Reverse a manual entry. Nothing is ever deleted.",
    body: VOID,
  },

  // ------------------------------------------------------------------- bank
  {
    method: "GET", path: `${E}/bank-accounts`, op: "listBankAccounts", kind: "query", scope: "read",
    group: "Bank", summary: "Bank and card accounts.",
  },
  {
    method: "POST", path: `${E}/bank-accounts`, op: "createBankAccount", kind: "mutation", scope: "write",
    group: "Bank", summary: "Register a bank account against a GL account.",
    body: {
      name: "What to call it, e.g. \"Frost Bank checking\".",
      account: "The GL account it posts to — id, code, or \"role:bank\".",
      currency: "ISO 4217; defaults to the entity's functional currency.",
      institution: "Bank name.",
      identifier: "Account number or IBAN, as it appears on the statement.",
      opening_balance: "The statement balance the feed starts from. Recorded for reconciliation; it posts nothing — book the opening balance as a journal entry.",
      is_active: "false to archive.",
      external_id: "Your id; makes creation idempotent and is what `bank_account` accepts on import.",
    },
  },
  {
    method: "GET", path: `${E}/bank-transactions`, op: "listBankTransactions", kind: "query", scope: "read",
    group: "Bank", summary: "Imported statement lines.",
    params: {
      status: "unmatched | matched | categorized | ignored.",
      direction: "in | out.",
      bank_account: "Filter to one account.",
      from: "Booked on/after.",
      to: "Booked on/before.",
      ...PAGE,
    },
  },
  {
    method: "POST", path: `${E}/bank-transactions`, op: "importBankTransactions", kind: "mutation", scope: "write",
    group: "Bank",
    summary: "Import statement lines. Re-importing is safe — external_id deduplicates.",
    body: { bank_account: "Which account.", transactions: "[{date, amount, description, external_id}] — amount signed, positive is money in." },
  },
  {
    method: "GET", path: `${E}/bank-transactions/:bankTransactionId/suggest`, op: "suggestBankMatches", kind: "query", scope: "read",
    group: "Bank",
    summary: "Ranked guesses at what a statement line settles, with reasons and the call to make.",
  },
  {
    method: "POST", path: `${E}/bank-transactions/:bankTransactionId/match`, op: "matchBankTransaction", kind: "mutation", scope: "write",
    group: "Bank", summary: "Match a line to an invoice or bill and settle it.",
    body: {
      invoice: "Invoice this settles, when money came in.",
      bill: "Bill this settles, when money went out.",
      document: "Either of the above, when you would rather not name the side.",
      journal_entry: "An entry already posted that this line is the bank side of — payroll run as a manual journal, an expense recorded with `paid_from`, an opening balance. Posts nothing; it records that the line and the entry are the same event, and refuses unless the entry moves this account by exactly the line.",
      amount: "Part-settlement, in the document's own currency. Defaults to the whole line.",
    },
  },
  {
    method: "POST", path: `${E}/bank-transactions/:bankTransactionId/unmatch`, op: "unmatchBankTransaction", kind: "mutation", scope: "write",
    group: "Bank",
    summary: "Undo a match or a categorization: reverses the entry and returns the line to unmatched.",
    body: { reason: "Why it was wrong — kept on the audit trail.", date: "Date to post the reversal on. Defaults to the original entry's date." },
  },
  {
    method: "POST", path: `${E}/bank-transactions/:bankTransactionId/categorize`, op: "categorizeBankTransaction", kind: "mutation", scope: "write",
    group: "Bank",
    summary: "Book a line straight to an account, or split it across several.",
    body: {
      account: "Where it belongs — one account for the whole line.",
      splits: "[{account, amount, tax_code, description}] to divide it. Amounts are signed against the line's own direction: positive is the ordinary side, negative is the opposite one, and they must sum to the line. A payroll debit splits into gross wages positive and withheld deductions negative; a net Stripe payout splits into sales positive and processing fees negative.",
      tax_code: "Statement amounts are gross, so tax is extracted rather than added. Also settable per split.",
      party: "Counterparty, if it is worth recording.",
      dimensions: '{axis: value} for the whole line. Also settable per split.',
      description: "Overrides the statement narrative on the posting.",
      memo: "Memo for the journal entry.",
    },
  },
  {
    method: "POST", path: `${E}/reconciliations`, op: "reconcileBankAccount", kind: "mutation", scope: "write",
    group: "Bank", summary: "Check the ledger against a statement balance on a date.",
    body: {
      bank_account: "Which account — id, name, or external id.",
      statement_date: "The statement's closing date.",
      statement_balance: "The closing balance on that date, in minor units.",
    },
    hint: "A difference with every line classified is usually a document settled at a rate other than the one the bank moved, or an entry posted outside the feed.",
  },

  // ------------------------------------------------------------- dimensions
  {
    method: "GET", path: `${E}/dimensions`, op: "listDimensions", kind: "query", scope: "read",
    group: "Dimensions",
    summary: "Reporting axes — cost centre, project, department — with their values and how much of the P&L actually carries them.",
    params: {
      period: "Window to measure coverage over. Defaults to this year.",
      from: "Start date, YYYY-MM-DD.",
      to: "End date, YYYY-MM-DD.",
    },
  },
  {
    method: "POST", path: `${E}/dimensions`, op: "createDimensionAxis", kind: "mutation", scope: "write",
    group: "Dimensions",
    summary: "Define a reporting axis, optionally with its values in the same call.",
    body: {
      key: "Machine key used on journal lines, e.g. cost_center.",
      name: "Human name.",
      description: "What the axis is for.",
      values: "[{code, name, description, owner, parent_code, external_id}] — create them here rather than one by one.",
      allow_ad_hoc_values: "true to let lines invent values. Off by default, so a typo is rejected rather than becoming a new cost centre.",
      is_active: "false to archive.",
    },
    hint:
      "A value `code` has to survive a URL — letters, digits, dot, dash, underscore — because report filters " +
      "read `?dimension=key:code`. Keep the client's own label, spaces and all, in `name`.",
  },
  {
    method: "PATCH", path: `${E}/dimensions/:axisRef`, op: "updateDimensionAxis", kind: "mutation", scope: "write",
    group: "Dimensions", summary: "Rename an axis, or archive it.",
    body: {
      name: "Display name.",
      description: "What the axis is for.",
      allow_ad_hoc_values: "true to let new values be created by using them. Decided once per axis, never per line.",
      is_active: "false to archive.",
    },
    hint: "`key` is immutable — it is what report filters and journal lines refer to.",
  },
  {
    method: "GET", path: `${E}/dimensions/:axisRef/values`, op: "listDimensionValues", kind: "query", scope: "read",
    group: "Dimensions", summary: "Values on one axis.",
    params: {
      include_inactive: "true to include archived values.",
    },
  },
  {
    method: "POST", path: `${E}/dimensions/:axisRef/values`, op: "createDimensionValue", kind: "mutation", scope: "write",
    group: "Dimensions", summary: "Add a value to an axis.",
    body: {
      code: "Code used on journal lines and in `?dimension=axis:code`. Letters, digits, dot, dash and underscore.",
      name: "Human name — free text, so the client's own label survives a code the URL can carry.",
      description: "What belongs against this value.",
      owner: "Who answers for this cost centre or project.",
      parent_code: "Roll this value up under another.",
      is_active: "false to archive.",
      external_id: "Your id; makes creation idempotent.",
    },
  },
  {
    method: "PATCH", path: `${E}/dimensions/:axisRef/values/:valueRef`, op: "updateDimensionValue", kind: "mutation", scope: "write",
    group: "Dimensions", summary: "Rename a value, reassign its owner, or archive it.",
    body: {
      name: "Human name.",
      description: "What belongs against this value.",
      owner: "Who answers for it.",
      parent_code: "Roll this value up under another.",
      is_active: "false to archive.",
      external_id: "Your id.",
    },
    hint: "`code` is immutable — lines already tagged with it would otherwise change meaning.",
  },

  // ---------------------------------------------------------------- reports
  {
    method: "GET", path: `${E}/reports/trial-balance`, op: "trialBalance", kind: "query", scope: "read",
    group: "Reports", summary: "Trial balance as of a date. Proves the ledger balances.",
    params: {
      as_of: "YYYY-MM-DD. Defaults to the end of `period`, or today.",
      period: 'Period expression, e.g. "2025-Q1" — its end date is used.',
      from: "Start date, YYYY-MM-DD.",
      to: "End date, YYYY-MM-DD.",
      include_zero: "true to keep accounts with no movement.",
    },
  },
  {
    method: "GET", path: `${E}/reports/income-statement`, op: "incomeStatement", kind: "query", scope: "read",
    group: "Reports", summary: "P&L for a period, grouped and subtotalled.",
    params: {
      period: 'Period expression, e.g. "2025-Q1".',
      from: "Start date, YYYY-MM-DD.",
      to: "End date, YYYY-MM-DD.",
      dimension: 'Slice by dimension, e.g. "cost_center:eng".',
      include_zero: "true to keep accounts with no movement.",
    },
  },
  {
    method: "GET", path: `${E}/reports/balance-sheet`, op: "balanceSheet", kind: "query", scope: "read",
    group: "Reports", summary: "Balance sheet as of a date, including the unclosed result for the period.",
    params: {
      as_of: "YYYY-MM-DD. Defaults to the end of `period`, or today.",
      period: 'Period expression, e.g. "2025-Q1" — its end date is used.',
      from: "Start date, YYYY-MM-DD.",
      to: "End date, YYYY-MM-DD.",
      include_zero: "true to keep accounts with no movement.",
    },
  },
  {
    method: "GET", path: `${E}/reports/cash-flow`, op: "cashFlow", kind: "query", scope: "read",
    group: "Reports", summary: "Cash flow by activity, direct method.",
    params: {
      period: 'Period expression, e.g. "2025-Q1".',
      from: "Start date, YYYY-MM-DD.",
      to: "End date, YYYY-MM-DD.",
    },
  },
  {
    method: "GET", path: `${E}/reports/general-ledger`, op: "generalLedger", kind: "query", scope: "read",
    group: "Reports", summary: "Every posting in a period, with a running balance when filtered to one account.",
    params: {
      account: "Drill into one account.",
      party: "Filter to one customer or vendor.",
      dimension: 'Slice by dimension: "cost_center:eng". Use "cost_center:__unallocated" to find untagged lines.',
      period: 'Period expression, e.g. "2025-Q1".',
      from: "Start date, YYYY-MM-DD.",
      to: "End date, YYYY-MM-DD.",
    },
  },
  {
    method: "GET", path: `${E}/reports/dimension-pnl`, op: "dimensionProfitAndLoss", kind: "query", scope: "read",
    group: "Reports",
    summary: "P&L broken down by a reporting axis, with an Unallocated column that makes it reconcile to the entity result.",
    params: {
      axis: "Which dimension to break down by. Required.",
      period: 'Period expression, e.g. "2025-Q1".',
      from: "Start date, YYYY-MM-DD.",
      to: "End date, YYYY-MM-DD.",
      dimension: "Optionally narrow to a slice first, e.g. project:atlas.",
      include_zero: "true to keep accounts with no movement.",
    },
    hint: "Column totals always sum to the plain income statement for the same period — untagged movement is shown, never dropped.",
  },
  {
    method: "GET", path: `${E}/reports/ar-aging`, op: "arAging", kind: "query", scope: "read",
    group: "Reports", summary: "Receivables aged by customer.",
    params: {
      as_of: "YYYY-MM-DD. Defaults to today.",
    },
  },
  {
    method: "GET", path: `${E}/reports/ap-aging`, op: "apAging", kind: "query", scope: "read",
    group: "Reports", summary: "Payables aged by vendor.",
    params: {
      as_of: "YYYY-MM-DD. Defaults to today.",
    },
  },

  // -------------------------------------------------------------------- tax
  {
    method: "GET", path: `${E}/tax/periods`, op: "listTaxPeriods", kind: "query", scope: "read",
    group: "Tax", summary: "Filing periods and which are outstanding.",
  },
  {
    method: "GET", path: `${E}/tax/returns/:periodKey`, op: "getTaxReturn", kind: "query", scope: "read",
    group: "Tax",
    summary: "The tax return for a period, laid out in the jurisdiction's own boxes.",
    params: {
      period: "Overrides the period in the path. Rarely needed.",
    },
    hint: "US: sales & use tax summary. CH: MWST-Abrechnung with numbered ESTV boxes.",
  },
  {
    method: "POST", path: `${E}/tax/returns/:periodKey/file`, op: "fileTaxReturn", kind: "mutation", scope: "write",
    group: "Tax",
    summary: "Freeze and file the return. Optionally posts the settlement entry.",
    body: {
      reference: "Authority's confirmation reference.",
      note: "Anything worth keeping with the frozen figures.",
      post_settlement: "true to clear the tax accounts to a settlement liability.",
      settlement_date: "Date for that settlement entry; defaults to the end of the period.",
    },
  },
  {
    method: "GET", path: `${E}/tax/filings`, op: "listTaxFilings", kind: "query", scope: "read",
    group: "Tax", summary: "Returns already filed, with their frozen figures.",
  },

  // ---------------------------------------------------------------- periods
  {
    method: "GET", path: `${E}/periods`, op: "listPeriods", kind: "query", scope: "read",
    group: "Close", summary: "Closed accounting periods.",
  },
  {
    method: "POST", path: `${E}/periods/:periodKey/close`, op: "closePeriod", kind: "mutation", scope: "write",
    group: "Close", summary: "Lock a month. Refuses if bank lines in it are unclassified.",
    body: {
      note: "Why, or what was reviewed. Kept with the closed period.",
      force: "true to close anyway when bank lines are still unclassified — only when they are genuinely out of scope.",
    },
  },
  {
    method: "POST", path: `${E}/periods/:periodKey/reopen`, op: "reopenPeriod", kind: "mutation", scope: "admin",
    group: "Close", summary: "Unlock a closed month. Warns if a return covering it was filed.",
    body: { reason: "Why it is being reopened. Required reading on the audit trail." },
  },

  // --------------------------------------------------------------- fx & docs
  {
    method: "GET", path: `${E}/fx-rates`, op: "listFxRates", kind: "query", scope: "read",
    group: "Multi-currency", summary: "Exchange rates on file.",
    params: {
      base: "Filter to one base currency.",
      quote: "Filter to one quote currency.",
      period: 'Period expression, e.g. "2025-Q1".',
      from: "Dated on/after.",
      to: "Dated on/before.",
      ...PAGE,
    },
  },
  {
    method: "POST", path: `${E}/fx-rates`, op: "createFxRates", kind: "mutation", scope: "write",
    group: "Multi-currency",
    summary: "Record exchange rates. Postings use the latest rate on or before their date.",
    body: {
      date: "YYYY-MM-DD.",
      base: "From currency.",
      quote: "To currency; defaults to the functional one.",
      rate: "Rate × 100000000, as an integer.",
      source: "Where the rate came from — the ECB fixing, the bank, the customs assessment.",
      rates: "Or an array of the above.",
    },
  },
  {
    method: "GET", path: `${E}/documents`, op: "listDocuments", kind: "query", scope: "read",
    group: "Evidence", summary: "Evidence held for this entity.",
    params: {
      linked_type: "invoice | bill | credit_note | payment | expense | journal_entry | bank_transaction.",
      linked_id: "Only documents attached to this transaction.",
      kind: "Your own classification, e.g. receipt, statement.",
      has_content: "true for files stored here, false for pointers to files kept elsewhere.",
      include_deleted: "true to include soft-deleted documents.",
      search: "Match the filename.",
      ...PAGE,
    },
  },
  {
    method: "POST", path: `${E}/documents/upload`, op: "createDocument", kind: "mutation", scope: "write",
    binary: "upload",
    group: "Evidence",
    summary: "Upload a PDF or image and store it against a transaction.",
    params: {
      name: "Filename. Required when sending raw bytes.",
      linked_type: "What it evidences.",
      linked_id: "Which one.",
      kind: "Your own classification.",
      external_id: "Your id — makes a retried upload idempotent.",
    },
    body: {
      name: "Filename as it should read.",
      mime_type: "Content type, e.g. application/pdf.",
      size: "Byte length, if you know it.",
      kind: "invoice | bill | receipt | statement | contract | other.",
      notes: "Anything worth knowing about this evidence.",
      linked_type: "What it evidences: invoice, bill, payment, expense, journal_entry, bank_transaction.",
      linked_id: "The id of that thing.",
      external_id: "Your id — makes a retried upload idempotent.",
      storage_id: "An already-stored blob, instead of sending bytes.",
      content_base64: "Base64 file content, with `name` and `mime_type` alongside — the JSON route for a tool-calling agent that cannot set a binary body.",
    },
    hint:
      "curl -X POST '.../documents/upload?name=bill.pdf&linked_type=bill&linked_id=bill_x' " +
      "-H 'Content-Type: application/pdf' --data-binary @bill.pdf",
  },
  {
    method: "POST", path: `${E}/documents`, op: "createDocument", kind: "mutation", scope: "write",
    group: "Evidence",
    summary: "Register a document held elsewhere, by reference, with no file content.",
    body: {
      name: "Filename.",
      external_id: "Where it actually lives — the id in the system that holds the bytes.",
      mime_type: "Content type, if known.",
      size: "Byte length, if known.",
      kind: "invoice | bill | receipt | statement | contract | other.",
      notes: "Anything worth knowing about it.",
      linked_type: "What it evidences.",
      linked_id: "Which one.",
      storage_id: "An already-stored blob, if there is one.",
      content_base64: "Sending content here makes it a real upload rather than a pointer.",
    },
    hint: "`has_content` on the response tells a pointer apart from a stored file.",
  },
  {
    method: "GET", path: `${E}/documents/:documentId`, op: "getDocument", kind: "query", scope: "read",
    group: "Evidence", summary: "One document's metadata.",
  },
  {
    method: "GET", path: `${E}/documents/:documentId/content`, op: "getDocumentContent", kind: "query", scope: "read",
    binary: "download",
    group: "Evidence", summary: "Download the file itself.",
  },
  {
    method: "PATCH", path: `${E}/documents/:documentId`, op: "updateDocument", kind: "mutation", scope: "write",
    group: "Evidence", summary: "Rename a document, annotate it, or attach it to a different transaction.",
    body: {
      name: "Filename as it should read.",
      notes: "Anything worth knowing about this evidence.",
      kind: "invoice | bill | receipt | statement | contract | other.",
      linked_type: "What it belongs to: invoice, bill, payment, expense, journal_entry, bank_transaction.",
      linked_id: "The id of that thing.",
      external_id: "Your id.",
    },
  },
  {
    method: "DELETE", path: `${E}/documents/:documentId`, op: "deleteDocument", kind: "mutation", scope: "write",
    group: "Evidence",
    summary: "Delete a document. Soft by default — the file and the audit trail are kept.",
    params: { purge: "true to destroy the file content as well. Requires the admin scope." },
  },
  {
    method: "GET", path: `${E}/audit-log`, op: "listAuditLog", kind: "query", scope: "read",
    group: "Evidence", summary: "Every change made to these books, and by which key.",
    params: {
      action: "Filter to one action, e.g. account.create.",
      resource_id: "Filter to one resource.",
      ...PAGE,
    },
  },

  // ------------------------------------------------------------ credentials
  {
    method: "GET", path: `${E}/credentials`, op: "listCredentials", kind: "query", scope: "read",
    group: "Credentials",
    summary: "Tokens held for other systems on this entity's behalf — which exist, never their values.",
    params: {
      provider: "Filter to one provider slug, e.g. bexio.",
      ...PAGE,
    },
    hint:
      "Enough to answer \"is bexio connected\" with a read-only key. The secret itself comes from " +
      "GET .../credentials/{credential}/secret and needs `admin`.",
  },
  {
    method: "POST", path: `${E}/credentials`, op: "createCredential", kind: "mutation", scope: "admin",
    group: "Credentials",
    summary: "Store a token for another system — a bexio API key, a payroll login — against this entity.",
    body: {
      provider: 'Lowercase slug of the system: "bexio", "abacus". Free-form; the ledger takes no view on who they are.',
      secret: "The token, exactly as issued. Stored as given, trimmed of surrounding whitespace.",
      name: "What it is, for whoever reads the list. Defaults to the provider.",
      metadata: "{key: value} of non-secret facts — the bexio company id, the scopes it was issued with.",
      external_id: "Your id; makes storing it idempotent.",
      replace: "true to rotate: deletes the existing credential for this provider rather than keeping two.",
    },
    hint:
      "Nothing in this API ever calls the provider. It stores the string and hands it back to an admin " +
      "key; the integration belongs to whatever is driving these books. One credential per provider — a " +
      "second is a conflict unless you send `replace`.",
  },
  {
    // A GET that runs as a MUTATION, and the only one. Reading a secret stamps
    // `last_used_at` and writes an audit row naming the key that did it, which
    // is exactly the record you want to have afterwards. POST would have been
    // the honest method for a write and a lie about what happened: 201 Created,
    // for something that created nothing.
    method: "GET", path: `${E}/credentials/:credentialId/secret`, op: "revealCredential", kind: "mutation", scope: "admin",
    group: "Credentials",
    summary: "The token itself. Requires an admin key, and every call is written to the audit log.",
    hint:
      "`read` and `write` keys cannot reach this — deliberately, since those are the keys that get handed " +
      "to people and agents for day-to-day bookkeeping. Check the audit log for `credential.reveal` to see " +
      "who has read one.",
  },
  {
    method: "DELETE", path: `${E}/credentials/:credentialId`, op: "deleteCredential", kind: "mutation", scope: "admin",
    group: "Credentials",
    summary: "Forget a token. Hard delete — the secret is gone, the audit trail keeps that it existed.",
  },

  // --------------------------------------------------------- agent context
  {
    method: "GET", path: `${E}/status`, op: "getStatus", kind: "query", scope: "read",
    group: "Agent context",
    summary: "The carry-over briefing plus every open thread. Read this first.",
    hint:
      "One call answers both halves of 'where does this stand': the prose somebody wrote, and what is " +
      "still open. `counts.waiting_on_firm` is YOUR queue — threads the client has already answered.",
  },
  {
    method: "PUT", path: `${E}/status`, op: "updateStatus", kind: "mutation", scope: "write",
    group: "Agent context",
    summary: "Write the carry-over summary — prose for the next session, not for the client.",
    body: {
      summary: "Where the work stands, what is blocked, what the next session should do first.",
    },
    hint:
      "Call this at the end of every session, even when nothing was blocked. Anything you need FROM " +
      "the client is a thread, not a line in here.",
  },

  // --------------------------------------------------------------- threads
  {
    method: "GET", path: `${E}/threads`, op: "listThreads", kind: "query", scope: "read",
    group: "Threads",
    summary: "Conversations with the client, one per topic.",
    params: {
      status: "open (default) | resolved | all.",
      waiting_on: "client | firm — whose move it is. `firm` is your own queue.",
      category: "Your own classification, e.g. document, answer, approval.",
      search: "Match the subject or the last message.",
      ...PAGE,
    },
  },
  {
    method: "POST", path: `${E}/threads`, op: "createThread", kind: "mutation", scope: "write",
    group: "Threads",
    summary: "Open a conversation. Write ONE message covering everything you need — like an email.",
    body: {
      subject: "One line naming what this is about. Shown as the thread's title.",
      body:
        "The message. Put EVERYTHING you need from them in it — as many asks as you have, written " +
        "out properly. This is the whole point: they read one message and answer once.",
      author: 'client | firm. Defaults to "firm". A claim by the caller; this API has no user model.',
      author_name: "Who to show as the sender. Defaults to the API key's name when the firm writes.",
      documents: "[document_id] — files that came with this message. Uploaded beforehand.",
      waiting_on: "client | firm. Defaults to the side that did NOT write it.",
      category: "document | answer | approval | payment, or your own word.",
      priority: "low | normal | high.",
      due_date: "YYYY-MM-DD — when this needs answering by.",
      related_type: "What in the books is stuck on this: invoice, bill, payment, expense, journal_entry, bank_transaction.",
      related_id: "The id of that thing.",
      separate_topic:
        "true to open a thread even though one is already waiting on the client. Only for something " +
        "that genuinely runs on its own track.",
    },
    hint:
      "FEW THREADS, BIG MESSAGES. Four asks belong in one message, not four threads — four threads is " +
      "four things for the client to track and four places to reply. Opening a second thread while one " +
      "is still waiting on them is REFUSED, with the id of the one to post into instead.",
  },
  {
    method: "GET", path: `${E}/threads/:threadId`, op: "getThread", kind: "query", scope: "read",
    group: "Threads",
    summary: "One thread with every message in it, oldest first.",
  },
  {
    method: "POST", path: `${E}/threads/:threadId/messages`, op: "postThreadMessage", kind: "mutation", scope: "write",
    group: "Threads",
    summary: "Say something in a thread. Hands it to the other side unless you say otherwise.",
    body: {
      body: "The message.",
      author: 'client | firm. Defaults to "firm".',
      author_name: "Who to show as the sender.",
      documents: "[document_id] — files that came with this message.",
      waiting_on: 'client | firm. Defaults to the other side. Set it to your own side for "let me check and come back".',
      resolve: "true to close the thread with this message, for the reply that ends it.",
      resolution_note: "How it ended, when resolving. Optional — the message usually says it.",
    },
    hint: "Messages are append-only: no edit, no delete. Posting into a resolved thread reopens it.",
  },
  {
    method: "PATCH", path: `${E}/threads/:threadId`, op: "updateThread", kind: "mutation", scope: "write",
    group: "Threads",
    summary: "Close a thread, rename it, or point it at the entry it is about — without saying anything.",
    body: {
      status: "open | resolved.",
      resolution_note: "How it ended.",
      subject: "Rename the topic.",
      category: "document | answer | approval | payment, or your own word.",
      priority: "low | normal | high.",
      due_date: "YYYY-MM-DD, or null to clear.",
      related_type: "invoice | bill | payment | expense | journal_entry | bank_transaction.",
      related_id: "The id of that thing.",
      waiting_on: "client | firm.",
    },
    hint: "To close it AND say why in the same breath, POST the message with `resolve: true` instead.",
  },
  // -------------------------------------------------------------- sessions
  //
  // The record of agent work on these books. Ledger stores it and runs nothing:
  // the agent is on another host, reached by whoever opens the session with a
  // credential this deployment never holds. That is why the answer arrives by
  // PATCH rather than as the response to the POST — see ops/sessions.ts.
  {
    method: "GET", path: `${E}/sessions`, op: "listAgentSessions", kind: "query", scope: "read",
    group: "Agent context",
    summary: "Sessions of agent work on these books, newest first.",
    params: {
      status: "running | completed | failed | expired | all (default).",
      search: "Match the title, the prompt or the answer.",
      ...PAGE,
    },
    hint:
      "`/status` is the summary a session leaves for the next one; this is the sessions themselves. " +
      "Read it when you need what was actually asked rather than somebody's compression of it.",
  },
  {
    method: "POST", path: `${E}/sessions`, op: "openAgentSession", kind: "mutation", scope: "write",
    group: "Agent context",
    summary: "Record that a session was opened, and what it was asked. Starts nothing.",
    body: {
      prompt: "What the agent was asked. Kept verbatim.",
      title: "One line for a list. Defaults to the first 80 characters of the prompt.",
      documents:
        "[document_id] — evidence handed to this session, uploaded beforehand. Recorded, not claimed: " +
        "`linked_type`/`linked_id` stay free for the entry the file eventually proves.",
      agent_chat_id: "The conversation's id on the agent host, if you have it already.",
      agent_run_id: "The turn's id on the agent host, if you have it already.",
    },
    hint:
      "Call this BEFORE reaching the agent, not after: a session recorded first survives a run that " +
      "fails or a caller that crashes, and those are the ones somebody will want to look at. " +
      "PATCH the answer in when it comes back.",
  },
  {
    method: "GET", path: `${E}/sessions/:sessionId`, op: "getAgentSession", kind: "query", scope: "read",
    group: "Agent context",
    summary: "One session in full: the prompt, the answer, and every turn in between.",
  },
  {
    method: "POST", path: `${E}/sessions/:sessionId/messages`, op: "askAgentSession", kind: "mutation", scope: "write",
    group: "Agent context",
    summary: "Ask the same session something else. Records the question; starts nothing.",
    body: {
      prompt: "The next question. Appended to the transcript verbatim.",
      documents:
        "[document_id] — evidence for THIS turn, uploaded beforehand. Added to the session's " +
        "`documents` and left outstanding in `pending_documents` beside the question.",
    },
    hint:
      "One at a time: a session still `running` refuses this, and so does one that expired. The " +
      "question lands in `pending_prompt` for whoever drives the agent host to pick up — the same " +
      "two-step as opening a session, for the same reason.",
  },
  {
    method: "PATCH", path: `${E}/sessions/:sessionId`, op: "recordAgentSession", kind: "mutation", scope: "write",
    group: "Agent context",
    summary: "Record how a session went — the answer, the transcript, or just that it ended.",
    body: {
      status: "running | completed | failed | expired.",
      answer: "The agent's answer, as prose.",
      error: "Why it ended badly, in the agent host's words.",
      transcript:
        "[{ role, text, at, is_error, kind, tool_name, tool_use_id, duration_ms }] — every turn, " +
        "oldest first. `kind` is text | tool_use | tool_result | thinking | span, and absent " +
        "means text, so a caller sending only prose sends what it always did. The tool rows are " +
        "what the agent DID between the things it said; `tool_use_id` pairs a call to its result.",
      agent_chat_id: "The conversation's id on the agent host.",
      agent_run_id: "The turn's id on the agent host.",
      cost_usd: "What the run cost, if the agent host said. Records nothing in the books.",
      pending_prompt: "`null` once you have put the outstanding question to the agent host.",
      pending_documents:
        "`null` once you have given the agent host this turn's files. They stay listed in " +
        "`documents` — what is cleared is \"still to deliver\", not \"was ever attached\".",
    },
    hint:
      "Send only what you have learned since last time; every field is optional. A session ends " +
      "ONCE — a late poll cannot walk a finished session back to running, so this is safe to retry.",
  },
  {
    method: "GET", path: `${E}/entity-doc`, op: "getEntityDoc", kind: "query", scope: "read",
    group: "Agent context",
    summary: "entity.md — durable narrative context and learnings about this company.",
  },
  {
    method: "PUT", path: `${E}/entity-doc`, op: "updateEntityDoc", kind: "mutation", scope: "write",
    group: "Agent context",
    summary: "Write entity.md. Replace it, append to it, or append under a heading.",
    body: {
      content: "Full replacement.",
      append: "Text to add instead.",
      section: 'Heading to append under, e.g. "Learnings". Created if absent.',
      change_note: "What changed and why. Kept with the version.",
      expected_version: "Optimistic lock for full replacement.",
    },
  },
  {
    method: "GET", path: `${E}/entity-doc/versions`, op: "listEntityDocVersions", kind: "query", scope: "read",
    group: "Agent context", summary: "Every prior version of entity.md.",
    params: {
      include_content: "true to return the full text of each version.",
    },
  },

  // ------------------------------------------------------------- payroll module
  // Defined in `convex/payroll/routes.ts`. Deleting this line and the import
  // above removes the whole group from the API and from `GET /v1/discover`.
  ...PAYROLL_ROUTES,
];

/** Accepted everywhere, so no route has to declare them. */
const AMBIENT_PARAMS = ["dry_run"];

/** The query parameters a route will accept — its own, plus the ambient ones.
 *
 *  This is the same list `/v1/discover` publishes, which is the point: the
 *  route table is what makes a parameter real, so a parameter that works but
 *  is undocumented cannot exist, and neither can the reverse. */
export function acceptedQueryParams(route: Route): string[] {
  return [...Object.keys(route.params ?? {}), ...AMBIENT_PARAMS];
}

export type MatchedRoute = { route: Route; params: Record<string, string> };

export function matchRoute(method: string, pathname: string): MatchedRoute | null | "method_mismatch" {
  const segments = pathname.replace(/\/+$/, "").split("/").filter(Boolean);
  let pathMatched = false;

  for (const route of ROUTES) {
    const pattern = route.path.split("/").filter(Boolean);
    if (pattern.length !== segments.length) continue;

    const params: Record<string, string> = {};
    let ok = true;
    for (let i = 0; i < pattern.length; i++) {
      if (pattern[i].startsWith(":")) {
        params[pattern[i].slice(1)] = decodeURIComponent(segments[i]);
      } else if (pattern[i] !== segments[i]) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    pathMatched = true;
    if (route.method === method) return { route, params };
  }

  return pathMatched ? "method_mismatch" : null;
}

export function allowedMethods(pathname: string): string[] {
  const segments = pathname.replace(/\/+$/, "").split("/").filter(Boolean);
  const out = new Set<string>();
  for (const route of ROUTES) {
    const pattern = route.path.split("/").filter(Boolean);
    if (pattern.length !== segments.length) continue;
    let ok = true;
    for (let i = 0; i < pattern.length; i++) {
      if (!pattern[i].startsWith(":") && pattern[i] !== segments[i]) {
        ok = false;
        break;
      }
    }
    if (ok) out.add(route.method);
  }
  return [...out];
}

/** Nearest routes by path shape, for a 404 that helps rather than sulks. */
export function suggestRoutes(pathname: string, limit = 5): Route[] {
  const target = pathname.replace(/\/+$/, "");
  return [...ROUTES]
    .map((r) => ({ r, d: similarity(target, r.path) }))
    .sort((a, b) => b.d - a.d)
    .slice(0, limit)
    .map((x) => x.r);
}

// Set overlap alone ranks badly here: every entity-scoped route shares "v1" and
// "entities" with every other, so a typo in the last segment ties with dozens of
// unrelated routes. Score the shared leading path first — that is what actually
// narrows a route — then break ties on how close the final segment is.
function similarity(actual: string, pattern: string): number {
  const a = actual.split("/").filter(Boolean);
  const b = pattern.split("/").filter(Boolean);

  let prefix = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (b[i].startsWith(":") || a[i] === b[i]) prefix++;
    else break;
  }

  const lengthPenalty = Math.abs(a.length - b.length) * 2;
  const tail = closeness(a[a.length - 1] ?? "", b[b.length - 1] ?? "");
  return prefix * 10 - lengthPenalty + tail * 5;
}

/** 1.0 for identical, falling to 0 as the edit distance approaches the length. */
function closeness(a: string, b: string): number {
  if (b.startsWith(":")) return 0.5;
  if (a === b) return 1;
  const max = Math.max(a.length, b.length);
  if (max === 0) return 1;
  return Math.max(0, 1 - editDistance(a, b) / max);
}

function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}
