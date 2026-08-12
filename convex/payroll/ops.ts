// Payroll, as the books see it.
//
// The engine computes; the ledger records. That split is the whole design and
// it is worth being blunt about why: Swiss payroll is a Swissdec-certified
// domain — AHV/ALV/UVG/KTG rates, BVG, Quellensteuer tariffs across 26 cantons,
// ELM declarations, recertified every version — and an ounce of that arithmetic
// living here would make this repo responsible for all of it. So NOTHING in
// this file computes a wage, a contribution or a tax. It takes figures somebody
// else is certified to produce and turns them into a journal entry that ties to
// them exactly, or refuses.
//
// What the ledger contributes is the one thing no payroll engine has: the
// account. Ason's API — the intended source, see `ason.ts` — carries wage type
// numbers, names, collectors and clusters, and no general ledger account
// anywhere in it. Correctly so: an account is a fact about these books. The
// mapping from their code to our account is therefore the module's only piece
// of real configuration, and a run naming a code with no mapping is refused
// rather than posted somewhere plausible.
//
// The identity every run must satisfy:
//
//     earning  =  deduction + net_pay
//
// What a person earned is what was withheld plus what they were paid. The
// employer's share does not appear because `employer_cost` books both sides of
// itself — expensed and owed, from one figure — and cancels out.
//
// It is checked HERE, before `postEntry` would catch the same imbalance, so the
// error can say "a base or a total is mapped as if it were an amount" instead
// of "debits and credits do not balance". Within a few rappen per employee the
// difference is Swiss rounding and books to its own line; beyond that the run
// is refused. See `roundingTolerance`.

import type { Doc, Id } from "../_generated/dataModel";
import { fail } from "../lib/errors";
import { assertDate, endOfMonth, MONTH_RE } from "../lib/dates";
import { newId } from "../lib/ids";
import { assertInteger, formatMinor, minorUnitExponent } from "../lib/money";
import { asObject, bool, enumOf, optStr, rejectUnknown, requireKeyShape, str } from "../lib/request";
import { audit } from "../model/audit";
import { loadEntity, requireScope, type ReadCtx, type WriteCtx } from "../model/context";
import { matches, pageOf, readLimit } from "../model/paginate";
import { postEntry, reverseEntry, type PostingLine } from "../model/posting";
import { resolveAccount } from "../model/resolve";
import { journalEntryOut } from "../model/serialize";
import type { OpInput } from "../ops/types";
import { DEBIT_KINDS, WAGE_TYPE_KINDS, type WageTypeKind } from "./schema";
import { swissdecKind } from "./swissdec";

/** What a caller sends, and the only shape this API takes. Vendor dialects are
 *  a connector's job — see `connectors/ason/`. */
type Component = {
  code: string;
  description?: string;
  amount: number;
  employee?: string;
  employee_name?: string;
};

/**
 * How far a run may miss the identity before it is refused.
 *
 * Swiss payroll rounds the PAYOUT to five rappen (Rappenrundung), so what was
 * withheld plus what was paid misses gross by a rappen or two per person — a
 * real January in Ason: 8 000.00 gross, 800.22 withheld, 7 199.80 paid, and
 * 7 199.78 nowhere in sight. Refusing that would refuse every correct Swiss
 * payroll there has ever been.
 *
 * So a difference inside this bound is booked to a rounding account and named
 * on the run. Outside it, the run is still refused — the bound is what keeps
 * this a rounding line rather than a plug that can absorb a missing wage type.
 * Five minor units per employee, which is exactly one rounding step each.
 */
function roundingTolerance(currency: string, headcount: number): number {
  const step = Math.max(1, 5 * 10 ** (minorUnitExponent(currency) - 2));
  return step * Math.max(1, headcount);
}

/** Where a kind's account comes from when the caller does not name one. The
 *  roles are already on both shipped charts of accounts — 5000/2206 in the
 *  Swiss one — so a Swiss entity can map a wage type without knowing its own
 *  account codes. */
const DEFAULT_ACCOUNT_ROLE: Record<WageTypeKind, string | null> = {
  earning: "role:payroll_expense",
  employer_cost: "role:payroll_expense",
  deduction: "role:payroll_liabilities",
  net_pay: "role:payroll_liabilities",
  ignore: null,
};

