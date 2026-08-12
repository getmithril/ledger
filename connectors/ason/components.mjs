// Ason's results → the ledger's components.
//
// This USED TO LIVE IN THE LEDGER, as a second accepted body shape on
// `POST /payroll/runs`. It was moved here, and the move is the point: an
// accounting API that knows the name of one payroll vendor has taken on that
// vendor's release schedule. The ledger now accepts one shape — amounts in
// minor units, positive as the payslip states them — and every engine's
// dialect is somebody's connector, which is the same boundary this repo already
// draws for bank feeds.
//
// TWO CONVERSIONS, and they are why this is a file rather than a `.map()`:
//
//   DECIMALS → MINOR UNITS. Ason reports `8500.5`; the ledger takes `850050`
//   and rejects a decimal rather than rounding one, deliberately. So the
//   rounding happens once, here, at the boundary with a system that speaks
//   decimals.
//
//   WAGE TYPE NUMBERS → CODES. Their `wageTypeNumber` is a number and a mapping
//   key is a string. `1000` and `"1000"` resolving to different rows is the
//   kind of bug that posts a month of salary to a suspense account.

/**
 * A decimal from another system, as minor units.
 *
 * `.toFixed(6)` before rounding is not decoration. `8.165 * 100` is
 * `816.4999999999999` in binary floating point, and rounding that directly
 * gives 8.16 where the payslip says 8.17. Collapsing the representation error
 * first, then rounding half away from zero — the rule the ledger uses
 * everywhere — puts the rappen where the engine put it.
 */
export function toMinor(value, factor = 100) {
  const scaled = Number((value * factor).toFixed(6));
  return scaled < 0 ? -Math.round(-scaled) : Math.round(scaled);
}

/**
 * One period's result sets → components.
 *
 * Values keep their sign. A negative figure against an earning is a correction
 * to a previous month and stays a negative earning; flipping it to a deduction
 * would put a salary clawback in the social insurance liability, and the wage
 * type — not the sign — is what says where a figure belongs.
 *
 * Zero-valued wage types are DROPPED. Ason returns the full wage type master
 * for every employee, most of it zero, and carrying those through would bury
 * the dozen lines that moved under a hundred that did not.
 *
 * @param {any[]} resultSets
 * @param {(employeeId: string) => string | undefined} [nameOf]
 */
export function componentsFrom(resultSets, nameOf = () => undefined) {
  const components = [];
  for (const set of resultSets) {
    for (const wageType of set.wageTypeResults ?? []) {
      const amount = toMinor(wageType.value ?? 0);
      if (amount === 0) continue;
      components.push({
        code: String(wageType.wageTypeNumber),
        description: (wageType.wageTypeName ?? "").replace(/^CH\.Swissdec\./, "") || undefined,
        amount,
        employee: set.employeeId,
        employee_name: nameOf(set.employeeId),
      });
    }
  }
  return components;
}

/**
 * Ason's own gross, from its collectors.
 *
 * Worth sending, and the reason the ledger has a `totals` check at all. The
 * collectors are computed by a different part of Ason's engine than the wage
 * types — `GrossSalary` is not a sum of the lines we imported, it is what their
 * regulation says gross is — so agreeing with it is real evidence rather than
 * us agreeing with ourselves. Returns null when the collector is absent, and
 * the ledger simply does not run the check.
 */
export function grossFrom(resultSets) {
  let total = 0;
  let seen = false;
  for (const set of resultSets) {
    for (const collector of set.collectorResults ?? []) {
      if (collector.collectorName !== "CH.Swissdec.GrossSalary") continue;
      total += toMinor(collector.value ?? 0);
      seen = true;
    }
  }
  return seen ? total : null;
}
