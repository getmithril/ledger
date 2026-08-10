// Tax returns, filing periods, and period close.
//
// The return is computed off the ledger's tax lines — the ones the posting
// engine tagged with a tax code, a direction and the net amount they were
// computed on — and then handed to the jurisdiction pack to be laid out. This
// file knows nothing about MWST box 302 or a state's schedule of local
// districts; it knows how to aggregate, and the pack knows what the form looks
// like. That is the seam that makes a third country cheap.
//
// Filing freezes the computed boxes into a snapshot. A later rate correction,
// a re-opened period or a backdated invoice will change what the live
// computation says — and the filed figures must not move with it, because they
// are what was submitted.

import type { Doc, Id } from "../_generated/dataModel";
import { fail } from "../lib/errors";
import { assertDate, monthKey, taxPeriodKey, taxPeriodRange } from "../lib/dates";
import { newId } from "../lib/ids";
import { formatMinor } from "../lib/money";
import { asObject, optStr, rejectUnknown, str } from "../lib/request";
import { getJurisdiction, type TaxAggregate, type TaxAggregateRow } from "../jurisdictions";
import { audit } from "../model/audit";
import { loadEntity, requireCapability, requireScope, type ReadCtx, type WriteCtx } from "../model/context";
import { postEntry } from "../model/posting";
import { requireRole } from "../model/resolve";
import { journalEntryOut, taxFilingOut } from "../model/serialize";
import type { OpInput } from "./types";

async function aggregate(
  ctx: ReadCtx,
  entity: Doc<"entities">,
  from: string,
  to: string,
): Promise<TaxAggregate> {
  const lines = (
    await ctx.db
      .query("journalLines")
      .withIndex("by_entity_date", (q) => q.eq("entityId", entity._id).gte("date", from).lte("date", to))
      .collect()
  ).filter((l) => l.status === "posted");

  const taxCodes = await ctx.db
    .query("taxCodes")
    .withIndex("by_entity", (q) => q.eq("entityId", entity._id))
    .collect();
  const byId = new Map(taxCodes.map((t) => [t._id, t] as const));

  const accounts = await ctx.db
    .query("accounts")
    .withIndex("by_entity", (q) => q.eq("entityId", entity._id))
    .collect();
  const accountById = new Map(accounts.map((a) => [a._id, a] as const));

  const sales = new Map<string, TaxAggregateRow>();
  const purchases = new Map<string, TaxAggregateRow>();
  let untaxedSalesNet = 0;

  const bucket = (map: Map<string, TaxAggregateRow>, code: Doc<"taxCodes">): TaxAggregateRow => {
    const existing = map.get(code.code);
    if (existing) return existing;
    const row: TaxAggregateRow = {
      code: code.code,
      name: code.name,
      kind: code.kind,
      ratePpm: code.ratePpm,
      reclaimable: code.reclaimable,
      reportBox: code.reportBox,
      inputAccountRole: code.inputAccountRole,
      net: 0,
      tax: 0,
    };
    map.set(code.code, row);
    return row;
  };

  // Turnover and tax come from DIFFERENT lines of the same entry, and each is
  // read from exactly one of them. The tax line knows the tax; the revenue or
  // expense line knows the base. Taking the base from both — the tax line
  // carries `taxableBase` too — would double every figure on the return, which
  // is the kind of error that looks plausible right up until it is filed.
  for (const line of lines) {
    const account = accountById.get(line.accountId);
    if (!line.taxCodeId) {
      // Revenue with no tax code at all — surfaced so the return can flag it
      // rather than quietly leaving turnover off the form.
      if (account?.type === "income") untaxedSalesNet += -line.baseAmount;
      continue;
    }
    const code = byId.get(line.taxCodeId);
    if (!code) continue;

    // Reverse-charge tax is declared on the purchase side even though half of
    // it posts as output tax, because that is where the return reports it.
    const onPurchaseSide =
      code.kind === "reverse_charge"
        ? true
        : line.taxDirection === "output"
          ? false
          : line.taxDirection === "input"
            ? true
            : account?.type !== "income";

    const row = bucket(onPurchaseSide ? purchases : sales, code);

    if (line.taxDirection === "output") {
      row.tax += -line.baseAmount;
    } else if (line.taxDirection === "input") {
      // For a reverse charge the input leg is the exact mirror of the output
      // leg already counted above; counting it again would net the entry to
      // zero on a form that must show both sides.
      if (code.kind !== "reverse_charge") row.tax += line.baseAmount;
    } else if (account?.type === "income") {
      row.net += -line.baseAmount;
    } else {
      row.net += line.baseAmount;
    }
  }

  return {
    currency: entity.functionalCurrency,
    from,
    to,
    sales: [...sales.values()],
    purchases: [...purchases.values()],
    untaxedSalesNet,
  };
}