/** Where an `employer_cost` is owed once expensed. */
const DEFAULT_CONTRA_ROLE = "role:payroll_liabilities";

/** Where a rounding difference lands. Both shipped charts carry the role —
 *  6960 Rundungsdifferenzen in Switzerland, 7250 in the US — so this needs no
 *  configuration in the ordinary case. */
const DEFAULT_ROUNDING_ROLE = "role:rounding_difference";

const KIND_LABEL: Record<WageTypeKind, string> = {
  earning: "Gross pay and allowances — expensed",
  employer_cost: "Employer social insurance and pension — expensed and owed, from one figure",
  deduction: "Withheld from the employee — owed onward",
  net_pay: "Payable to the employee",
  ignore: "Reported by the engine and not booked — a base, a total or a day count",
};

/** What each kind does to the books, for the listing and the UI. */
const KIND_POSTS: Record<WageTypeKind, "debit" | "credit" | "both" | "none"> = {
  earning: "debit",
  employer_cost: "both",
  deduction: "credit",
  net_pay: "credit",
  ignore: "none",
};

// ------------------------------------------------------------- serialization

function wageTypeOut(w: Doc<"payrollWageTypes">) {
  return {
    id: w.publicId,
    object: "payroll_wage_type",
    code: w.code,
    name: w.name,
    kind: w.kind,
    // `?? "credit"` covers the legacy `employer_liability` — see schema.ts.
    posts: KIND_POSTS[w.kind as WageTypeKind] ?? "credit",
    account_code: w.accountCode,
    contra_account_code: w.contraAccountCode,
    is_active: w.isActive,
  };
}

function runOut(r: Doc<"payrollRuns">) {
  return {
    id: r.publicId,
    object: "payroll_run",
    period: r.period,
    pay_date: r.payDate,
    status: r.status,
    currency: r.currency,
    headcount: r.headcount,
    gross: r.gross,
    gross_formatted: formatMinor(r.gross, r.currency),
    employer_cost: r.employerCost,
    deductions: r.deductions,
    net: r.net,
    net_formatted: formatMinor(r.net, r.currency),
    /** Rappenrundung, named rather than absorbed. Zero on most runs. */
    rounding: r.rounding ?? 0,
    rounding_account_code: r.roundingAccountCode,
    /** What the run costs the company: gross plus the employer's own share. The
     *  figure a P&L shows and the one nobody can read off a payslip. */
    total_cost: r.gross + r.employerCost,
    total_cost_formatted: formatMinor(r.gross + r.employerCost, r.currency),
    memo: r.memo,
    provider: r.provider,
    provider_reference: r.providerReference,
    external_id: r.externalId,
    components: r.components.map((c) => ({
      code: c.code,
      name: c.name,
      kind: c.kind,
      account_code: c.accountCode,
      contra_account_code: c.contraAccountCode,
      amount: c.amount,
      employee: c.employeeExternalId,
      employee_name: c.employeeName,
    })),
    created_by: r.createdBy,
    created_at: new Date(r.createdAt).toISOString(),
  };
}

// -------------------------------------------------------------- wage types

export async function listWageTypes(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);

  const rows = (
    await ctx.db
      .query("payrollWageTypes")
      .withIndex("by_entity", (q) => q.eq("entityId", entity._id))
      .collect()
  ).sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));

  return {
    object: "list",
    entity: entity.publicId,
    data: rows.map(wageTypeOut),
    kinds: WAGE_TYPE_KINDS.map((kind) => ({
      kind,
      posts: KIND_POSTS[kind],
      description: KIND_LABEL[kind],
      default_account: DEFAULT_ACCOUNT_ROLE[kind],
    })),
    hint:
      rows.length === 0
        ? "Nothing overridden, which is the ordinary case. Swissdec's own wage type numbers are " +
          "understood without any setup — this table is for changing where one of them books " +
          '(POST {"code":"9500","kind":"employer_cost","account":"5700"}) or for a code your ' +
          "payroll invented."
        : "POST the same code again to change its account or kind; the mapping is an upsert. " +
          "Codes NOT listed here still book — by Swissdec's numbering.",
  };
}

