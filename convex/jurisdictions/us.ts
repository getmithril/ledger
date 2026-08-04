// United States.
//
// The defining feature for bookkeeping purposes is that US sales tax is NOT a
// VAT. It is a single-stage tax on the final sale: a business collects it from
// its customers and remits it, but sales tax it *pays* on its own purchases is
// not recoverable — it is part of the cost of the thing bought. So every
// purchase-side code here has `reclaimable: false` and no input account, and
// the posting engine responds by rolling purchase tax into the expense line
// rather than parking it in an asset. That single flag is the whole difference
// from the Swiss pack, and it is why the two packs share every other code path.
//
// Rates are also not national. The state rates below are the *state* component
// only; county, city and special-district add-ons routinely take the effective
// rate several points higher, and nexus rules decide whether the business owes
// anything at all. The seeded codes are therefore a starting point an agent is
// expected to correct per entity, and they say so in `note`.

import type { AccountTemplate, JurisdictionPack, TaxAggregate, TaxCodeTemplate, TaxReturnResult } from "./types";

const accounts: AccountTemplate[] = [
  // Assets
  { code: "1000", name: "Cash on Hand", type: "asset", subtype: "cash", role: "cash", systemLocked: true },
  { code: "1010", name: "Checking Account", type: "asset", subtype: "bank", role: "bank", systemLocked: true },
  { code: "1020", name: "Savings Account", type: "asset", subtype: "bank" },
  { code: "1050", name: "Undeposited Funds", type: "asset", subtype: "other_current_asset", role: "undeposited_funds" },
  { code: "1200", name: "Accounts Receivable", type: "asset", subtype: "accounts_receivable", role: "accounts_receivable", systemLocked: true },
  { code: "1250", name: "Allowance for Doubtful Accounts", type: "asset", subtype: "accounts_receivable" },
  { code: "1300", name: "Prepaid Expenses", type: "asset", subtype: "other_current_asset", role: "prepaid_expenses" },
  { code: "1400", name: "Inventory", type: "asset", subtype: "inventory", role: "inventory" },
  { code: "1500", name: "Property, Plant & Equipment", type: "asset", subtype: "fixed_asset", role: "fixed_assets" },
  { code: "1590", name: "Accumulated Depreciation", type: "asset", subtype: "fixed_asset", role: "accumulated_depreciation" },
  { code: "1900", name: "Uncategorized Asset", type: "asset", subtype: "other_current_asset", role: "suspense", description: "Holding account for movements that could not be classified yet. Should be empty at period close." },

  // Liabilities
  { code: "2000", name: "Accounts Payable", type: "liability", subtype: "accounts_payable", role: "accounts_payable", systemLocked: true },
  { code: "2100", name: "Credit Card Payable", type: "liability", subtype: "credit_card" },
  { code: "2200", name: "Sales Tax Payable", type: "liability", subtype: "tax_liability", role: "tax_output", systemLocked: true, description: "Sales tax collected from customers and owed to state and local authorities." },
  { code: "2300", name: "Payroll Liabilities", type: "liability", subtype: "payroll_liability", role: "payroll_liabilities" },
  { code: "2400", name: "Accrued Liabilities", type: "liability", subtype: "other_current_liability", role: "accrued_liabilities" },
  { code: "2500", name: "Income Tax Payable", type: "liability", subtype: "tax_liability", role: "income_tax_payable" },
  { code: "2700", name: "Loans Payable", type: "liability", subtype: "long_term_liability" },

  // Equity
  { code: "3000", name: "Common Stock", type: "equity", subtype: "share_capital", role: "share_capital" },
  { code: "3100", name: "Additional Paid-In Capital", type: "equity", subtype: "share_capital" },
  { code: "3200", name: "Owner's Draw", type: "equity", subtype: "draw" },
  { code: "3900", name: "Retained Earnings", type: "equity", subtype: "retained_earnings", role: "retained_earnings", systemLocked: true },
  { code: "3910", name: "Opening Balance Equity", type: "equity", subtype: "opening_balance", role: "opening_balance_equity", systemLocked: true },

  // Income
  { code: "4000", name: "Product Sales", type: "income", subtype: "sales", role: "sales", systemLocked: true },
  { code: "4100", name: "Service Revenue", type: "income", subtype: "sales" },
  { code: "4200", name: "Other Income", type: "income", subtype: "other_income", role: "other_income" },
  { code: "4900", name: "Sales Discounts", type: "income", subtype: "contra_revenue", role: "discounts_given" },
  { code: "4990", name: "Uncategorized Income", type: "income", subtype: "sales", role: "uncategorized_income" },

  // Cost of sales
  { code: "5000", name: "Cost of Goods Sold", type: "expense", subtype: "cost_of_sales", role: "cogs", systemLocked: true },
  { code: "5100", name: "Freight & Shipping Costs", type: "expense", subtype: "cost_of_sales" },

  // Operating expenses
  { code: "6000", name: "Advertising & Marketing", type: "expense", subtype: "operating_expense" },
  { code: "6050", name: "Bank Service Charges", type: "expense", subtype: "operating_expense", role: "bank_fees" },
  { code: "6100", name: "Contractors & Professional Fees", type: "expense", subtype: "operating_expense" },
  { code: "6150", name: "Insurance", type: "expense", subtype: "operating_expense" },
  { code: "6200", name: "Legal & Accounting", type: "expense", subtype: "operating_expense" },
  { code: "6250", name: "Meals & Entertainment", type: "expense", subtype: "operating_expense", description: "Track separately — deductibility is limited for federal income tax." },
  { code: "6300", name: "Office Supplies & Software", type: "expense", subtype: "operating_expense" },
  { code: "6350", name: "Rent & Lease", type: "expense", subtype: "operating_expense" },
  { code: "6400", name: "Repairs & Maintenance", type: "expense", subtype: "operating_expense" },
  { code: "6450", name: "Salaries & Wages", type: "expense", subtype: "payroll_expense", role: "payroll_expense" },
  { code: "6470", name: "Payroll Taxes", type: "expense", subtype: "payroll_expense" },
  { code: "6500", name: "Travel", type: "expense", subtype: "operating_expense" },
  { code: "6550", name: "Utilities", type: "expense", subtype: "operating_expense" },
  { code: "6600", name: "Depreciation Expense", type: "expense", subtype: "depreciation", role: "depreciation" },
  { code: "6700", name: "Bad Debt Expense", type: "expense", subtype: "operating_expense", role: "bad_debt" },
  { code: "6900", name: "Uncategorized Expense", type: "expense", subtype: "operating_expense", role: "uncategorized_expense", description: "Holding account for spend that could not be classified yet. Should be empty at period close." },

  // Below the line
  { code: "7000", name: "Interest Income", type: "income", subtype: "other_income" },
  { code: "7100", name: "Interest Expense", type: "expense", subtype: "other_expense" },
  { code: "7200", name: "Foreign Exchange Gain", type: "income", subtype: "other_income", role: "fx_gain" },
  { code: "7210", name: "Foreign Exchange Loss", type: "expense", subtype: "other_expense", role: "fx_loss" },
  { code: "7250", name: "Rounding Differences", type: "expense", subtype: "other_expense", role: "rounding_difference" },
  { code: "8000", name: "Income Tax Expense", type: "expense", subtype: "income_tax", role: "income_tax_expense" },
];

