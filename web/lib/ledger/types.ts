// The wire shapes, as `GET /v1/discover` describes them.
//
// HAND-WRITTEN, and deliberately not imported from the Ledger repo. This app is
// a CONSUMER of a public HTTP API — the same position a third-party integrator
// is in — and a type import across the two would be a compile-time coupling
// that makes the API's real contract impossible to see. It also makes this
// directory liftable into its own repository with no code change at all.
//
// The rule that keeps this file honest: every type below must be derivable from
// a response you can `curl`. Nothing here may describe a Ledger internal.
//
// Field names are snake_case because that is what the API returns; the
// conversion to the app's own vocabulary happens at the component, not here.
// Optional means "the API may omit it" — Ledger drops undefined fields from its
// JSON rather than sending nulls, so `?` is the accurate modifier and a `| null`
// would be a lie for most of these.

/** An amount in MINOR UNITS. 1 234.56 USD is `123456`.
 *
 *  A branded alias rather than a bare `number`, so `format.money` cannot be
 *  handed a rate, a count or an already-divided figure by accident. The brand
 *  is erased at runtime — this is a comment the compiler enforces. */
export type Minor = number & { readonly __minor?: unique symbol };

/** `YYYY-MM-DD`. Never a `Date`: a date in a ledger is a calendar day in the
 *  entity's own reckoning, and putting it through a `Date` gives it a timezone
 *  it does not have — which is how a 1 January entry lands in December. */
export type Day = string;

// ---------------------------------------------------------------- envelopes

/** Every list endpoint answers in this shape. The cursor is opaque and only
 *  valid for the filters it was issued with. */
export type Page<T> = {
  data: T[];
  page: { count: number; has_more: boolean; next_cursor: string | null };
};

/** What a failure looks like. The `hint` is the part worth showing: Ledger
 *  writes it as an instruction ("Send `Authorization: Bearer lk_live_…`"),
 *  which is more use to a person than the code. */
export type ApiErrorBody = {
  code: string;
  message: string;
  hint?: string;
  field?: string;
  docs?: string;
  details?: Record<string, unknown>;
};

// ------------------------------------------------------------------ records

export type Entity = {
  id: string;
  object: "entity";
  name: string;
  legal_name?: string;
  jurisdiction: string;
  subdivision?: string;
  functional_currency: string;
  fiscal_year_end: string;
  accounting_basis: "accrual" | "cash";
  tax_id?: string;
  tax_registered: boolean;
  tax_filing_frequency: string;
  tax_scheme?: string;
  status: string;
  created_at: string;
};

export type Account = {
  id: string;
  object: "account";
  code: string;
  name: string;
  type: "asset" | "liability" | "equity" | "income" | "expense";
  subtype: string;
  role?: string;
  parent_code?: string;
  currency?: string;
  description?: string;
  default_tax_code?: string;
  is_active: boolean;
  system_locked?: boolean;
};

export type TaxCode = {
  id: string;
  object: "tax_code";
  code: string;
  name: string;
  /** Parts per million. 8.1% is `81000` — not basis points, because US combined
   *  sales-tax rates carry three decimals and 8.625% is not an integer in bp. */
  rate_ppm: number;
  rate_percent: number;
  kind: string;
  applies_to: string;
  reclaimable?: boolean;
  report_box?: string;
  subdivision?: string;
  note?: string;
  is_active: boolean;
};

export type Party = {
  id: string;
  object: "party";
  name: string;
  kind: "customer" | "vendor" | "both" | "employee";
  email?: string;
  phone?: string;
  tax_id?: string;
  currency?: string;
  payment_terms_days?: number;
  default_account_code?: string;
  notes?: string;
  is_active: boolean;
  created_at: string;
};

export type PartyRef = { id: string; name: string };

export type DocumentLine = {
  line_no: number;
  description?: string;
  account_code: string;
  quantity?: number;
  unit_amount?: Minor;
  net_amount: Minor;
  tax_code?: string;
  tax_rate_ppm?: number;
  tax_amount: Minor;
  gross_amount: Minor;
  dimensions?: Record<string, string>;
};

/** An invoice and a bill are the same document from two sides, so they share a
 *  type — the only real difference on the wire is that one names its party
 *  `customer` and the other `vendor`. Both are optional here and every reader
 *  writes `doc.customer ?? doc.vendor`, so no screen has to know which side of
 *  the trade it is looking at. */