const WAGE_TYPE_FIELDS = ["code", "name", "kind", "account", "contra_account", "is_active"] as const;

export async function upsertWageType(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const body = asObject(input.body);
  rejectUnknown(body, WAGE_TYPE_FIELDS, "POST /v1/entities/{entity}/payroll/wage-types");

  const code = str(body, "code", { max: 60 }).trim();
  const kind = enumOf(body, "kind", WAGE_TYPE_KINDS);

  // `ignore` books nothing, so it has nowhere to book it to. Naming an account
  // on one is refused rather than stored and never used — a mapping that shows
  // an account it will never post to is a mapping that will be misread.
  if (kind === "ignore" && optStr(body, "account") !== undefined) {
    fail("invalid_field", "An ignored wage type does not post, so it cannot have an account.", {
      field: "account",
      hint: "Drop `account`, or give this code a kind that books — earning, employer_cost, deduction, employer_liability or net_pay.",
    });
  }

  const defaultRole = DEFAULT_ACCOUNT_ROLE[kind];
  const account =
    kind === "ignore"
      ? undefined
      : await resolveAccount(ctx, entity._id, optStr(body, "account") ?? defaultRole!, "account");

  // The employer's share is a cost AND a liability, from one figure — see the
  // kind's own note in schema.ts. The contra is where the liability lands.
  const contraRef = optStr(body, "contra_account");
  if (contraRef !== undefined && kind !== "employer_cost") {
    fail("invalid_field", "`contra_account` only applies to an employer_cost wage type.", {
      field: "contra_account",
      hint: "Every other kind books one side, so there is no second account to name.",
    });
  }
  const contra =
    kind === "employer_cost"
      ? await resolveAccount(ctx, entity._id, contraRef ?? DEFAULT_CONTRA_ROLE, "contra_account")
      : undefined;

  const existing = await ctx.db
    .query("payrollWageTypes")
    .withIndex("by_entity_code", (q) => q.eq("entityId", entity._id).eq("code", code))
    .unique();

  const fields = {
    code,
    name: str(body, "name", { max: 200 }),
    kind,
    accountId: account?._id,
    accountCode: account?.code,
    contraAccountId: contra?._id,
    contraAccountCode: contra?.code,
    isActive: bool(body, "is_active", true),
  };

  // An UPSERT, because the caller is usually syncing a wage type master rather
  // than authoring one. Ason's list of active wage types changes when the
  // company's does, and a sync that had to know which codes it had already sent
  // would be a sync that gets it wrong once and then posts to the wrong account
  // every month after.
  const id = existing
    ? (await ctx.db.patch(existing._id, fields), existing._id)
    : await ctx.db.insert("payrollWageTypes", {
        publicId: newId("payrollWageType"),
        entityId: entity._id,
        createdAt: ctx.now,
        ...fields,
      });

  const row = (await ctx.db.get(id))!;
  await audit(ctx, {
    entityId: entity._id,
    action: existing ? "payroll.wage_type.update" : "payroll.wage_type.create",
    resourceType: "payroll_wage_type",
    resourceId: row.publicId,
    summary:
      kind === "ignore"
        ? `Wage type ${code} is reported and not booked.`
        : `Wage type ${code} (${kind}) posts to ${account!.code}` +
          (contra ? ` and ${contra.code}` : "") + ".",
  });

  return wageTypeOut(row);
}

export async function deleteWageType(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const code = input.params.code;

  const row = await ctx.db
    .query("payrollWageTypes")
    .withIndex("by_entity_code", (q) => q.eq("entityId", entity._id).eq("code", code))
    .unique();
  if (!row) fail("not_found", `No wage type "${code}" is mapped on this entity.`);

  // Runs already posted are untouched. They carry the account code they used at
  // the time, so removing a mapping changes what the NEXT run may name and
  // rewrites no history — which is the only behaviour a ledger can offer.
  await ctx.db.delete(row._id);
  await audit(ctx, {
    entityId: entity._id,
    action: "payroll.wage_type.delete",
    resourceType: "payroll_wage_type",
    resourceId: row.publicId,
    summary: `Removed the mapping for wage type ${code}.`,
  });

  return { id: row.publicId, object: "payroll_wage_type", deleted: true, code };
}