/**
 * State-level sales tax rates in basis points, current as of 2025.
 * State component only — local jurisdictions add on top, often substantially
 * (Chicago's combined rate is over 10% against Illinois' 6.25% state rate).
 * NH, OR, MT, DE have no state sales tax; AK has no state rate but permits
 * local ones.
 */
const STATE_RATE_BP: Record<string, number> = {
  AL: 400, AK: 0, AZ: 560, AR: 650, CA: 725, CO: 290, CT: 635, DE: 0,
  FL: 600, GA: 400, HI: 400, ID: 600, IL: 625, IN: 700, IA: 600, KS: 650,
  KY: 600, LA: 445, ME: 550, MD: 600, MA: 625, MI: 600, MN: 6875, MS: 700,
  MO: 4225, MT: 0, NE: 550, NV: 685, NH: 0, NJ: 6625, NM: 4875, NY: 400,
  NC: 475, ND: 500, OH: 575, OK: 450, OR: 0, PA: 600, RI: 700, SC: 600,
  SD: 420, TN: 700, TX: 625, UT: 610, VT: 600, VA: 530, WA: 650, WV: 600,
  WI: 500, WY: 400, DC: 600,
};

// MN, MO, NJ, NM are quoted to three decimals (6.875%, 4.225%, 6.625%, 4.875%)
// and so are stored as ten-thousandths above; normalize them back to bp.
const THREE_DECIMAL_STATES = new Set(["MN", "MO", "NJ", "NM"]);

