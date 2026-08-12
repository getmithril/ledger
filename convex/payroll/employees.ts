// Who is on the payroll, and what stands between them and being paid.
//
// This file exists because of `blockers`, not because of names. A list of
// employees that these books maintain by hand would be a second, worse copy of
// what the payroll engine already holds — which is why there was no employees
// table here until there was a connector to keep one honest. Everything below
// is written by that connector and refreshed on every sync.
//
// The HISTORY on the detail endpoint is derived, never stored. A person's gross
// for March is on March's run, and copying it onto the person as well would
// create two figures that can disagree — and the one on the employee would be
// the one nobody voids. So the runs are read and grouped on the way out.

import type { Doc, Id } from "../_generated/dataModel";
import { fail } from "../lib/errors";
import { newId } from "../lib/ids";
import { formatMinor } from "../lib/money";
import { asObject, bool, optStr, rejectUnknown, requireKeyShape, str } from "../lib/request";
import { audit } from "../model/audit";
import { loadEntity, requireScope, type ReadCtx, type WriteCtx } from "../model/context";
import { matches } from "../model/paginate";
import type { OpInput } from "../ops/types";
import type { WageTypeKind } from "./schema";

function employeeOut(e: Doc<"payrollEmployees">) {
  return {
    id: e.publicId,
    object: "payroll_employee",
    external_id: e.externalId,
    identifier: e.identifier,
    first_name: e.firstName,
    last_name: e.lastName,
    name: e.name,
    is_active: e.isActive,
    blockers: e.blockers.map((b) => ({ name: b.name, display_name: b.displayName })),
    blocker_count: e.blockers.length,
    provider: e.provider,
    // Null rather than absent when nothing has ever synced. "No blockers" and
    // "never asked" are different answers and a screen has to be able to tell.
    synced_at: e.syncedAt ? new Date(e.syncedAt).toISOString() : null,
  };
}

export async function listEmployees(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const q = input.query;

  let rows = await ctx.db
    .query("payrollEmployees")
    .withIndex("by_entity", (qq) => qq.eq("entityId", entity._id))
    .collect();

  if (q.status === "active") rows = rows.filter((r) => r.isActive);
  if (q.status === "inactive") rows = rows.filter((r) => !r.isActive);
  if (q.blocked === "true") rows = rows.filter((r) => r.blockers.length > 0);
  if (q.search) rows = rows.filter((r) => matches(q.search, r.name, r.identifier, r.externalId));

  // Blocked people first. The list is read to find the work, and the work is
  // the people who cannot be paid — the same reason the banking screen opens
  // on unmatched lines rather than on everything.
  rows.sort(
    (a, b) => b.blockers.length - a.blockers.length || a.name.localeCompare(b.name),
  );

  const blocked = rows.filter((r) => r.blockers.length > 0).length;
  return {
    object: "list",
    entity: entity.publicId,
    data: rows.map(employeeOut),
    summary: {
      total: rows.length,
      active: rows.filter((r) => r.isActive).length,
      blocked,
    },
    hint:
      rows.length === 0
        ? "Nothing synced yet. The connector writes these — see connectors/ason/."
        : blocked > 0
          ? `${blocked} employee(s) cannot be paid until the payroll engine has what it is missing. Fix it there, then sync again.`
          : undefined,
  };
}

export async function getEmployee(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const employee = await loadEmployee(ctx, entity._id, input.params.employeeId);

  // Every posted run this person appears in, newest first. Derived on the way
  // out — see the header.
  const runs = (
    await ctx.db
      .query("payrollRuns")
      .withIndex("by_entity", (q) => q.eq("entityId", entity._id))
      .collect()
  )
    .filter((r) => r.status === "posted")
    .sort((a, b) => b.period.localeCompare(a.period));

  const history = [];
  for (const run of runs) {
    const mine = run.components.filter((c) => c.employeeExternalId === employee.externalId);
    if (mine.length === 0) continue;
    const total = (kind: WageTypeKind) =>
      mine.filter((c) => c.kind === kind).reduce((sum, c) => sum + c.amount, 0);
    history.push({
      run: run.publicId,
      period: run.period,
      pay_date: run.payDate,
      currency: run.currency,
      gross: total("earning"),
      gross_formatted: formatMinor(total("earning"), run.currency),
      employer_cost: total("employer_cost"),
      deductions: total("deduction"),
      net: total("net_pay"),
      net_formatted: formatMinor(total("net_pay"), run.currency),
      components: mine.map((c) => ({
        code: c.code,
        name: c.name,
        kind: c.kind,
        account_code: c.accountCode,
        amount: c.amount,
      })),
    });
  }

  return {
    ...employeeOut(employee),
    history,
    // The engine holds the payslip, the contract and the case history. Said
    // here rather than implied, because the absence of those on this screen is
    // a decision and not an omission.
    note:
      "Payslips, contracts and the dated case history behind these figures live in the payroll engine. These books hold what was posted.",
  };
}