// -------------------------------------------------------------------- runs

export async function listRuns(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const q = input.query;

  let rows = await ctx.db
    .query("payrollRuns")
    .withIndex("by_entity", (qq) => qq.eq("entityId", entity._id))
    .collect();

  if (q.period) rows = rows.filter((r) => r.period === q.period);
  if (q.status) rows = rows.filter((r) => r.status === q.status);
  if (q.search) rows = rows.filter((r) => matches(q.search, r.period, r.memo, r.providerReference, r.externalId));

  // Newest period first, and newest run first within a period — a correction
  // run posted after the month closed belongs above the run it corrects.
  rows.sort((a, b) => b.period.localeCompare(a.period) || b.createdAt - a.createdAt);

  const page = pageOf(rows, readLimit(q), q.cursor, (r) => r.publicId);
  return {
    object: "list",
    entity: entity.publicId,
    data: page.data.map(runOut),
    page: page.page,
  };
}

export async function getRun(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const run = await loadRun(ctx, entity._id, input.params.runId);

  const entry = await ctx.db.get(run.journalEntryId);
  const lines = entry
    ? await ctx.db
        .query("journalLines")
        .withIndex("by_entry", (q) => q.eq("journalEntryId", entry._id))
        .collect()
    : [];

  return {
    ...runOut(run),
    journal_entry: entry ? journalEntryOut(entry, lines) : undefined,
  };
}

const RUN_FIELDS = [
  "period", "pay_date", "memo", "external_id", "provider", "provider_reference",
  "components", "totals", "rounding_account",
] as const;

const COMPONENT_FIELDS = ["code", "description", "amount", "employee", "employee_name"] as const;

