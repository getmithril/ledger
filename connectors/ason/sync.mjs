// One sync: Ason's computed results → journal entries in Ledger.
//
// Read-only against Ason. Every call is a GET; nothing here creates, changes or
// deletes anything in the payroll engine, and that is a property worth keeping
// deliberately rather than by accident — a cron that can only read cannot
// close a month at 3am because a filter was wrong.
//
// IT IS NO LONGER TRUE OF THE TOKEN, and pretending otherwise would be the
// dangerous kind of stale comment. The Payroll screens in `web/` write to Ason
// with the same credential: hire, fix, recalculate, close, pay out. What
// remains true, and is the reason this file is still GET-only, is that the
// UNATTENDED path cannot. A person pressing a button is a different risk from a
// schedule nobody is watching, and only one of them gets write access here.
//
// The shape of a sync:
//
//   1. resolve the tenant and payroll
//   2. refresh the employee list and what each of them is missing
//   3. check every wage type that carries a figure has a mapping
//   4. post each period that is not already in the books
//
// Step 3 usually passes with nothing configured. Swissdec numbers its wage
// types to a convention and the ledger ships that convention, so 5010 is the
// employee's AHV contribution without anybody saying so. What reaches the
// unmapped list is a code the company invented, and that is a decision worth
// stopping for.

import { componentsFrom, grossFrom } from "./components.mjs";

/** Ason's period name is already `YYYY-MM`, which is the ledger's period too. */
function periodOf(set) {
  if (typeof set.periodName === "string" && /^\d{4}-\d{2}$/.test(set.periodName)) return set.periodName;
  // Falling back to the start date rather than to today: a period is a fact
  // about the payroll, and inventing one from the clock would file January in
  // whatever month the sync happened to run.
  if (typeof set.periodStart === "string") return set.periodStart.slice(0, 7);
  return null;
}