function stateRateBp(subdivision?: string): number | null {
  if (!subdivision) return null;
  const key = subdivision.toUpperCase();
  const raw = STATE_RATE_BP[key];
  if (raw === undefined) return null;
  return THREE_DECIMAL_STATES.has(key) ? Math.round(raw / 10) : raw;
}

const STATE_NAMES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California",
  CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "District of Columbia",
  FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois",
  IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana",
  ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan",
  MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana",
  NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey",
  NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota",
  OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania",
  RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota",
  TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia",
  WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};

function taxCodes({ subdivision }: { subdivision?: string }): TaxCodeTemplate[] {
  const rate = stateRateBp(subdivision);
  const state = subdivision?.toUpperCase();
  const codes: TaxCodeTemplate[] = [
    {
      code: "NON-TAXABLE",
      name: "Non-taxable sale",
      rateBp: 0,
      kind: "exempt",
      appliesTo: "sales",
      reclaimable: false,
      reportBox: "nontaxable_sales",
      note: "Sales that are exempt or where the customer provided a resale/exemption certificate.",
      systemLocked: true,
    },
    {
      code: "OUT-OF-SCOPE",
      name: "Outside sales tax scope",
      rateBp: 0,
      kind: "out_of_scope",
      appliesTo: "both",
      reclaimable: false,
      note: "Movements that never appear on a sales tax return — transfers, capital contributions, loan draws.",
      systemLocked: true,
    },
    {
      code: "PURCHASE-TAX",
      name: "Sales tax paid on purchases",
      rateBp: 0,
      kind: "sales_tax",
      appliesTo: "purchases",
      reclaimable: false,
      note:
        "US sales tax paid to a vendor is NOT recoverable. It is booked into the same expense or asset " +
        "account as the purchase itself. Set rateBp per bill, or leave the tax inside the line amount.",
      systemLocked: true,
    },
  ];

  if (rate !== null && state) {
    codes.unshift({
      code: `${state}-SALES`,
      name: `${STATE_NAMES[state] ?? state} sales tax`,
      rateBp: rate,
      kind: "sales_tax",
      appliesTo: "sales",
      reclaimable: false,
      outputAccountRole: "tax_output",
      reportBox: "taxable_sales",
      note:
        rate === 0
          ? `${STATE_NAMES[state] ?? state} levies no state sales tax. Local districts may still impose one.`
          : `State rate only (${(rate / 100).toFixed(3).replace(/0+$/, "").replace(/\.$/, "")}%). ` +
            "County, city and special-district rates are additive and are not included — create an " +
            "entity-specific tax code with the combined rate for the destination you ship to.",
      systemLocked: false,
    });
  }

  return codes;
}