export async function createRun(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const body = asObject(input.body);
  rejectUnknown(body, RUN_FIELDS, "POST /v1/entities/{entity}/payroll/runs");

  const period = str(body, "period", { max: 7 });
  if (!MONTH_RE.test(period)) {
    fail("invalid_field", `"${period}" is not a month.`, {
      field: "period",
      hint: "The period the work was done in, as YYYY-MM — 2026-07.",
    });
  }
  const payDate = assertDate(body.pay_date ?? endOfMonth(period), "pay_date");
  const currency = entity.functionalCurrency;

  const externalId = optStr(body, "external_id");
  if (externalId) {
    const clash = await ctx.db
      .query("payrollRuns")
      .withIndex("by_entity_external", (q) => q.eq("entityId", entity._id).eq("externalId", externalId))
      .unique();
    if (clash) {
      fail("conflict", `A payroll run with external_id "${externalId}" already exists (${clash.publicId}).`, {
        field: "external_id",
        hint: "Payroll is the one document type most likely to be imported twice. Reuse the engine's own run id here and a retry is safe.",
      });
    }
  }

  const provider = optStr(body, "provider", { max: 60 });
  const providerReference = optStr(body, "provider_reference", { max: 200 });
  const components = parseComponents(body.components);

  // ------------------------------------------------------ resolve the mapping

  const mapping = new Map(
    (
      await ctx.db
        .query("payrollWageTypes")
        .withIndex("by_entity", (q) => q.eq("entityId", entity._id))
        .collect()
    ).map((w) => [w.code, w] as const),
  );

  // A code with no row falls back to what its SWISSDEC NUMBER means — 5010 is
  // the employee's AHV contribution for every Swiss company on Ason, so the
  // kind is knowable in advance even though the account never is. That is what
  // makes an ordinary Swiss payroll need no setup at all: the pack supplies the
  // kind, the kind's role supplies the account, and the mapping table is left
  // for the codes a company invented itself.
  const fallback = new Map<string, WageTypeKind>();
  const unmapped: string[] = [];
  for (const code of new Set(components.map((c) => c.code))) {
    if (mapping.has(code)) continue;
    const kind = swissdecKind(code);
    if (kind) fallback.set(code, kind);
    else unmapped.push(code);
  }

  if (unmapped.length > 0) {
    fail("invalid_field", `${unmapped.length} wage type(s) in this run are not recognised.`, {
      field: "components",
      hint:
        `Map each one with POST /v1/entities/${entity.publicId}/payroll/wage-types ` +
        `{"code":"${unmapped[0]}","name":"…","kind":"earning|employer_cost|deduction|net_pay|ignore"}. ` +
        "Swissdec's own numbers are understood without setup, so a code reaching this message is one " +
        "your payroll invented — which side it lands on is a decision nothing here should guess at.",
      details: { unmapped },
    });
  }

  // Accounts for the codes the pack answered for. Resolved once per kind rather
  // than once per code, because they all point at the same two roles.
  const accountForKind = new Map<WageTypeKind, Doc<"accounts"> | null>();
  for (const kind of new Set(fallback.values())) {
    const role = DEFAULT_ACCOUNT_ROLE[kind];
    accountForKind.set(kind, role ? await resolveAccount(ctx, entity._id, role, "components") : null);
  }
  const contraAccount = [...fallback.values()].includes("employer_cost")
    ? await resolveAccount(ctx, entity._id, DEFAULT_CONTRA_ROLE, "components")
    : null;

  const resolved = components.map((c) => {
    const wageType = mapping.get(c.code);
    if (wageType) {
      return {
        code: wageType.code,
        name: c.description ?? wageType.name,
        kind: wageType.kind as WageTypeKind,
        accountId: wageType.accountId,
        accountCode: wageType.accountCode,
        contraAccountId: wageType.contraAccountId,
        contraAccountCode: wageType.contraAccountCode,
        amount: c.amount,
        employeeExternalId: c.employee,
        employeeName: c.employee_name,
      };
    }
    const kind = fallback.get(c.code)!;
    const account = accountForKind.get(kind) ?? undefined;
    return {
      code: c.code,
      name: c.description ?? c.code,
      kind,
      accountId: account?._id,
      accountCode: account?.code,
      contraAccountId: kind === "employer_cost" ? contraAccount?._id : undefined,
      contraAccountCode: kind === "employer_cost" ? contraAccount?.code : undefined,
      amount: c.amount,
      employeeExternalId: c.employee,
      employeeName: c.employee_name,
    };
  });

  const totalOf = (kind: WageTypeKind) =>
    resolved.filter((c) => c.kind === kind).reduce((sum, c) => sum + c.amount, 0);

  const gross = totalOf("earning");
  const employerCost = totalOf("employer_cost");
  const deductions = totalOf("deduction");
  const net = totalOf("net_pay");

  const employees = new Set(
    resolved.map((c) => c.employeeExternalId).filter((id): id is string => Boolean(id)),
  );
  const headcount = employees.size;

  // THE IDENTITY. `employer_cost` books both sides from one figure, so it
  // cancels out of this and what is left is the plain statement that what a
  // person earned is what was withheld plus what they were paid.
  const owed = deductions + net;
  const difference = owed - gross;
  const tolerance = roundingTolerance(currency, headcount);

  if (Math.abs(difference) > tolerance) {
    fail("unbalanced_entry", "This payroll run does not add up.", {
      field: "components",
      hint:
        `Gross pay is ${formatMinor(gross, currency)}, but deductions ` +
        `${formatMinor(deductions, currency)} plus net pay ${formatMinor(net, currency)} ` +
        `comes to ${formatMinor(owed, currency)} — a difference of ` +
        `${formatMinor(difference, currency)}, which is more than the ` +
        `${formatMinor(tolerance, currency)} of rounding ${headcount || 1} employee(s) can explain. ` +
        "Usually a wage type is mapped to the wrong kind, or a base or total is mapped as if it " +
        "were an amount — check that every code booking a figure is one the payslip actually pays.",
      details: {
        gross, employer_cost: employerCost, deductions, net_pay: net,
        difference, tolerance, headcount, currency,
      },
    });
  }

  // Inside the bound it is Rappenrundung, and it gets a line of its own.
  let roundingAccount = null;
  if (difference !== 0) {
    roundingAccount = await resolveAccount(
      ctx,
      entity._id,
      optStr(body, "rounding_account") ?? DEFAULT_ROUNDING_ROLE,
      "rounding_account",
    );
  }

  // The engine's own totals, if the caller sent them. This is the one check
  // worth more than all the others: it proves the figures that reached the
  // books are the figures on the payslips, and it is the reason nothing here
  // recomputes anything.
  assertTies(body.totals, { gross, net, total_cost: gross + employerCost }, currency);

  // ---------------------------------------------------------------- posting

  // Aggregated per wage type, NOT per employee. A journal entry is a summary of
  // what moved; the per-employee detail is on the run, where it can be read
  // without making the general ledger a payslip register. A hundred-employee
  // month is a dozen lines here and a hundred rows there.
  const byLine = new Map<string, PostingLine>();
  const add = (key: string, line: PostingLine) => {
    const existing = byLine.get(key);
    if (existing) existing.amount += line.amount;
    else byLine.set(key, line);
  };

  for (const c of resolved) {
    if (c.kind === "ignore") continue;
    const sign = DEBIT_KINDS.includes(c.kind) ? 1 : -1;
    add(`${c.code}:own`, {
      accountId: c.accountId!,
      accountCode: c.accountCode!,
      description: `${c.name} (${c.code})`,
      amount: sign * c.amount,
      currency,
    });
    // The other half of an employer cost: expensed above, owed here.
    if (c.kind === "employer_cost" && c.contraAccountId) {
      add(`${c.code}:contra`, {
        accountId: c.contraAccountId,
        accountCode: c.contraAccountCode!,
        description: `${c.name} (${c.code}) — owed`,
        amount: -c.amount,
        currency,
      });
    }
  }

  if (roundingAccount && difference !== 0) {
    add("__rounding", {
      accountId: roundingAccount._id,
      accountCode: roundingAccount.code,
      description: "Rappenrundung — rounding of net pay",
      amount: difference,
      currency,
    });
  }

  const lines = [...byLine.values()].filter((l) => l.amount !== 0);
  if (lines.length === 0) {
    fail("invalid_field", "Every wage type in this run is ignored — there is nothing to post.", {
      field: "components",
      hint: "At least one code must map to a kind that books. Check the mapping at GET .../payroll/wage-types.",
    });
  }

  const memo = optStr(body, "memo", { max: 4000 }) ?? `Payroll ${period}`;
  const { entry, lines: entryLines } = await postEntry(ctx, {
    entity,
    date: payDate,
    memo,
    sourceType: "payroll_run",
    lines,
  });

  const publicId = newId("payrollRun");
  const runId = await ctx.db.insert("payrollRuns", {
    publicId,
    entityId: entity._id,
    period,
    payDate,
    currency,
    components: resolved.map(({ accountId: _a, contraAccountId: _c, ...rest }) => rest),
    gross,
    employerCost,
    deductions,
    net,
    rounding: difference,
    roundingAccountCode: roundingAccount?.code,
    headcount,
    memo: optStr(body, "memo", { max: 4000 }),
    provider,
    providerReference,
    externalId,
    status: "posted",
    journalEntryId: entry._id,
    createdBy: ctx.actor,
    createdAt: ctx.now,
  });
  await ctx.db.patch(entry._id, { sourceId: publicId });

  await audit(ctx, {
    entityId: entity._id,
    action: "payroll.run.create",
    resourceType: "payroll_run",
    resourceId: publicId,
    summary:
      `Posted payroll for ${period}: ${formatMinor(gross, currency)} gross, ` +
      `${formatMinor(net, currency)} net, ${headcount} employee(s)` +
      (difference !== 0 ? `, ${formatMinor(difference, currency)} rounding` : "") + ".",
  });

  return {
    ...runOut((await ctx.db.get(runId))!),
    journal_entry: journalEntryOut((await ctx.db.get(entry._id))!, entryLines),
  };
}