export async function getTaxReturn(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const pack = getJurisdiction(entity.jurisdiction);
  const periodKey = input.params.periodKey ?? input.query.period;
  if (!periodKey) {
    fail("missing_field", "A filing period is required.", {
      field: "period",
      hint: `Use the period key for this entity's ${entity.taxFilingFrequency} cadence, e.g. "2025-Q1" or "2025-03".`,
    });
  }
  const range = taxPeriodRange(periodKey, ctx.today);
  const agg = await aggregate(ctx, entity, range.from, range.to);
  const result = pack.buildTaxReturn(agg, { periodKey, subdivision: entity.subdivision });

  const existing = await ctx.db
    .query("taxFilings")
    .withIndex("by_entity_period", (q) => q.eq("entityId", entity._id).eq("periodKey", periodKey))
    .collect();
  const filed = existing.find((f) => f.status === "filed");

  return {
    object: "tax_return",
    entity: entity.publicId,
    jurisdiction: entity.jurisdiction,
    form: result.formName,
    period: { key: periodKey, from: range.from, to: range.to },
    currency: entity.functionalCurrency,
    scheme: entity.taxScheme,
    boxes: result.boxes.map((b) => ({
      code: b.code,
      label: b.label,
      amount: b.amount,
      amount_formatted: formatMinor(b.amount, entity.functionalCurrency),
      kind: b.kind,
    })),
    net_payable: result.netPayable,
    net_payable_formatted: formatMinor(result.netPayable, entity.functionalCurrency),
    breakdown: {
      sales: agg.sales.map(rowOut(entity.functionalCurrency)),
      purchases: agg.purchases.map(rowOut(entity.functionalCurrency)),
      untaxed_sales_net: agg.untaxedSalesNet,
    },
    notes: result.notes ?? [],
    filed: filed ? taxFilingOut(filed) : null,
    status: filed ? "filed" : "draft",
  };
}

function rowOut(currency: string) {
  return (r: TaxAggregateRow) => ({
    tax_code: r.code,
    name: r.name,
    kind: r.kind,
    rate_ppm: r.ratePpm,
    reclaimable: r.reclaimable,
    report_box: r.reportBox,
    net: r.net,
    tax: r.tax,
    tax_formatted: formatMinor(r.tax, currency),
  });
}

export async function fileTaxReturn(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  requireCapability(ctx, "tax.file");
  const entity = await loadEntity(ctx, input.params.entityId);
  const pack = getJurisdiction(entity.jurisdiction);
  const periodKey = input.params.periodKey;
  const body = asObject(input.body ?? {});
  rejectUnknown(body, ["reference", "note", "post_settlement", "settlement_date"], "POST .../tax/returns/{period}/file");

  const range = taxPeriodRange(periodKey, ctx.today);
  const agg = await aggregate(ctx, entity, range.from, range.to);
  const result = pack.buildTaxReturn(agg, { periodKey, subdivision: entity.subdivision });

  const existing = await ctx.db
    .query("taxFilings")
    .withIndex("by_entity_period", (q) => q.eq("entityId", entity._id).eq("periodKey", periodKey))
    .collect();
  for (const prior of existing.filter((f) => f.status === "filed")) {
    // Re-filing is legitimate (a corrective return), but the earlier submission
    // is kept — it is what the authority holds.
    await ctx.db.patch(prior._id, { status: "superseded" });
  }

  const publicId = newId("taxFiling");
  const filingId = await ctx.db.insert("taxFilings", {
    publicId,
    entityId: entity._id,
    periodKey,
    jurisdiction: entity.jurisdiction,
    status: "filed",
    boxes: result.boxes,
    netPayable: result.netPayable,
    currency: entity.functionalCurrency,
    computedAt: ctx.now,
    filedAt: ctx.now,
    filedBy: ctx.actor,
    reference: optStr(body, "reference"),
    note: optStr(body, "note", { max: 4000 }),
  });

  // Optionally clear the tax accounts into a single settlement liability, which
  // is what makes the next period start from zero and the payment reconcile.
  let settlement = null;
  if (body.post_settlement === true) {
    settlement = await postSettlement(ctx, entity, periodKey, result.netPayable, body.settlement_date as string | undefined);
  }

  await audit(ctx, {
    entityId: entity._id,
    action: "tax_return.file",
    resourceType: "tax_filing",
    resourceId: publicId,
    summary: `Filed ${result.formName}; net ${formatMinor(result.netPayable, entity.functionalCurrency)}.`,
  });

  return {
    ...taxFilingOut((await ctx.db.get(filingId))!),
    superseded: existing.filter((f) => f.status === "filed").map((f) => f.publicId),
    settlement_journal_entry: settlement,
  };
}