function buildTaxReturn(agg: TaxAggregate, opts: { periodKey: string; subdivision?: string }): TaxReturnResult {
  const taxableSales = agg.sales
    .filter((r) => r.kind === "sales_tax" && r.tax !== 0)
    .reduce((a, r) => a + r.net, 0);
  const zeroRatedTaxable = agg.sales
    .filter((r) => r.kind === "sales_tax" && r.tax === 0)
    .reduce((a, r) => a + r.net, 0);
  const nonTaxableSales =
    agg.sales.filter((r) => r.kind === "exempt" || r.kind === "zero_rated").reduce((a, r) => a + r.net, 0) +
    zeroRatedTaxable;
  const taxCollected = agg.sales.reduce((a, r) => a + r.tax, 0);
  const grossSales = taxableSales + nonTaxableSales + agg.untaxedSalesNet;

  const notes: string[] = [];
  if (agg.untaxedSalesNet !== 0) {
    notes.push(
      `${agg.untaxedSalesNet} minor units of revenue carried no tax code and is reported as gross sales ` +
        "only. Assign NON-TAXABLE or a state sales tax code to classify it.",
    );
  }
  notes.push(
    "This is a jurisdiction-neutral summary, not a filled state form. Each state's return has its own " +
      "schedule of local jurisdictions; use the per-code breakdown to complete it.",
  );

  const perCode = agg.sales
    .filter((r) => r.tax !== 0)
    .map((r) => ({
      code: `tax_${r.code}`,
      label: `Tax collected — ${r.name}`,
      amount: r.tax,
      kind: "tax",
    }));

  return {
    formName: opts.subdivision
      ? `${STATE_NAMES[opts.subdivision.toUpperCase()] ?? opts.subdivision} Sales & Use Tax Return — ${opts.periodKey}`
      : `US Sales & Use Tax summary — ${opts.periodKey}`,
    boxes: [
      { code: "gross_sales", label: "Gross sales", amount: grossSales, kind: "turnover" },
      { code: "nontaxable_sales", label: "Exempt and non-taxable sales", amount: nonTaxableSales, kind: "deduction" },
      { code: "taxable_sales", label: "Taxable sales", amount: taxableSales, kind: "turnover" },
      ...perCode,
      { code: "tax_collected", label: "Total sales tax collected", amount: taxCollected, kind: "total" },
      { code: "net_due", label: "Net sales tax due", amount: taxCollected, kind: "net" },
    ],
    netPayable: taxCollected,
    notes,
  };
}

const EIN_RE = /^\d{2}-?\d{7}$/;

export const US: JurisdictionPack = {
  code: "US",
  name: "United States",
  countryCode: "US",
  defaultCurrency: "USD",
  commonCurrencies: ["USD", "CAD", "EUR", "GBP"],
  taxSystem: "sales_tax",
  taxLabel: "Sales Tax",
  taxIdLabel: "EIN",
  taxIdExample: "12-3456789",
  validateTaxId: (v) => EIN_RE.test(v.trim()),
  subdivisionLabel: "state",
  subdivisions: Object.entries(STATE_NAMES).map(([code, name]) => ({ code, name })),
  defaultFilingFrequency: "quarterly",
  supportedFilingFrequencies: ["monthly", "quarterly", "annual"],
  taxSchemes: [
    { code: "accrual", name: "Accrual basis", note: "Tax reported when invoiced." },
    { code: "cash", name: "Cash basis", note: "Tax reported when collected. Permitted in some states only." },
  ],
  defaultFiscalYearEnd: { month: 12, day: 31 },
  accounts,
  taxCodes,
  buildTaxReturn,
  labels: {
    incomeStatement: "Profit & Loss",
    balanceSheet: "Balance Sheet",
    taxReturn: "Sales & Use Tax Return",
    taxAuthority: "State Department of Revenue",
  },
  guidance: [
    "Sales tax is destination-based in most states: the rate follows where the customer takes delivery, not where you are.",
    "Sales tax paid to your own vendors is NOT recoverable. Book it into the expense or asset it relates to, never into a tax asset account.",
    "Nexus decides whether you must collect at all. Economic nexus thresholds (commonly $100k of sales or 200 transactions into a state) are per-state.",
    "Seeded state rates are the state component only. Combined rates including county/city districts are usually higher — override per entity.",
    "The chart of accounts follows the conventional US small-business numbering: 1000s assets, 2000s liabilities, 3000s equity, 4000s income, 5000s cost of sales, 6000s operating expenses.",
  ],
};