export async function voidRun(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const run = await loadRun(ctx, entity._id, input.params.runId);
  if (run.status === "void") fail("already_void", "This payroll run is already void.");

  const body = asObject(input.body ?? {});
  rejectUnknown(body, ["reason", "date"], "POST /v1/entities/{entity}/payroll/runs/{run}/void");

  const entry = await ctx.db.get(run.journalEntryId);
  let reversal = null;
  if (entry && entry.status !== "void") {
    const r = await reverseEntry(ctx, entity, entry.publicId, {
      date: body.date === undefined ? undefined : assertDate(body.date, "date"),
      memo: `Void payroll run ${run.publicId}${optStr(body, "reason") ? ` — ${optStr(body, "reason")}` : ""}`,
    });
    reversal = journalEntryOut(r.entry, r.lines);
  }

  await ctx.db.patch(run._id, { status: "void" });
  await audit(ctx, {
    entityId: entity._id,
    action: "payroll.run.void",
    resourceType: "payroll_run",
    resourceId: run.publicId,
    summary: `Voided payroll run for ${run.period}.`,
    metadata: optStr(body, "reason") ? { reason: optStr(body, "reason")! } : undefined,
  });

  return {
    ...runOut((await ctx.db.get(run._id))!),
    reversal_journal_entry: reversal,
  };
}

