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
  /** The day these books became ours. Absent means no handover date was
   *  agreed — which is a different thing from the day they were opened. */
  mandate_start_date?: string;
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

/**
 * A reporting axis — cost centre, project, department.
 *
 * `key` is the field a journal line carries and the one `?dimension=key:code`
 * names, which is why the API refuses to change it after creation. `name` is
 * free text and may be renamed at will: it is what a person reads.
 *
 * `values` and `value_count` come back on `GET /dimensions` and count only the
 * ACTIVE values; the per-axis listing is where an archived one can be seen.
 */
export type DimensionAxis = {
  id: string;
  object: "dimension_axis";
  key: string;
  name: string;
  description?: string;
  /** Whether a line may invent a value instead of using a registered one. Off
   *  by default, which is what stops a typo becoming a fourth cost centre. */
  allow_ad_hoc_values: boolean;
  is_active: boolean;
  value_count?: number;
  values?: DimensionValue[];
  /** Only on `GET /dimensions` — how much of the P&L actually carries this
   *  axis. An axis nobody tags is worse than no axis. */
  coverage?: {
    tagged_lines: number;
    total_pnl_lines: number;
    /** Null when nothing moved in the window, which is NOT the same as 0%. */
    percent_of_movement: number | null;
  };
};

export type DimensionValue = {
  id: string;
  object: "dimension_value";
  axis: string;
  code: string;
  name: string;
  description?: string;
  /** Who answers for this cost centre or project. */
  owner?: string;
  parent_code?: string;
  is_active: boolean;
  external_id?: string;
};

export type DimensionList = {
  object: "list";
  /** The window coverage was measured over. `defaulted` says the caller did not
   *  choose it — Ledger picks the latest year with postings, so a firm writing
   *  up last year is not told everything is untagged. */
  coverage_period: { from: Day; to: Day; label: string; defaulted: boolean; source: string };
  data: DimensionAxis[];
  hint?: string;
};

/** `GET /dimensions/{axis}/values` — the axis, and its values in full. */
export type DimensionValueList = {
  object: "list";
  axis: DimensionAxis;
  data: DimensionValue[];
};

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

/** The two sides of a conversation. Not "user" and "agent": the firm may be a
 *  person on a given day, and the client is a company rather than an account.
 *  In this app the reader is always the CLIENT.
 *
 *  `Side`, not `Party` — that word is already taken above by a customer/vendor
 *  record, and two meanings for it in one file is how the wrong one gets
 *  imported. */
export type Side = "client" | "firm";

/** One conversation, about one topic.
 *
 *  The only record in this API addressed TO the reader rather than describing
 *  their books. `waiting_on` is the field the UI is built around: `client` is
 *  something they owe, `firm` is something they have already answered and are
 *  waiting on. A list returns this without `messages`; `GET .../threads/{id}`
 *  returns the same shape with them. */
export type Thread = {
  id: string;
  object: "thread";
  subject: string;
  status: "open" | "resolved";
  waiting_on: Side;
  /** The bookkeeper's own word for it — "document", "answer", "approval". Free
   *  text on the wire, so it is rendered humanized rather than mapped. */
  category?: string;
  priority?: "low" | "normal" | "high";
  due_date?: Day;
  related?: { type: string; id?: string };
  message_count: number;
  /** Denormalized onto the row so a list of threads is one request. */
  last_message: { author: Side; preview: string; at: string };
  created_date: Day;
  resolved_date?: Day;
  resolution_note?: string;
  /** Only on `GET .../threads/{id}`, oldest first. */
  messages?: ThreadMessage[];
};

export type ThreadMessage = {
  id: string;
  object: "thread_message";
  author: Side;
  author_name?: string;
  body: string;
  /** Public document ids that came with this turn. The files themselves are on
   *  `/documents` — this only records which message brought them. */
  documents?: string[];
  created_date: Day;
  created_at: string;
};

