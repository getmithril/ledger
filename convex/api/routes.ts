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
    summary: "Liveness and deployment region.",
  },
  {
    method: "POST", path: "/v1/bootstrap", op: "bootstrapOrganization", kind: "mutation", public: true, scope: "none",
    group: "Discovery",
    summary: "Create an organization and its first API key. The only unauthenticated write.",
    body: { name: "Organization name.", key_name: "Optional label for the key." },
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
    body: { name: "Label.", scopes: 'Array of "read", "write", "admin".' },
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
      jurisdiction: 'Country pack: "US" or "CH".',
      subdivision: "State (US) or canton (CH) — drives sales tax.",
      functional_currency: "ISO 4217; defaults to the jurisdiction's.",
      accounting_basis: '"accrual" (default) or "cash".',
      tax_id: "EIN or UID; format-validated per jurisdiction.",
      tax_filing_frequency: "monthly | quarterly | semiannual | annual.",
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
    body: { code: "Account number.", name: "Account name.", type: "asset|liability|equity|income|expense.", role: "Optional neutral role." },
  },
  {
    method: "GET", path: `${E}/accounts/:accountRef`, op: "getAccount", kind: "query", scope: "read",
    group: "Chart of accounts",
    summary: "One account. Accepts its id, code, name, or role:<role>.",
  },
  {
    method: "PATCH", path: `${E}/accounts/:accountRef`, op: "updateAccount", kind: "mutation", scope: "write",
    group: "Chart of accounts", summary: "Rename, re-role, or archive an account.",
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
    body: { code: "Short code.", name: "Description.", rate_ppm: "Parts per million: 8.1% is 81000, 8.625% is 86250.", rate_bp: "Basis points, still accepted where the rate has at most two decimals: 8.1% is 810.", kind: "vat|sales_tax|zero_rated|exempt|reverse_charge|out_of_scope.", applies_to: "sales|purchases|both." },
  },
  {
    method: "PATCH", path: `${E}/tax-codes/:taxCodeRef`, op: "updateTaxCode", kind: "mutation", scope: "write",
    group: "Chart of accounts", summary: "Change a tax code. Already-posted entries keep their original rate.",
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
    body: { name: "Legal or trading name.", kind: "customer|vendor|both|employee.", external_id: "Your id; makes this idempotent." },
  },
  {
    method: "GET", path: `${E}/parties/:partyRef`, op: "getParty", kind: "query", scope: "read",
    group: "Customers & vendors", summary: "One party, by id or exact name.",
  },
  {
    method: "PATCH", path: `${E}/parties/:partyRef`, op: "updateParty", kind: "mutation", scope: "write",
    group: "Customers & vendors", summary: "Update a party.",
  },

  // --------------------------------------------------------------- invoices
  {
    method: "GET", path: `${E}/invoices`, op: "listInvoices", kind: "query", scope: "read",
    group: "Sales", summary: "Sales invoices.",
    params: {
      status: "Comma-separated: draft,open,partially_paid,paid,void.",
      party: "Filter by customer.",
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
  },
  {
    method: "POST", path: `${E}/invoices/:docId/void`, op: "voidInvoice", kind: "mutation", scope: "write",
    group: "Sales", summary: "Void an unpaid invoice and reverse its entry.",
    hint: "A paid invoice cannot be voided — issue a credit note instead.",
  },

  // ------------------------------------------------------------------ bills
  {
    method: "GET", path: `${E}/bills`, op: "listBills", kind: "query", scope: "read",
    group: "Purchases", summary: "Purchase bills.",
    params: {
      status: "Comma-separated.",
      party: "Filter by vendor.",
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
  },
  {
    method: "POST", path: `${E}/bills/:docId/void`, op: "voidBill", kind: "mutation", scope: "write",
    group: "Purchases", summary: "Void an unpaid bill and reverse its entry.",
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
      party: "Who is being credited.",
      lines: "Same shape as an invoice line; state amounts positive.",
      apply_to: "[{invoice, amount}] to apply it immediately.",
    },
  },
  {
    method: "GET", path: `${E}/credit-notes/:creditNoteId`, op: "getCreditNote", kind: "query", scope: "read",
    group: "Sales", summary: "One credit note.",
  },
  {
    method: "POST", path: `${E}/credit-notes/:creditNoteId/apply`, op: "applyCreditNote", kind: "mutation", scope: "write",
    group: "Sales", summary: "Apply an open credit note to one or more documents.",
  },

  // --------------------------------------------------------------- payments
  {
    method: "GET", path: `${E}/payments`, op: "listPayments", kind: "query", scope: "read",
    group: "Money", summary: "Payments in and out.",
    params: {
      direction: "received | made.",
      party: "Filter by party.",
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
      amount: "Minor units, positive.",
      account: 'Cash/bank account — id, code, or "role:bank".',
      allocations: "[{invoice|bill, amount}] — what it settles.",
      auto_apply: '"oldest_first" to allocate automatically across that party\'s open documents.',
    },
  },
  {
    method: "GET", path: `${E}/payments/:paymentId`, op: "getPayment", kind: "query", scope: "read",
    group: "Money", summary: "One payment.",
  },
  {
    method: "POST", path: `${E}/payments/:paymentId/void`, op: "voidPayment", kind: "mutation", scope: "write",
    group: "Money", summary: "Void a payment, reverse the entry, and reopen what it settled.",
  },

  // --------------------------------------------------------------- expenses
  {
    method: "GET", path: `${E}/expenses`, op: "listExpenses", kind: "query", scope: "read",
    group: "Money", summary: "Direct spend with no bill behind it.",
    params: {
      status: "Comma-separated.",
      from: "Spent on/after.",
      to: "Spent on/before.",
      ...PAGE,
    },
  },
  {
    method: "POST", path: `${E}/expenses`, op: "createExpense", kind: "mutation", scope: "write",
    group: "Money",
    summary: "Record a card or cash purchase — bill and payment in one document.",
    body: { paid_from: "The account the money left.", lines: "[{account, amount, tax_code}].", vendor: "Optional." },
  },
  {
    method: "GET", path: `${E}/expenses/:expenseId`, op: "getExpense", kind: "query", scope: "read",
    group: "Money", summary: "One expense.",
  },
  {
    method: "POST", path: `${E}/expenses/:expenseId/void`, op: "voidExpense", kind: "mutation", scope: "write",
    group: "Money", summary: "Void an expense and reverse its entry.",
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
      lines: "[{account, amount}] with signed amounts (positive debits), or [{account, debit}] / [{account, credit}].",
      memo: "Why this entry exists.",
    },
    hint: "Debits must equal credits in the functional currency.",
  },
  {
    method: "GET", path: `${E}/journal-entries/:journalEntryId`, op: "getJournalEntry", kind: "query", scope: "read",
    group: "Ledger", summary: "One entry with all its lines.",
  },
  {
    method: "POST", path: `${E}/journal-entries/:journalEntryId/void`, op: "voidJournalEntry", kind: "mutation", scope: "write",
    group: "Ledger", summary: "Reverse a manual entry. Nothing is ever deleted.",
  },

  // ------------------------------------------------------------------- bank
  {
    method: "GET", path: `${E}/bank-accounts`, op: "listBankAccounts", kind: "query", scope: "read",
    group: "Bank", summary: "Bank and card accounts.",
  },
  {
    method: "POST", path: `${E}/bank-accounts`, op: "createBankAccount", kind: "mutation", scope: "write",
    group: "Bank", summary: "Register a bank account against a GL account.",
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
    body: { invoice: "Invoice this settles, when money came in.", bill: "Bill this settles, when money went out.", amount: "Part-settlement, in the document's own currency. Defaults to the whole line." },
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
    body: { account: "Where it belongs.", splits: "[{account, amount}] for more than one.", tax_code: "Statement amounts are gross; tax is extracted." },
  },
  {
    method: "POST", path: `${E}/reconciliations`, op: "reconcileBankAccount", kind: "mutation", scope: "write",
    group: "Bank", summary: "Check the ledger against a statement balance on a date.",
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
      values: "[{code, name, owner}] — create them here rather than one by one.",
      allow_ad_hoc_values: "true to let lines invent values. Off by default, so a typo is rejected rather than becoming a new cost centre.",
    },
  },
  {
    method: "PATCH", path: `${E}/dimensions/:axisRef`, op: "updateDimensionAxis", kind: "mutation", scope: "write",
    group: "Dimensions", summary: "Rename an axis, or archive it.",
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
    body: { code: "Code used on journal lines.", name: "Human name.", owner: "Who answers for this cost centre or project." },
  },
  {
    method: "PATCH", path: `${E}/dimensions/:axisRef/values/:valueRef`, op: "updateDimensionValue", kind: "mutation", scope: "write",
    group: "Dimensions", summary: "Rename a value, reassign its owner, or archive it.",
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
    body: { reference: "Authority's confirmation reference.", post_settlement: "true to clear the tax accounts to a settlement liability." },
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
  },
  {
    method: "POST", path: `${E}/periods/:periodKey/reopen`, op: "reopenPeriod", kind: "mutation", scope: "admin",
    group: "Close", summary: "Unlock a closed month. Warns if a return covering it was filed.",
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
    body: { date: "YYYY-MM-DD.", base: "From currency.", quote: "To currency; defaults to the functional one.", rate: "Rate × 100000000, as an integer.", rates: "Or an array of the above." },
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
      content_base64: "Base64 file content, with `name` and `mime_type` alongside — the JSON route.",
      note: "Or send raw bytes as the body with Content-Type set and metadata in the query string.",
    },
    hint:
      "curl -X POST '.../documents/upload?name=bill.pdf&linked_type=bill&linked_id=bill_x' " +
      "-H 'Content-Type: application/pdf' --data-binary @bill.pdf",
  },
  {
    method: "POST", path: `${E}/documents`, op: "createDocument", kind: "mutation", scope: "write",
    group: "Evidence",
    summary: "Register a document held elsewhere, by reference, with no file content.",
    body: { name: "Filename.", external_id: "Where it actually lives.", linked_type: "What it evidences.", linked_id: "Which one." },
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

  // --------------------------------------------------------- agent context
  {
    method: "GET", path: `${E}/status`, op: "getStatus", kind: "query", scope: "read",
    group: "Agent context",
    summary: "The carry-over briefing and everything the client still owes you.",
    hint: "Read this before doing any work on an entity.",
    params: { include_resolved: "true to include closed to-dos." },
  },
  {
    method: "PUT", path: `${E}/status`, op: "updateStatus", kind: "mutation", scope: "write",
    group: "Agent context",
    summary: "Write the carry-over summary and open/resolve client to-dos, in one call.",
    body: {
      summary: "Where the work stands, what is blocked, what the next session should do first.",
      todos: '[{description}] to open, [{id, status:"resolved"}] to close. Client-facing asks only.',
      resolve: "[todo_id] shorthand.",
      replace_todos: "true to cancel open to-dos not listed. Off by default.",
    },
    hint: "Call this at the end of every session, even when nothing was blocked.",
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