// ------------------------------------------------------------------ helpers

async function loadRun(ctx: ReadCtx, entityId: Id<"entities">, publicId: string) {
  const run = await ctx.db
    .query("payrollRuns")
    .withIndex("by_public_id", (q) => q.eq("publicId", publicId))
    .unique();
  if (!run || run.entityId !== entityId) {
    fail("not_found", `No payroll run "${publicId}" on this entity.`);
  }
  return run;
}

function employeeKey(value: string | undefined, field: string): string | undefined {
  return value === undefined ? undefined : requireKeyShape(value, field);
}

function parseComponents(raw: unknown): Component[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    fail("invalid_field", "`components` must be a non-empty array.", {
      field: "components",
      hint: 'Each one is {"code":"1000","amount":850000,"employee":"emp_7"} — amounts in minor units, positive as the payslip states them.',
    });
  }
  return raw.map((entry, i) => {
    const where = `components[${i}]`;
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      fail("invalid_field", `\`${where}\` must be an object.`, { field: where });
    }
    const component = entry as Record<string, unknown>;
    rejectUnknown(component, COMPONENT_FIELDS, "components[]");
    return {
      code: str(component, "code", { max: 60 }).trim(),
      description: optStr(component, "description", { max: 200 }),
      amount: assertInteger(component.amount, `${where}.amount`),
      // The other side of the employee join. Guarded for the same reason the
      // employee's own external_id is: a label here posts a run whose figures
      // belong to nobody, and `employee_name` is the field that wants the name.
      employee: employeeKey(optStr(component, "employee", { max: 120 }), `${where}.employee`),
      employee_name: optStr(component, "employee_name", { max: 200 }),
    };
  });
}

/**
 * The engine's totals against ours.
 *
 * Optional, and worth sending every time. The module's whole claim is that it
 * records rather than computes, and the only way to demonstrate that at the
 * boundary is to take the payroll engine's own summary figures and refuse the
 * run if what we derived from the detail disagrees with them by a rappen.
 */
function assertTies(raw: unknown, actual: Record<string, number>, currency: string): void {
  if (raw === undefined || raw === null) return;
  const totals = asObject(raw, "`totals`");
  rejectUnknown(totals, ["gross", "net", "total_cost"], "totals");

  for (const [field, ours] of Object.entries(actual)) {
    const claimed = totals[field];
    if (claimed === undefined) continue;
    const expected = assertInteger(claimed, `totals.${field}`);
    if (expected !== ours) {
      fail("invalid_field", `The run's ${field.replace("_", " ")} does not match the figure you sent.`, {
        field: `totals.${field}`,
        hint:
          `The components add up to ${formatMinor(ours, currency)}; \`totals.${field}\` says ` +
          `${formatMinor(expected, currency)}. Nothing is posted. Either a wage type is missing from ` +
          "`components`, or one is mapped to a kind that puts it in a different total.",
        details: { field, engine: expected, components: ours, difference: expected - ours, currency },
      });
    }
  }
}