/**
 * A session of agent work — one question put to whoever keeps these books, and
 * what came back.
 *
 * `running` covers "still working" and "we stopped waiting", which are the same
 * thing to a screen: something is out there and the answer is not here yet.
 * `expired` is the deadline passing with nothing back — the run may even still
 * be going, so it is deliberately not `failed`.
 */
export type AgentSessionStatus = "running" | "completed" | "failed" | "expired";

export type AgentSession = {
  id: string;
  object: "agent_session";
  title: string;
  status: AgentSessionStatus;
  /** Enough of the answer to recognise the session in a list. The whole of it
   *  is `answer`, on the detail response only. */
  answer_preview?: string;
  error?: string;
  cost_usd?: number;
  opened_by: string;
  created_date: Day;
  created_at: string;
  finished_at?: string;
};

/** `GET /v1/entities/{id}/sessions/{id}` — the same row with what it is FOR. */
export type AgentSessionDetail = AgentSession & {
  prompt: string;
  /** A question recorded but not yet put to the agent host. Only the
   *  deployment's own driver acts on it — for a screen it is the difference
   *  between "asked" and "being worked on", and both read as working. */
  pending_prompt?: string;
  answer?: string;
  /** Every turn, oldest first — what the agent said AND what it did to get
   *  there. Absent until the run finishes. `kind` tells the two apart and is
   *  absent on prose, so reading only the rows without one gives the
   *  conversation and nothing else. */
  transcript?: Array<{
    role: string;
    text: string;
    is_error?: boolean;
    at: string;
    kind?: string;
    tool_name?: string;
    tool_use_id?: string;
    duration_ms?: number;
  }>;
  /** Where it lives on the agent host. Nothing in this app can do anything
   *  with these; the screen shows nothing from them. */
  agent?: { chat_id?: string; run_id?: string };
};

/** `GET /v1/entities/{id}/status` — the carry-over briefing and every open
 *  thread, in one response, because that is the first call of a session and a
 *  second one to find out what is outstanding would sometimes not happen. */
export type EntityStatus = {
  object: "status";
  entity: string;
  summary: string;
  updated_at: string | null;
  updated_by: string | null;
  threads: Thread[];
  counts: {
    open: number;
    resolved: number;
    waiting_on_client: number;
    waiting_on_firm: number;
  };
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
    open_threads: number;
    /** What the reader owes, and what they are owed. The badge counts the
     *  first — a thread the firm is sitting on is not the client's to chase. */
    waiting_on_client: number;
    waiting_on_firm: number;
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
    dimensions?: Record<string, string>;
    running_balance?: Minor;
  }[];
  totals: { debit: Minor; credit: Minor; count: number };
  /** Echoed back when `?dimension=` narrowed the report, so the screen can say
   *  the figures are a slice rather than the whole ledger. */
  dimension_filter?: Record<string, string>;
};

/**
 * The P&L with a column per value of one axis.
 *
 * The `__unallocated` column is the reason this report can be trusted: every
 * income and expense line lands in exactly one column, so the columns sum to
 * the entity's own result. A dimensional report that dropped untagged lines
 * would look tidier and would not reconcile with the income statement.
 *
 * `amounts` is keyed by column code, and a column with no movement on a row is
 * present as zero rather than absent — Ledger fills the grid.
 */
export type DimensionPnl = {
  object: "report";
  report: "dimension_profit_and_loss";
  axis: { key: string; name: string };
  period: { from: Day; to: Day; label: string };
  currency: string;
  columns: { code: string; name: string; owner?: string; unallocated: boolean }[];
  rows: {
    account_code: string;
    account_name: string;
    type: "income" | "expense";
    subtype?: string;
    amounts: Record<string, Minor>;
    total: Minor;
    total_formatted: string;
  }[];
  totals: {
    revenue: Record<string, Minor>;
    expenses: Record<string, Minor>;
    net: Record<string, Minor>;
    entity_revenue: Minor;
    entity_expenses: Minor;
    entity_net: Minor;
  };
  allocation: {
    unallocated_net: Minor;
    /** Share of P&L movement that carries a value on this axis. Null when
     *  nothing moved in the period. */
    percent_allocated: number | null;
    hint: string;
  };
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