const EMPLOYEE_FIELDS = [
  "external_id", "identifier", "first_name", "last_name", "name",
  "is_active", "blockers", "provider",
] as const;

/**
 * Upsert one employee, by the engine's own id.
 *
 * An upsert rather than create/update because the connector is syncing a list
 * it did not author and cannot be asked to remember what it sent last time.
 * `blockers` is REPLACED wholesale on every call, never merged: a blocker that
 * has been fixed disappears by not being sent, and a merge would make the list
 * only ever grow.
 */
export async function upsertEmployee(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const body = asObject(input.body);
  rejectUnknown(body, EMPLOYEE_FIELDS, "POST /v1/entities/{entity}/payroll/employees");

  // Key-shaped, not label-shaped: this is the value the upsert above matches on
  // and the value run components join to for history. A display string here
  // forks the person into a second row that never matches again.
  const externalId = requireKeyShape(str(body, "external_id", { max: 120 }).trim(), "external_id");
  const firstName = optStr(body, "first_name", { max: 120 });
  const lastName = optStr(body, "last_name", { max: 120 });
  const name =
    optStr(body, "name", { max: 200 }) ??
    ([firstName, lastName].filter(Boolean).join(" ").trim() || externalId);

  const blockers = readBlockers(body.blockers);

  const existing = await ctx.db
    .query("payrollEmployees")
    .withIndex("by_entity_external", (q) => q.eq("entityId", entity._id).eq("externalId", externalId))
    .unique();

  const fields = {
    externalId,
    identifier: optStr(body, "identifier", { max: 120 }),
    firstName,
    lastName,
    name,
    isActive: bool(body, "is_active", true),
    blockers,
    provider: optStr(body, "provider", { max: 60 }),
    syncedAt: ctx.now,
  };

  const id = existing
    ? (await ctx.db.patch(existing._id, fields), existing._id)
    : await ctx.db.insert("payrollEmployees", {
        publicId: newId("payrollEmployee"),
        entityId: entity._id,
        createdAt: ctx.now,
        ...fields,
      });

  const row = (await ctx.db.get(id))!;

  // Only a CHANGE is worth an audit row. A nightly sync that writes "synced
  // Ada Bruggisser" every day buries the day her AHV number went missing under
  // three hundred rows that said nothing.
  const changed =
    !existing ||
    existing.name !== name ||
    existing.isActive !== fields.isActive ||
    existing.blockers.length !== blockers.length ||
    existing.blockers.some((b, i) => b.name !== blockers[i]?.name);

  if (changed) {
    await audit(ctx, {
      entityId: entity._id,
      action: existing ? "payroll.employee.update" : "payroll.employee.create",
      resourceType: "payroll_employee",
      resourceId: row.publicId,
      summary: existing
        ? `Synced ${name}${blockers.length > 0 ? ` — ${blockers.length} thing(s) missing before they can be paid` : ""}.`
        : `Added ${name} to the payroll.`,
    });
  }

  return employeeOut(row);
}

// ------------------------------------------------------------------ helpers

async function loadEmployee(ctx: ReadCtx, entityId: Id<"entities">, ref: string) {
  const byPublicId = await ctx.db
    .query("payrollEmployees")
    .withIndex("by_public_id", (q) => q.eq("publicId", ref))
    .unique();
  if (byPublicId && byPublicId.entityId === entityId) return byPublicId;

  // Also resolvable by the ENGINE's id, because that is the id a connector has
  // in hand and making it look ours up first would be a round trip per person.
  const byExternal = await ctx.db
    .query("payrollEmployees")
    .withIndex("by_entity_external", (q) => q.eq("entityId", entityId).eq("externalId", ref))
    .unique();
  if (byExternal) return byExternal;

  fail("not_found", `No payroll employee "${ref}" on this entity.`, {
    hint: "Use the id this API returned (emp_…) or the payroll engine's own employee id.",
  });
}

function readBlockers(raw: unknown): { name: string; displayName?: string }[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    fail("invalid_field", "`blockers` must be an array.", {
      field: "blockers",
      hint: 'Each one is {"name":"AhvNumber","display_name":"AHV number"} — Ason\'s missing-data cases.',
    });
  }
  return raw.map((entry, i) => {
    if (typeof entry === "string") return { name: entry };
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      fail("invalid_field", `\`blockers[${i}]\` must be an object or a string.`, {
        field: `blockers[${i}]`,
      });
    }
    const blocker = entry as Record<string, unknown>;
    rejectUnknown(blocker, ["name", "display_name"], "blockers[]");
    return {
      name: str(blocker, "name", { max: 200 }),
      displayName: optStr(blocker, "display_name", { max: 200 }),
    };
  });
}
