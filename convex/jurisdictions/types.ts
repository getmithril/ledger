// The jurisdiction interface.
//
// Everything that differs between countries lives behind this one type, and
// nothing else in the codebase branches on a country code. Adding Germany or
// Singapore later means writing one file in this directory — not editing the
// posting engine, the documents, or the reports.
//
// The three things a jurisdiction actually controls:
//
//   1. the chart of accounts a new entity starts from,
//   2. the indirect-tax codes that exist and how they post,
//   3. the shape of the tax return those postings roll up into.
//
// Account ROLES are the seam. A pack maps roles onto its own account numbers;
// callers of the API address accounts by role and never see the numbers unless
// they want to. `accounts_receivable` is 1200 in the US chart here and 1100 in
// the Swiss KMU one, and an agent that posts to the role works in both.

export type AccountType = "asset" | "liability" | "equity" | "income" | "expense";

export type AccountTemplate = {
  code: string;
  name: string;
  type: AccountType;
  subtype: string;
  role?: AccountRole;
  parentCode?: string;
  description?: string;
  defaultTaxCode?: string;
  /** Seeded accounts the engine itself resolves by role; cannot be deleted. */
  systemLocked?: boolean;
};

/** The neutral vocabulary. Anything the posting engine needs to find without
 *  being told an account number is named here. */
export type AccountRole =
  | "cash"
  | "bank"
  | "undeposited_funds"
  | "accounts_receivable"
  | "accounts_payable"
  | "inventory"
  | "prepaid_expenses"
  | "fixed_assets"
  | "accumulated_depreciation"
  | "suspense"
  | "tax_output"
  | "tax_input"
  | "tax_input_capex"
  | "tax_settlement"
  | "payroll_liabilities"
  | "accrued_liabilities"
  | "deferred_revenue"
  | "income_tax_payable"
  | "share_capital"
  | "retained_earnings"
  | "current_year_earnings"
  | "opening_balance_equity"
  | "sales"
  | "other_income"
  | "uncategorized_income"
  | "discounts_given"
  | "cogs"
  | "payroll_expense"
  | "bank_fees"
  | "depreciation"
  | "bad_debt"
  | "uncategorized_expense"
  | "fx_gain"
  | "fx_loss"
  | "rounding_difference"
  | "income_tax_expense";

export type TaxCodeTemplate = {
  code: string;
  name: string;
  ratePpm: number;
  kind: "vat" | "sales_tax" | "zero_rated" | "exempt" | "reverse_charge" | "out_of_scope";
  appliesTo: "sales" | "purchases" | "both";
  reclaimable: boolean;
  outputAccountRole?: AccountRole;
  inputAccountRole?: AccountRole;
  /** Which line of the jurisdiction's return this feeds. */
  reportBox?: string;
  note?: string;
  systemLocked?: boolean;
};

/** What the reports layer hands a pack to build a return. Deliberately
 *  jurisdiction-neutral: sums off the ledger, grouped by tax code. */
export type TaxAggregate = {
  currency: string;
  from: string;
  to: string;
  /** Output side — tax charged on sales. `net` is the taxable turnover. */
  sales: TaxAggregateRow[];
  /** Input side — tax paid on purchases. */
  purchases: TaxAggregateRow[];
  /** Revenue booked with no tax code at all. Surfaced so a return can flag it
   *  rather than silently omitting turnover. */
  untaxedSalesNet: number;
};

export type TaxAggregateRow = {
  code: string;
  name: string;
  kind: TaxCodeTemplate["kind"];
  ratePpm: number;
  reclaimable: boolean;
  reportBox?: string;
  /** Which input-tax account the recoverable side posted to. Some returns split
   *  input tax by the nature of the purchase rather than by the tax code. */
  inputAccountRole?: string;
  /** Net (tax-exclusive) amount, functional currency minor units. */
  net: number;
  /** Tax amount, functional currency minor units. */
  tax: number;
};

export type TaxReturnBox = {
  code: string;
  label: string;
  amount: number;
  /** "turnover" | "tax" | "deduction" | "total" | "net" — lets a client render
   *  the return without knowing the country's form layout. */
  kind?: string;
};

export type TaxReturnResult = {
  boxes: TaxReturnBox[];
  /** Positive = owed to the authority, negative = refund due. */
  netPayable: number;
  formName: string;
  notes?: string[];
};

export type ReportLabels = {
  incomeStatement: string;
  balanceSheet: string;
  taxReturn: string;
  taxAuthority: string;
};

export type JurisdictionPack = {
  code: string;
  name: string;
  countryCode: string;
  defaultCurrency: string;
  /** Currencies the pack expects to see; not enforced, used for hints. */
  commonCurrencies: string[];
  taxSystem: "vat" | "sales_tax";
  taxLabel: string;
  taxIdLabel: string;
  taxIdExample: string;
  validateTaxId(value: string): boolean;
  /** Sub-national divisions that matter for tax (states / cantons). */
  subdivisionLabel: string;
  subdivisions: Array<{ code: string; name: string }>;
  defaultFilingFrequency: "monthly" | "quarterly" | "semiannual" | "annual";
  supportedFilingFrequencies: Array<"monthly" | "quarterly" | "semiannual" | "annual">;
  /** Accounting schemes the tax authority permits (CH: effective vs saldo). */
  taxSchemes: Array<{ code: string; name: string; note?: string }>;
  defaultFiscalYearEnd: { month: number; day: number };
  accounts: AccountTemplate[];
  taxCodes(opts: { subdivision?: string }): TaxCodeTemplate[];
  buildTaxReturn(agg: TaxAggregate, opts: { periodKey: string; subdivision?: string }): TaxReturnResult;
  labels: ReportLabels;
  /** Free-text guidance surfaced through /v1/jurisdictions — the pack
   *  documenting itself to whatever agent is about to book against it. */
  guidance: string[];
};