async function postSettlement(
  ctx: WriteCtx,
  entity: Doc<"entities">,
  periodKey: string,
  netPayable: number,
  dateRaw?: string,
) {
  const range = taxPeriodRange(periodKey, ctx.today);
  const date = dateRaw ? assertDate(dateRaw, "settlement_date") : range.to;

  const output = await requireRole(ctx, entity._id, "tax_output", "clear output tax at filing");
  const settlementRole = await ctx.db
    .query("accounts")
    .withIndex("by_entity_role", (q) => q.eq("entityId", entity._id).eq("role", "tax_settlement"))
    .first();
  const settlement = settlementRole ?? output;

  // Balances on the tax accounts as at the end of the period.
  const balanceOf = async (accountId: Id<"accounts">) => {
    const lines = await ctx.db
      .query("journalLines")
      .withIndex("by_entity_account_date", (q) =>
        q.eq("entityId", entity._id).eq("accountId", accountId).lte("date", date),
      )
      .collect();
    return lines.filter((l) => l.status === "posted").reduce((a, l) => a + l.baseAmount, 0);
  };

  const inputAccounts = (
    await ctx.db
      .query("accounts")
      .withIndex("by_entity", (q) => q.eq("entityId", entity._id))
      .collect()
  ).filter((a) => a.role === "tax_input" || a.role === "tax_input_capex");

  const lines = [];
  const outputBalance = await balanceOf(output._id);
  if (outputBalance !== 0) {
    lines.push({
      accountId: output._id,
      accountCode: output.code,
      accountRole: output.role,
      description: `Clear output tax for ${periodKey}`,
      amount: -outputBalance,
      currency: entity.functionalCurrency,
    });
  }
  for (const a of inputAccounts) {
    const bal = await balanceOf(a._id);
    if (bal === 0) continue;
    lines.push({
      accountId: a._id,
      accountCode: a.code,
      accountRole: a.role,
      description: `Clear input tax for ${periodKey}`,
      amount: -bal,
      currency: entity.functionalCurrency,
    });
  }

  if (lines.length === 0) return null;

  const netMovement = lines.reduce((a, l) => a + l.amount, 0);
  if (settlement._id === output._id && lines.length === 1) return null;
  lines.push({
    accountId: settlement._id,
    accountCode: settlement.code,
    accountRole: settlement.role,
    description: `${periodKey} tax settlement (net ${netPayable})`,
    amount: -netMovement,
    currency: entity.functionalCurrency,
  });

  const { entry, lines: entryLines } = await postEntry(ctx, {
    entity,
    date,
    memo: `Tax settlement for ${periodKey}`,
    sourceType: "tax_settlement",
    sourceId: periodKey,
    lines,
  });
  return journalEntryOut(entry, entryLines);
}

export async function listTaxFilings(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const rows = await ctx.db
    .query("taxFilings")
    .withIndex("by_entity", (q) => q.eq("entityId", entity._id))
    .collect();
  rows.sort((a, b) => b.periodKey.localeCompare(a.periodKey));
  return { data: rows.map(taxFilingOut) };
}

/** Which filing periods exist, and which are still outstanding. */
export async function listTaxPeriods(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const first = await ctx.db
    .query("journalEntries")
    .withIndex("by_entity_date", (q) => q.eq("entityId", entity._id))
    .order("asc")
    .first();

  const filings = await ctx.db
    .query("taxFilings")
    .withIndex("by_entity", (q) => q.eq("entityId", entity._id))
    .collect();
  const filedKeys = new Set(filings.filter((f) => f.status === "filed").map((f) => f.periodKey));

  const keys: string[] = [];
  if (first) {
    let cursor = first.date;
    const seen = new Set<string>();
    while (cursor <= ctx.today) {
      const key = taxPeriodKey(cursor, entity.taxFilingFrequency);
      if (!seen.has(key)) {
        seen.add(key);
        keys.push(key);
      }
      cursor = nextMonth(cursor);
    }
  }

  return {
    object: "tax_periods",
    entity: entity.publicId,
    frequency: entity.taxFilingFrequency,
    registered: entity.taxRegistered,
    periods: keys.map((key) => {
      const range = taxPeriodRange(key, ctx.today);
      return {
        key,
        from: range.from,
        to: range.to,
        status: filedKeys.has(key) ? "filed" : range.to < ctx.today ? "due" : "in_progress",
      };
    }),
  };
}

function nextMonth(date: string): string {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
}

