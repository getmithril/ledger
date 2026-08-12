// The payroll routes, spliced into the one route table with a single line.
//
// They are written here rather than in `api/routes.ts` for the same reason the
// tables are written in `payroll/schema.ts`: so that removing payroll is a
// deletion and not an edit. The shape is identical to every other route — the
// same `summary`, `params` and `body` fields — because those drive
// `GET /v1/discover` and the MCP tool list, and a group that documented itself
// differently would read as a different product.

import type { Route } from "../api/routes";

const E = "/v1/entities/:entityId";
const GROUP = "Payroll";

export const PAYROLL_ROUTES: Route[] = [
  {
    method: "GET", path: `${E}/payroll/wage-types`, op: "listPayrollWageTypes", kind: "query", scope: "read",
    group: GROUP,
    summary: "Wage type overrides, and what each kind does to the books.",
    hint:
      "Usually EMPTY, and a run still posts: Swissdec's own wage type numbers are understood " +
      "without setup. A row here changes where one of them books — the employer's share to 5700 " +
      "rather than 5000, say — or teaches the ledger a code your payroll invented.",
  },
  {
    method: "POST", path: `${E}/payroll/wage-types`, op: "upsertPayrollWageType", kind: "mutation", scope: "write",
    group: GROUP,
    summary: "Override where one wage type books, or teach the ledger a code outside Swissdec's numbering.",
    body: {
      code: "The payroll engine's own code — Ason/Swissdec wage type number, e.g. \"1000\".",
      name: "What it is called on a payslip, e.g. \"Monatslohn\".",
      kind:
        "earning | employer_cost | deduction | net_pay | ignore. This is what decides whether the " +
        "figure debits, credits, does both, or is reported and not booked — every engine sends all " +
        "of them as positive numbers, so nothing else says.",
      account: "Account code, id or role. Defaults to role:payroll_expense for the debit kinds and role:payroll_liabilities for the rest. Refused on an `ignore`, which books nothing.",
      contra_account: "Where an employer_cost is owed once expensed. Defaults to role:payroll_liabilities. Only that kind takes one.",
      is_active: "Defaults to true.",
    },
  },
  {
    method: "DELETE", path: `${E}/payroll/wage-types/:code`, op: "deletePayrollWageType", kind: "mutation", scope: "write",
    group: GROUP,
    summary: "Remove an override; the code falls back to Swissdec's numbering. Posted runs keep the account they used.",
  },
  {
    method: "GET", path: `${E}/payroll/employees`, op: "listPayrollEmployees", kind: "query", scope: "read",
    group: GROUP,
    summary: "Who is on the payroll, and who cannot be paid this month.",
    params: {
      status: "active | inactive.",
      blocked: "true for only the people the engine is missing something for.",
      search: "Substring over name, staff number and engine id.",
    },
    hint:
      "Written by the connector, not by hand — these books do not own employee master data. `blockers` " +
      "is what stands between a person and being paid; it is fixed in the payroll engine, then synced.",
  },
  {
    method: "GET", path: `${E}/payroll/employees/:employeeId`, op: "getPayrollEmployee", kind: "query", scope: "read",
    group: GROUP,
    summary: "One person, with every posted run they appear in. Resolvable by our id or the engine's.",
  },
  {
    method: "POST", path: `${E}/payroll/employees`, op: "upsertPayrollEmployee", kind: "mutation", scope: "write",
    group: GROUP,
    summary: "Upsert an employee by the engine's id. Posting the same external_id again refreshes them.",
    body: {
      external_id: "The payroll engine's own employee id. The key everything joins on.",
      identifier: "The staff number a human uses.",
      first_name: "Given name.",
      last_name: "Family name.",
      name: "Overrides the two above if the engine reports one field.",
      is_active: "Defaults to true.",
      blockers:
        "[{name, display_name}] — what the engine says is missing before this person can be paid. " +
        "REPLACED wholesale on every call: a blocker that was fixed disappears by not being sent.",
      provider: 'Which engine this came from, e.g. "ason".',
    },
  },
  {
    method: "GET", path: `${E}/payroll/runs`, op: "listPayrollRuns", kind: "query", scope: "read",
    group: GROUP,
    summary: "Payroll runs, newest period first.",
    params: {
      period: "One month, as YYYY-MM.",
      status: "posted | void.",
      search: "Substring over period, memo, provider reference and external id.",
      limit: "Rows per page, 1–500. Defaults to 50.",
      cursor: "Opaque cursor from `page.next_cursor`.",
    },
  },
  {
    method: "GET", path: `${E}/payroll/runs/:runId`, op: "getPayrollRun", kind: "query", scope: "read",
    group: GROUP,
    summary: "One run in full: every wage type per employee, and the journal entry it posted.",
  },
  {
    method: "POST", path: `${E}/payroll/runs`, op: "createPayrollRun", kind: "mutation", scope: "write",
    group: GROUP,
    summary: "Record a completed payroll run and post its journal entry.",
    body: {
      period: "The month the work was done in, as YYYY-MM.",
      pay_date: "The date the entry posts on. Defaults to the last day of the period.",
      components:
        "[{code, amount, employee, employee_name, description}] — amounts are integers in minor units and " +
        "POSITIVE as the payslip states them. The wage type's `kind` decides the side.",
      totals:
        "{gross, net, total_cost} from the payroll engine's own summary, in minor units. Optional, and worth " +
        "sending: the run is refused if what the components add up to disagrees by a rappen. Nothing here " +
        "recomputes a wage, so this is how you prove the books match the payslips.",
      rounding_account: "Where Rappenrundung lands. Defaults to role:rounding_difference — 6960 on the Swiss chart.",
      provider: 'Which engine produced it, e.g. "ason". Set for you when `ason` is used.',
      provider_reference: "The engine's own run id, so the two systems reconcile by id and not by totals.",
      memo: "Defaults to \"Payroll <period>\".",
      external_id: "Your id for this run. A second POST with the same one is refused, which makes an import retry safe.",
    },
    hint:
      "Swissdec wage type numbers are understood without any setup — a Swiss payroll usually maps nothing by " +
      "hand. A code outside that convention refuses the whole run and is named, because an unrecognised wage " +
      "type is a decision rather than a default. Net pay is credited to a liability, not to the bank: the bank " +
      "debit that clears it is matched against this entry from the banking screen.",
  },
  {
    method: "POST", path: `${E}/payroll/runs/:runId/void`, op: "voidPayrollRun", kind: "mutation", scope: "write",
    group: GROUP,
    summary: "Reverse a run's journal entry and mark it void.",
    body: {
      reason: "Why it is being reversed. Goes on the audit row.",
      date: "Date to post the reversal on; defaults to the original pay date.",
    },
  },
];
