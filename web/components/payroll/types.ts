// The payroll wire shapes.
//
// Written HERE rather than in `lib/ledger/types.ts` for the same reason the
// routes are written in `convex/payroll/routes.ts`: so that removing payroll is
// a deletion of directories and not an edit of shared files. The rule that file
// holds itself to still applies — every type below is derivable from a response
// you can `curl`, and nothing here describes a Ledger internal.
//
// `Minor`, `Day`, `Page` and `JournalEntry` are imported rather than restated.
// They are the API's own vocabulary, not payroll's, and a second definition of
// "amount in minor units" is how one of them ends up divided by a hundred.

import type { Day, JournalEntry, Minor, Page } from "@/lib/ledger/types";

/** What a wage type does to the books. The engine reports every figure as a
 *  positive number; this is the only thing that says which side it lands on. */
export type WageTypeKind =
  | "earning"
  | "employer_cost"
  | "deduction"
  | "net_pay"
  /** Reported by the engine and deliberately not booked — a base, a total or a
   *  day count. Ason sends 117 wage types per employee and about eight are
   *  amounts, so this is the majority kind, not the exception. */
  | "ignore";

/** One wage type, for one employee, in one run. The grain the engine reports
 *  at, kept as reported — the journal entry is where it gets aggregated. */
export type PayrollComponent = {
  code: string;
  name: string;
  kind: WageTypeKind;
  account_code?: string;
  contra_account_code?: string;
  amount: Minor;
  employee?: string;
  employee_name?: string;
};

export type PayrollRun = {
  id: string;
  object: "payroll_run";
  period: string;
  pay_date: Day;
  status: "posted" | "void";
  currency: string;
  headcount: number;
  gross: Minor;
  gross_formatted: string;
  employer_cost: Minor;
  deductions: Minor;
  net: Minor;
  net_formatted: string;
  /** Rappenrundung — Swiss payroll rounds the payout to five rappen, so what
   *  was withheld plus what was paid misses gross by a rappen or two. Named on
   *  the run rather than absorbed, because a rounding line nobody can see is
   *  indistinguishable from a plug. */
  rounding: Minor;
  rounding_account_code?: string;
  /** Gross plus the employer's own share — what the run costs the company, and
   *  the figure that is on no payslip. */
  total_cost: Minor;
  total_cost_formatted: string;
  memo?: string;
  provider?: string;
  provider_reference?: string;
  external_id?: string;
  components: PayrollComponent[];
  created_by?: string;
  created_at: string;
};

export type PayrollRunList = Page<PayrollRun> & { object: "list"; entity: string };

export type PayrollRunDetail = PayrollRun & { journal_entry?: JournalEntry };

/** Debit kinds first. Used for grouping on screen, and it is the same order the
 *  identity is written in: earnings and employer cost on one side, everything
 *  owed on the other. */
export const KIND_ORDER: WageTypeKind[] = [
  "earning",
  "employer_cost",
  "deduction",
  "net_pay",
  "ignore",
];

/** What each kind is called on screen. The API's `description` is written for a
 *  machine reader integrating against it; these are written for somebody
 *  looking at a payslip. */
export const KIND_LABELS: Record<WageTypeKind, string> = {
  earning: "Gross pay",
  employer_cost: "Employer cost",
  deduction: "Employee deductions",
  net_pay: "Net pay",
  ignore: "Not booked",
};

// ------------------------------------------------------------------ people

/** One person on the payroll, as these books need them. The engine holds the
 *  contract, the case history and the payslip; this is the name, the number and
 *  what stands between them and being paid. */
export type PayrollEmployee = {
  id: string;
  object: "payroll_employee";
  external_id: string;
  identifier?: string;
  first_name?: string;
  last_name?: string;
  name: string;
  is_active: boolean;
  blockers: { name: string; display_name?: string }[];
  blocker_count: number;
  provider?: string;
  /** Null when nothing has ever synced. "No blockers" and "never asked" are
   *  different answers and the screen has to be able to tell them apart. */
  synced_at: string | null;
};

export type PayrollEmployeeList = {
  object: "list";
  entity: string;
  data: PayrollEmployee[];
  summary: { total: number; active: number; blocked: number };
  hint?: string;
};

/** One month of one person, derived from the runs rather than stored. */
export type PayrollEmployeeMonth = {
  run: string;
  period: string;
  pay_date: Day;
  currency: string;
  gross: Minor;
  gross_formatted: string;
  employer_cost: Minor;
  deductions: Minor;
  net: Minor;
  net_formatted: string;
  components: {
    code: string;
    name: string;
    kind: WageTypeKind;
    account_code?: string;
    amount: Minor;
  }[];
};

export type PayrollEmployeeDetail = PayrollEmployee & {
  history: PayrollEmployeeMonth[];
  note?: string;
};