// ------------------------------------------------------- accounting periods

export async function listPeriods(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const rows = await ctx.db
    .query("periods")
    .withIndex("by_entity_key", (q) => q.eq("entityId", entity._id))
    .collect();
  rows.sort((a, b) => b.key.localeCompare(a.key));
  return {
    data: rows.map((p) => ({
      period: p.key,
      status: p.status,
      note: p.note,
      closed_at: p.closedAt ? new Date(p.closedAt).toISOString() : undefined,
      closed_by: p.closedBy,
    })),
    note: "Periods not listed here are open. A period only gets a row once it has been closed at least once.",
  };
}

export async function closePeriod(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  requireCapability(ctx, "periods.close");
  const entity = await loadEntity(ctx, input.params.entityId);
  const key = input.params.periodKey;
  if (!/^\d{4}-\d{2}$/.test(key)) {
    fail("invalid_period", `"${key}" is not a month period.`, {
      field: "period",
      hint: 'Accounting periods are months, formatted YYYY-MM (e.g. "2025-03").',
    });
  }
  const body = asObject(input.body ?? {});
  rejectUnknown(body, ["note", "force"], "POST .../periods/{period}/close");

  // Refuse to close over unfinished work — a closed period with bank lines
  // still unclassified is a period that will have to be reopened.
  const unmatched = (
    await ctx.db
      .query("bankTransactions")
      .withIndex("by_entity_status", (q) => q.eq("entityId", entity._id).eq("status", "unmatched"))
      .collect()
  ).filter((t) => monthKey(t.date) === key);

  if (unmatched.length > 0 && body.force !== true) {
    fail("conflict", `${unmatched.length} bank line(s) in ${key} are still unclassified.`, {
      hint:
        `Classify them first, or pass {"force": true} if they are genuinely out of scope. ` +
        `List them: GET /v1/entities/${entity.publicId}/bank-transactions?status=unmatched&from=${key}-01`,
      details: { unmatched_count: unmatched.length },
    });
  }

  const existing = await ctx.db
    .query("periods")
    .withIndex("by_entity_key", (q) => q.eq("entityId", entity._id).eq("key", key))
    .unique();

  if (existing?.status === "closed") {
    fail("conflict", `Period ${key} is already closed.`);
  }

  if (existing) {
    await ctx.db.patch(existing._id, {
      status: "closed",
      note: optStr(body, "note", { max: 2000 }),
      closedAt: ctx.now,
      closedBy: ctx.actor,
    });
  } else {
    await ctx.db.insert("periods", {
      entityId: entity._id,
      key,
      status: "closed",
      note: optStr(body, "note", { max: 2000 }),
      closedAt: ctx.now,
      closedBy: ctx.actor,
    });
  }

  await audit(ctx, {
    entityId: entity._id,
    action: "period.close",
    resourceType: "period",
    resourceId: key,
    summary: `Closed accounting period ${key}.`,
  });

  return {
    period: key,
    status: "closed",
    closed_at: new Date(ctx.now).toISOString(),
    forced_over_unmatched: unmatched.length > 0,
    note: "Nothing can be posted into this period until it is reopened.",
  };
}

export async function reopenPeriod(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "admin");
  requireCapability(ctx, "periods.close");
  const entity = await loadEntity(ctx, input.params.entityId);
  const key = input.params.periodKey;
  const body = asObject(input.body ?? {});
  rejectUnknown(body, ["reason"], "POST .../periods/{period}/reopen");

  const existing = await ctx.db
    .query("periods")
    .withIndex("by_entity_key", (q) => q.eq("entityId", entity._id).eq("key", key))
    .unique();
  if (!existing || existing.status === "open") {
    fail("conflict", `Period ${key} is not closed.`);
  }

  await ctx.db.patch(existing._id, { status: "open", closedAt: undefined, closedBy: undefined });
  await audit(ctx, {
    entityId: entity._id,
    action: "period.reopen",
    resourceType: "period",
    resourceId: key,
    summary: `Reopened period ${key}${body.reason ? `: ${body.reason}` : ""}.`,
  });

  const filings = (
    await ctx.db
      .query("taxFilings")
      .withIndex("by_entity", (q) => q.eq("entityId", entity._id))
      .collect()
  ).filter((f) => f.status === "filed" && f.periodKey.startsWith(key.slice(0, 4)));

  return {
    period: key,
    status: "open",
    ...(filings.length
      ? {
          warning:
            "A tax return covering this period has already been filed. The filed figures are frozen; " +
            "any change you post now will not match them, and a corrective return may be required.",
          filed_periods: filings.map((f) => f.periodKey),
        }
      : {}),
  };
}

export { str as _str };