export type TradeDocument = {
  id: string;
  object: "invoice" | "bill";
  number: string;
  customer?: PartyRef;
  vendor?: PartyRef;
  issue_date: Day;
  due_date: Day;
  currency: string;
  fx_rate?: number;
  lines: DocumentLine[];
  subtotal: Minor;
  tax_total: Minor;
  total: Minor;
  total_formatted: string;
  amount_paid: Minor;
  amount_credited: Minor;
  amount_due: Minor;
  status: "draft" | "open" | "partially_paid" | "paid" | "written_off" | "void";
  memo?: string;
  terms?: string;
  reference?: string;
  created_at: string;
  updated_at: string;
};

export type Payment = {
  id: string;
  object: "payment";
  /** `received` is money in, `made` is money out. Not `in`/`out` — that pair is
   *  the BANK transaction's vocabulary, and conflating the two is how a filter
   *  silently matches nothing. */
  direction: "received" | "made";
  party?: PartyRef;
  date: Day;
  currency: string;
  fx_rate?: number;
  amount: Minor;
  amount_formatted: string;
  account_code: string;
  allocations: { document_type: string; document_id: string; amount: Minor }[];
  unapplied_amount: Minor;
  method?: string;
  reference?: string;
  memo?: string;
  status: string;
  created_at: string;
};

export type Expense = {
  id: string;
  object: "expense";
  date: Day;
  vendor?: PartyRef;
  paid_from: string;
  currency: string;
  lines: DocumentLine[];
  subtotal: Minor;
  tax_total: Minor;
  total: Minor;
  total_formatted: string;
  memo?: string;
  reference?: string;
  status: string;
  created_at: string;
};

export type JournalLine = {
  line_no: number;
  account_code: string;
  account_role?: string;
  description?: string;
  amount: Minor;
  currency: string;
  base_amount: Minor;
  debit: Minor;
  credit: Minor;
  fx_rate?: number;
  tax_code?: string;
  party?: PartyRef;
  dimensions?: Record<string, string>;
};

export type JournalEntry = {
  id: string;
  object: "journal_entry";
  date: Day;
  period: string;
  memo?: string;
  status: "posted" | "void";
  source: { type: string; id?: string };
  currency: string;
  total: Minor;
  total_formatted: string;
  reversal_of?: string;
  reversed_by?: string;
  lines: JournalLine[];
  created_by?: string;
  created_at: string;
  posted_at?: string;
};

export type BankAccount = {
  id: string;
  object: "bank_account";
  name: string;
  account_code: string;
  currency: string;
  institution?: string;
  identifier?: string;
  opening_balance?: Minor;
  is_active: boolean;
};

export type BankTransaction = {
  id: string;
  object: "bank_transaction";
  bank_account_id: string;
  date: Day;
  amount: Minor;
  amount_formatted: string;
  currency: string;
  direction: "in" | "out";
  description?: string;
  counterparty?: string;
  balance_after?: Minor;
  status: "unmatched" | "matched" | "categorized" | "ignored";
  matched?: { type: string; id: string };
  imported_at: string;
};

export type LedgerDocument = {
  id: string;
  object: "document";
  name: string;
  mime_type: string;
  size: number;
  kind?: string;
  notes?: string;
  linked?: { type: string; id: string };
  status: string;
  has_content: boolean;
  content_path?: string;
  uploaded_at: string;
  uploaded_by?: string;
};

export type AuditEvent = {
  id: string;
  object: "audit_event";
  at: string;
  actor: string;
  action: string;
  resource: { type: string; id?: string };
  summary: string;
  metadata?: Record<string, string>;
};

// ------------------------------------------------------------------ reports