/** The last day of a period, as the pay date, when Ason does not say. */
function lastDayOf(period) {
  const [y, m] = period.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/**
 * A stable id for a period, so a second sync is a no-op rather than a second
 * month of salary. Keyed on the payroll and the period rather than on the
 * payrun job: Ason runs a job PER EMPLOYEE, so there is no single job id that
 * identifies the month.
 */
export function runExternalId(payrollId, period) {
  return `ason:${payrollId}:${period}`;
}

/**
 * @param {object} options
 * @param {any} options.ason      An `AsonClient`, or anything with its GETs.
 * @param {any} options.ledger    A `LedgerClient`, or anything with its four
 *                                methods — the web app passes one that calls
 *                                Ledger with the signed-in person's key.
 * @param {string} [options.tenantId]   Defaults to the first visible tenant.
 * @param {string} [options.payrollId]  Defaults to the first payroll on it.
 * @param {boolean} [options.dryRun]
 * @param {(line: string) => void} [options.log]
 * @param {string[]} [options.only]  Periods to consider, as YYYY-MM. Everything
 *                                   else is skipped with a reason. Absent means
 *                                   every period the engine has computed, which
 *                                   is what a cron wants; the payroll screens
 *                                   pass one, because importing a month is a
 *                                   thing somebody does to THAT month.
 * @param {boolean} [options.employeesOnly]  Stop after the people. "Refresh who
 *                                   is on the payroll and what they are missing"
 *                                   is a question asked far more often than
 *                                   "post a month", and it must not be able to
 *                                   post one by accident.
 */
export async function sync({
  ason,
  ledger,
  tenantId,
  payrollId,
  dryRun = false,
  only,
  employeesOnly = false,
  log = () => {},
}) {
  const report = {
    tenant: null, payroll: null,
    employees: { seen: 0, blocked: 0 },
    wageTypes: { mapped: 0, unmapped: [] },
    periods: [], posted: [], skipped: [], failed: [],
    dryRun,
  };

  // ------------------------------------------------------- 1. what we are on

  const tenants = await ason.listTenants();
  const tenant = tenantId ? tenants.find((t) => t.id === tenantId) : tenants[0];
  if (!tenant) {
    throw new Error(
      tenantId
        ? `No Ason tenant ${tenantId}. Visible tenants: ${tenants.map((t) => `${t.identifier} (${t.id})`).join(", ") || "none"}.`
        : "This Ason token can see no tenants.",
    );
  }
  report.tenant = { id: tenant.id, identifier: tenant.identifier };

  const payrolls = await ason.listPayrolls(tenant.id);
  const payroll = payrollId ? payrolls.find((p) => p.id === payrollId) : payrolls[0];
  if (!payroll) {
    throw new Error(
      `Tenant "${tenant.identifier}" has no payroll${payrollId ? ` ${payrollId}` : ""}. ` +
        "Create one in Ason before syncing — the ledger records payroll, it does not set it up.",
    );
  }
  report.payroll = { id: payroll.id, name: payroll.name };
  log(`Ason: ${tenant.identifier} / ${payroll.name}`);

  // -------------------------------------------------- 2. people and blockers

  const [employees, missing] = await Promise.all([
    ason.listEmployees(tenant.id),
    ason.missingData(tenant.id, payroll.id),
  ]);

  // Keyed by id, so an employee with nothing missing still gets an empty list
  // written — "no blockers" and "not checked" must not look the same.
  const blockersById = new Map(
    missing.map((record) => [
      record.id,
      (record.cases ?? []).map((c) => ({
        name: c.name ?? c.displayName,
        display_name: c.displayName ?? c.name,
      })),
    ]),
  );

  report.employees.seen = employees.length;
  report.employees.blocked = employees.filter((e) => (blockersById.get(e.id) ?? []).length > 0).length;

  for (const employee of employees) {
    const blockers = blockersById.get(employee.id) ?? [];
    if (dryRun) continue;
    await ledger.upsertEmployee({
      external_id: employee.id,
      identifier: employee.identifier,
      first_name: employee.firstName,
      last_name: employee.lastName,
      is_active: employee.status === "Active",
      blockers,
      provider: "ason",
    });
  }
  log(`Employees: ${report.employees.seen} synced, ${report.employees.blocked} blocked`);

  if (employeesOnly) return report;

  // ------------------------------------------------------ 3. the results

  const sets = await ason.payrollResultSets(tenant.id, { payrollId: payroll.id });
  if (sets.length === 0) {
    log("No computed results in this payroll — nothing to post.");
    return report;
  }

  // Ason reports one result set per employee per period. Group them the way the
  // books think: a payroll run is a month, not a person.
  const byPeriod = new Map();
  for (const set of sets) {
    const period = periodOf(set);
    if (!period) continue;
    if (!byPeriod.has(period)) byPeriod.set(period, []);
    byPeriod.get(period).push(set);
  }
  report.periods = [...byPeriod.keys()].sort();

  // ---------------------------------------------- 4. does the mapping cover it

  const mapping = await ledger.wageTypes();
  report.wageTypes.mapped = (mapping.data ?? []).length;

  // ------------------------------------------------------------- 5. post it

  const existing = await ledger.runs("?limit=500");
  const already = new Set((existing.data ?? []).map((r) => r.external_id).filter(Boolean));

  for (const period of report.periods) {
    // A period the caller did not ask for is SKIPPED WITH A REASON rather than
    // filtered out of the report. `report.periods` is what Ason has computed
    // and stays that; what happened to each one is what the screen shows.
    if (only && !only.includes(period)) {
      report.skipped.push({ period, reason: "not requested" });
      continue;
    }

    const externalId = runExternalId(payroll.id, period);
    if (already.has(externalId)) {
      report.skipped.push({ period, reason: "already imported" });
      log(`${period}: already in the books`);
      continue;
    }

    const forPeriod = byPeriod.get(period);
    const components = componentsFrom(forPeriod, (id) => nameOf(employees, id));
    const gross = grossFrom(forPeriod);

    const body = {
      period,
      pay_date: lastDayOf(period),
      external_id: externalId,
      provider: "ason",
      provider_reference: payroll.id,
      memo: `Payroll ${period} — ${payroll.name}`,
      components,
      // Ason's OWN gross, from its collectors rather than from the lines we just
      // imported. The ledger refuses the run if the two disagree by a rappen,
      // which is the only way to show at the boundary that nothing was
      // recomputed on the way through.
      ...(gross === null ? {} : { totals: { gross } }),
    };

    if (dryRun) {
      report.skipped.push({ period, reason: "dry run", employees: forPeriod.length });
      log(`${period}: ${forPeriod.length} employee(s), ${components.length} components — not posted (dry run)`);
      continue;
    }

    try {
      // The external id doubles as the idempotency key: a sync killed between
      // the POST and its response retries onto the same run rather than a
      // second one.
      const run = await ledger.createRun(body, { idempotencyKey: externalId });
      report.posted.push({
        period, run: run.id, gross: run.gross, net: run.net,
        total_cost: run.total_cost, rounding: run.rounding, headcount: run.headcount,
      });
      log(
        `${period}: posted ${run.id} — ${run.total_cost_formatted} total cost, ` +
          `${run.headcount} employee(s)${run.rounding ? `, ${run.rounding} rounding` : ""}`,
      );
    } catch (thrown) {
      // The LEDGER decides what a wage type code means — it ships the Swissdec
      // convention, so the connector cannot know in advance which codes it will
      // not recognise. When it refuses for that reason it names every one, and
      // they are lifted onto the report here rather than re-derived.
      const unrecognised = thrown.body?.details?.unmapped;
      if (Array.isArray(unrecognised)) {
        report.wageTypes.unmapped = unrecognised.map((code) => ({
          code,
          name: nameOfWageType(byPeriod.get(period), code),
        }));
      }
      report.failed.push({ period, error: thrown.message, body: thrown.body });
      log(`${period}: REFUSED — ${thrown.message}`);
    }
  }

  return report;
}

/** The engine's own name for a code, for an error that reads like a payslip
 *  rather than like a number. */
function nameOfWageType(resultSets, code) {
  for (const set of resultSets ?? []) {
    for (const w of set.wageTypeResults ?? []) {
      if (String(w.wageTypeNumber) === code) {
        return (w.wageTypeName ?? code).replace(/^CH\.Swissdec\./, "");
      }
    }
  }
  return code;
}

function nameOf(employees, id) {
  const found = employees.find((e) => e.id === id);
  if (!found) return undefined;
  return [found.firstName, found.lastName].filter(Boolean).join(" ") || found.identifier;
}
