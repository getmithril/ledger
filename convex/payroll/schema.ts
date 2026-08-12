// The two tables payroll adds, kept out of the main schema on purpose.
//
// `schema.ts` spreads these in with one line. That line is the whole of what
// stripping this module costs the data model — see `index.ts` for the full
// list of five.
//
// The payroll engine — Ason, or whatever replaces it — owns employee master
// data: contracts, allowances, the dated case history behind every figure.
// `payrollEmployees` is deliberately NOT a copy of that. It holds the handful
// of fields a set of books needs to name a person and to say whether they can
// be paid this month, and it is written only by the connector, which refreshes
// it from the engine every sync. A field that is not refreshed is a field that
// goes stale, which is why there is no salary, no contract and no address here.

import { defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * What a wage type does to the books.
 *
 * Five kinds, and they exist because the DIRECTION of a posting is a property
 * of the wage type rather than of the number: a monthly salary of 8 500 and an
 * AHV deduction of 450 are both reported as positive figures by every payroll
 * engine, and only the kind says one is a debit and the other a credit. A
 * mapping that stored an account but not a kind would need the caller to sign
 * the amounts, which is exactly the arithmetic we refuse to do on their behalf.
 */
export const WAGE_TYPE_KINDS = [
  /** Gross pay and anything else the employer expenses — salary, bonus,
   *  allowances. Debit. */
  "earning",
  /**
   * The employer's own share of social insurance and pension. TWO-SIDED: it
   * debits the expense account AND credits the liability, from one figure.
   *
   * This is not a convenience. Ason reports `EmployerAhvContribution`,
   * `EmployerFakContribution`, `EmployerBvgContribution` and the rest as a
   * single number each — there is no second set of wage types saying the same
   * money is now owed to the institution — because in payroll's own model the
   * employer's share IS both facts at once. A mapping that could only pick one
   * side would force whoever configured it to invent the other.
   */
  "employer_cost",
  /** Withheld from the employee — AHV/ALV, BVG, Quellensteuer. Credit. */
  "deduction",
  /** What the employee is actually paid. Credit, and it stays a liability
   *  until the bank line clearing it is matched against this entry. */
  "net_pay",
  /**
   * Reported, and deliberately not booked.
   *
   * The kind that only real data justifies. Ason returns 117 wage types per
   * employee and about eight of them are amounts: the rest are BASES (AhvWage,
   * AlvWage and UvgWage are all the same gross figure, three times), TOTALS
   * (GrossWage, TotalEmployeeContributions, SumEmployerCosts) and COUNTS
   * (SVDays is 30 days, reported with valueType "Money"). Booking those would
   * multiply a month of salary by five.
   *
   * They are mapped rather than skipped so the decision is written down. An
   * importer that silently ignored what it did not recognise would also
   * silently ignore a new earning type the day payroll added one.
   */
  "ignore",
] as const;

export type WageTypeKind = (typeof WAGE_TYPE_KINDS)[number];

/** Kinds that put a debit on their own account. `employer_cost` also credits
 *  its contra account, which is why it is not simply "the debit side". */
export const DEBIT_KINDS: readonly WageTypeKind[] = ["earning", "employer_cost"];

/**
 * The identity a run must satisfy, once `employer_cost` cancels itself out:
 *
 *     earning  =  deduction + net_pay
 *
 * What the employee earned is what was withheld plus what they were paid. The
 * employer's share is a cost and a liability of equal size, so it drops out of
 * both sides and does not appear here.
 */

export const PAYROLL_TABLES = {
  /**
   * Wage type → account. The one thing the payroll engine cannot tell us.
   *
   * Ason's API carries wage type numbers, names, collectors and clusters, and
   * no general ledger account anywhere in it — correctly, because the account
   * is a property of these books and not of Swiss payroll law. So the mapping
   * lives here, keyed by the engine's own code, and a run naming a code with
   * no row is refused rather than posted to a suspense account.
   */
  payrollWageTypes: defineTable({
    publicId: v.string(),
    entityId: v.id("entities"),
    /** The payroll engine's own identifier for this wage type. Swissdec wage
     *  type numbers are strings here — "1000", "5000" — because a code is an
     *  identifier and arithmetic on it is never wanted. */
    code: v.string(),
    name: v.string(),
    kind: v.union(
      v.literal("earning"),
      v.literal("employer_cost"),
      v.literal("deduction"),
      v.literal("net_pay"),
      v.literal("ignore"),
      /** Legacy, and no longer produced. `employer_cost` books both sides from
       *  one figure, which is how every engine actually reports the employer's
       *  share, so a separate liability kind had nothing to do. Kept in the
       *  union because rows written before it was removed still validate
       *  against this schema — an enum value cannot be dropped from live data
       *  without either a migration or a shim, and this is the cheaper one. It
       *  posts as a credit, which is what it always did. */
      v.literal("employer_liability"),
    ),
    /** Absent for `ignore`, which books nothing and so has nowhere to book it
     *  to. Required for every other kind. */
    accountId: v.optional(v.id("accounts")),
    accountCode: v.optional(v.string()),
    /** Where an `employer_cost` is owed to, once expensed. Only that kind has
     *  one; everything else books a single side. */
    contraAccountId: v.optional(v.id("accounts")),
    contraAccountCode: v.optional(v.string()),
    isActive: v.boolean(),
    createdAt: v.number(),
  })
    .index("by_entity", ["entityId"])
    .index("by_entity_code", ["entityId", "code"])
    .index("by_public_id", ["publicId"]),

  /**
   * One payroll run, as the books see it.
   *
   * The components are stored as reported, before aggregation, so the run can
   * be read back per employee and per wage type long after the journal entry
   * has collapsed them into a line per account. The engine's own totals are
   * kept beside ours when the caller sends them — a run whose figures did not
   * tie is refused, and a run that did should be able to prove it later.
   */
  payrollRuns: defineTable({
    publicId: v.string(),
    entityId: v.id("entities"),
    /** YYYY-MM. The period the work was done in, which is not always the month
     *  it is paid in. */
    period: v.string(),
    /** The date the entry posts on. */
    payDate: v.string(),
    currency: v.string(),
    components: v.array(
      v.object({
        code: v.string(),
        name: v.string(),
        kind: v.string(),
        accountCode: v.optional(v.string()),
        contraAccountCode: v.optional(v.string()),
        /** Minor units, positive as reported. The kind decides the side. */
        amount: v.number(),
        employeeExternalId: v.optional(v.string()),
        employeeName: v.optional(v.string()),
      }),
    ),
    gross: v.number(),
    employerCost: v.number(),
    deductions: v.number(),
    /** Written by runs posted before the kind was removed; never set now. */
    employerLiabilities: v.optional(v.number()),
    net: v.number(),
    /** Rappenrundung. Swiss payroll rounds the payout to five rappen, so what
     *  was withheld plus what was paid misses gross by a rappen or two. Kept as
     *  its own figure, on the run and on the entry, because a rounding line
     *  nobody can see is indistinguishable from a plug.
     *
     *  Optional because runs posted before the field existed do not carry one,
     *  and back-filling a zero would claim they were checked for rounding when
     *  they were not. Read as `?? 0`. */
    rounding: v.optional(v.number()),
    roundingAccountCode: v.optional(v.string()),
    headcount: v.number(),
    memo: v.optional(v.string()),
    /** Which engine produced this, if any — "ason". Free text: the ledger does
     *  not keep a list of vendors it approves of. */
    provider: v.optional(v.string()),
    /** The engine's own id for the run, so the two systems can be reconciled
     *  without matching on dates and totals. */
    providerReference: v.optional(v.string()),
    externalId: v.optional(v.string()),
    status: v.union(v.literal("posted"), v.literal("void")),
    journalEntryId: v.id("journalEntries"),
    createdBy: v.string(),
    createdAt: v.number(),
  })
    .index("by_entity", ["entityId"])
    .index("by_entity_period", ["entityId", "period"])
    .index("by_entity_external", ["entityId", "externalId"])
    .index("by_public_id", ["publicId"]),

  /**
   * Who is on the payroll, as far as these books need to know.
   *
   * Six fields and a to-do list. `blockers` is the one that earns the table:
   * Ason's `missingdata/employees` says why a person cannot be paid this month
   * — a missing AHV number, an unset BVG code — and that is a bookkeeping fact
   * even though it is HR data. It is what stands between the month and being
   * closed, and it belongs on a screen somebody actually opens.
   *
   * `syncedAt` is stamped on every refresh, including one that finds nothing
   * wrong. Without it a stale blocker list and a clean one look identical, and
   * "no problems" is exactly the answer you must not guess at.
   */
  payrollEmployees: defineTable({
    publicId: v.string(),
    entityId: v.id("entities"),
    /** The engine's own id. The join key for everything: run components carry
     *  it, and it is what the connector upserts on. */
    externalId: v.string(),
    /** The staff number a human uses — Ason's `identifier`. */
    identifier: v.optional(v.string()),
    firstName: v.optional(v.string()),
    lastName: v.optional(v.string()),
    name: v.string(),
    isActive: v.boolean(),
    /** Why this person cannot be paid, as the engine reports it. Empty is a
     *  real answer and means the engine had nothing to say. */
    blockers: v.array(v.object({ name: v.string(), displayName: v.optional(v.string()) })),
    provider: v.optional(v.string()),
    syncedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_entity", ["entityId"])
    .index("by_entity_external", ["entityId", "externalId"])
    .index("by_public_id", ["publicId"]),
};