export type Overview = {
  object: "overview";
  entity: { id: string; name: string; jurisdiction: string };
  currency: string;
  as_of: Day;
  cash_balance: Minor;
  cash_balance_formatted: string;
  accounts_receivable: Minor;
  accounts_payable: Minor;
  /** OPTIONAL, and both spellings are accepted, because this is the one field
   *  in the API that has been renamed: it was `this_month` until Ledger started
   *  reporting the last month with POSTINGS rather than the month the clock is
   *  in. A deployment older than that rename is a perfectly good deployment —
   *  self-hosters upgrade on their own schedule — so the UI reads whichever is
   *  present and copes with neither. */
  latest_month?: {
    period: string;
    is_current_month: boolean;
    revenue: Minor;
    expenses: Minor;
    net: Minor;
  };
  this_month?: {
    period: string;
    revenue: Minor;
    expenses: Minor;
    net: Minor;
  };
  /** Optional for the same reason `latest_month` is: this app renders whatever
   *  version of Ledger it is pointed at, and a block that is absent must shrink
   *  the page rather than break it. */
  books_health?: {
    unmatched_bank_transactions: number;
    uncategorized_balance: Minor;
    overdue_invoices: number;
    open_client_todos: number;
  };
  /** Plain sentences, already written. Rendered verbatim — Ledger decides what
   *  is worth flagging, and a second opinion computed here would drift. */
  attention?: string[];
  status_summary: string | null;
};

export type TrialBalance = {
  object: "report";
  report: "trial_balance";
  as_of: Day;
  currency: string;
  rows: {
    account_code: string;
    account_name: string;
    type: string;
    role?: string;
    debit: Minor;
    credit: Minor;
    balance: Minor;
  }[];
  totals: { debit: Minor; credit: Minor; difference: Minor; balanced: boolean };
};

/** A P&L or balance-sheet line: one account, one figure. */
export type ReportAccount = {
  account_code: string;
  account_name: string;
  amount: Minor;
  amount_formatted?: string;
};

export type ReportGroup = {
  subtype: string;
  total: Minor;
  accounts: ReportAccount[];
};

/** A section of a statement.
 *
 *  `computed: true` marks a line that is arithmetic over the sections above it
 *  — gross profit, operating profit — rather than a sum of accounts. Those have
 *  no `groups` and must not be drawn as an expandable heading. */
export type ReportSection = {
  key: string;
  label: string;
  groups?: ReportGroup[];
  total: Minor;
  total_formatted?: string;
  computed?: boolean;
};

export type IncomeStatement = {
  object: "report";
  report: "income_statement";
  title: string;
  period: { from: Day; to: Day; label: string };
  currency: string;
  basis: string;
  sections: ReportSection[];
  net_profit: Minor;
  net_profit_formatted: string;
};

export type BalanceSheet = {
  object: "report";
  report: "balance_sheet";
  title: string;
  as_of: Day;
  currency: string;
  sections: ReportSection[];
  check: {
    assets: Minor;
    liabilities_and_equity: Minor;
    difference: Minor;
    balanced: boolean;
  };
};

export type CashFlow = {
  object: "report";
  report: "cash_flow";
  period: { from: Day; to: Day; label: string };
  currency: string;
  method: string;
  opening_cash: Minor;
  sections: {
    key: string;
    label: string;
    rows: { label: string; amount: Minor; amount_formatted: string }[];
    total: Minor;
  }[];
  net_change: Minor;
  closing_cash: Minor;
  closing_cash_formatted: string;
};

export type GeneralLedger = {
  object: "report";
  report: "general_ledger";
  period: { from: Day; to: Day; label: string };
  currency: string;
  account?: { code: string; name: string };
  opening_balance?: Minor;
  closing_balance?: Minor;
  rows: {
    date: Day;
    journal_entry_id: string;
    account_code: string;
    account_name: string;
    description?: string;
    debit: Minor;
    credit: Minor;
    amount: Minor;
    currency: string;
    transaction_amount?: Minor;
    transaction_currency?: string;
    tax_code?: string;
    running_balance?: Minor;
  }[];
  totals: { debit: Minor; credit: Minor; count: number };
};

export type Aging = {
  object: "report";
  report: "ar_aging" | "ap_aging";
  as_of: Day;
  currency: string;
  buckets: { key: string; label: string }[];
  parties: {
    name: string;
    buckets: Record<string, Minor>;
    total: Minor;
    total_formatted: string;
    documents: {
      id: string;
      number: string;
      issue_date: Day;
      due_date: Day;
      amount_due: Minor;
      currency: string;
      days_overdue: number;
      bucket: string;
    }[];
  }[];
  totals: Record<string, Minor> & { total: Minor };
};
