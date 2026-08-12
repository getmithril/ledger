// What a Swissdec wage type number means.
//
// Ason's Swiss regulation numbers its wage types to a convention, and the
// convention is the same for every Swiss company on it: 5010 is the employee's
// AHV contribution here and in every other tenant. So the KIND — which side of
// the books a figure lands on — is knowable in advance, even though the ACCOUNT
// never is. That asymmetry is the whole of this file: it supplies the kind and
// leaves the account to the role defaults, which both shipped charts carry.
//
// The effect is that an ordinary Swiss setup maps nothing by hand. A code this
// file recognises books correctly on the first sync; a code it does not is
// refused by name, and somebody decides once.
//
// WRITTEN FROM A REAL REGULATION DUMP — the 59 active wage types of an Ason
// sandbox payroll, plus the computed types that appear only in results. It is
// still a CLAIM about what a number means, and the thing that keeps it honest
// is that it cannot silently be wrong: a misfiled kind breaks the identity
// `earning = deduction + net_pay`, and the run is refused with the difference
// rather than posted.

import type { WageTypeKind } from "./schema";

/**
 * Reported in results, and never booked.
 *
 * These do not appear in the wage type master at all — they are figures the
 * engine computes for display: the basis a contribution was calculated on, a
 * subtotal, a day count. `AhvWage`, `AlvWage` and `UvgWage` are each equal to
 * gross, so booking them multiplies a month of salary by four.
 *
 * They are listed rather than inferred because they are the one group the
 * number bands below cannot classify: 5001 is a basis and 5010 is a real
 * deduction, and nothing about the numbers says which is which.
 */
const NOT_BOOKED = new Set([
  "1", // SVDays — a day count, reported with valueType "Money"
  "2", // SVDaysAccumulated
  "5000", // GrossWage — a total
  "5001", // AhvWage — the basis AHV was computed on, equal to gross
  "5002", // AlvWage
  "5003", // AlvzWage
  "5004", // UvgWage
  "5005", // UvgzWage
  "5006", // KtgWage
  "5007", // BvgWage
  "5008", // QstWage
  "5999", // TotalEmployeeContributions — a subtotal
  "6600", // Payment — the same money as NetWage, said again
  "6605", // WageGarnishment — part of net redirected, not extra money
  "6599", // CompensationRoundingOfWagesPaid — the ledger books rounding itself
  "6599.9", // EmployeePaidInCash — a payout method, not a figure
  "20000", // TotalEmployerWageTypes
  "20001", // SumEmployerContribution
  "20002", // SumEmployerCosts — gross plus employer share, a subtotal
]);

/**
 * The kind for a Swissdec wage type number, or null if this pack does not
 * recognise it.
 *
 * The bands are safe for anything IN the master because the master holds only
 * real wage types — the computed ones above are results-only. So:
 *
 *   1xxx  salary, hourly wage, 13th month, holiday and absence corrections
 *   2xxx  daily allowances — EO, accident, sickness, maternity, paternity
 *   3xxx  child and family allowances
 *   5xxx  withheld from the employee — AHV, ALV, UVG, KTG, BVG, Quellensteuer
 *   6500  NetWage, the one figure that is what they are actually paid
 *   9xxx  the employer's own share, expensed and owed from one figure
 *
 * A number outside them returns null and the run is refused naming the code,
 * which is the right outcome: an unrecognised wage type is a decision, not a
 * default.
 */
export function swissdecKind(code: string): WageTypeKind | null {
  if (NOT_BOOKED.has(code)) return "ignore";

  const number = Number(code);
  if (!Number.isFinite(number)) return null;

  if (number === 6500) return "net_pay";
  if (number >= 1000 && number < 4000) return "earning";
  if (number >= 5010 && number < 6000) return "deduction";
  if (number >= 9000 && number < 10000) return "employer_cost";
  return null;
}
