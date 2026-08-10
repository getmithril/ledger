// Reports.
//
// Every report here is computed from `journalLines` and nothing else. Not from
// invoices, not from a cached balance column, not from a materialized rollup.
// That is a deliberate performance trade — a year of a busy entity is a scan —
// and it buys the property that matters most in bookkeeping: the reports cannot
// drift from the ledger, because there is nothing to drift.
//
// Sign convention: a line's `baseAmount` is positive for a debit. Assets and
// expenses therefore carry positive balances naturally; liabilities, equity and
// income carry negative ones. Reports flip the sign on presentation for the
// credit-natured types, so a P&L shows revenue as a positive number the way a
// reader expects, while the underlying arithmetic stays honest.

import type { Doc, Id } from "../_generated/dataModel";
import { fail } from "../lib/errors";
import { assertDate, daysBetween, resolveRange } from "../lib/dates";
import { FX_SCALE, allocateProportionally, convertMinor, formatMinor } from "../lib/money";
import { getJurisdiction } from "../jurisdictions";
import { loadEntity, requireScope, type ReadCtx } from "../model/context";
import { debitCredit } from "../model/posting";
import { resolveAccount, resolveParty } from "../model/resolve";
import { matchesDimensions, parseDimensionFilter } from "../model/dimensions";
import type { OpInput } from "./types";

type LineRow = Doc<"journalLines">;

/** All posted lines in a date range. The single read every report shares. */
async function postedLines(
  ctx: ReadCtx,
  entityId: Id<"entities">,
  from: string,
  to: string,
  dimensionFilter: Record<string, string> | null = null,
): Promise<LineRow[]> {
  const rows = await ctx.db
    .query("journalLines")
    .withIndex("by_entity_date", (q) => q.eq("entityId", entityId).gte("date", from).lte("date", to))
    .collect();
  return rows.filter((l) => l.status === "posted" && matchesDimensions(l, dimensionFilter));
}

async function accountsById(ctx: ReadCtx, entityId: Id<"entities">) {
  const rows = await ctx.db
    .query("accounts")
    .withIndex("by_entity", (q) => q.eq("entityId", entityId))
    .collect();
  return new Map(rows.map((a) => [a._id, a] as const));
}

/** Income and expense accounts carry credit/debit natures that a reader does
 *  not want to think about. Presentation sign: +1 leaves it alone, -1 flips. */
function presentationSign(type: Doc<"accounts">["type"]): 1 | -1 {
  return type === "asset" || type === "expense" ? 1 : -1;
}

// ------------------------------------------------------------- trial balance

export async function trialBalance(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const q = input.query;
  // A trial balance is as at a date, so `as_of` is the natural way to ask for
  // one; a period expression is accepted too and means its end date.
  const asOf = q.as_of
    ? assertDate(q.as_of, "as_of")
    : resolveRange(q.period, { today: ctx.today, from: q.from, to: q.to }).to;

  // A trial balance is cumulative to the end date, not a period movement.
  const lines = await postedLines(ctx, entity._id, "0001-01-01", asOf);
  const accounts = await accountsById(ctx, entity._id);

  const byAccount = new Map<Id<"accounts">, number>();
  for (const l of lines) {
    byAccount.set(l.accountId, (byAccount.get(l.accountId) ?? 0) + l.baseAmount);
  }

  const rows = [...byAccount.entries()]
    .map(([id, balance]) => {
      const account = accounts.get(id)!;
      const { debit, credit } = debitCredit(balance);
      return {
        account_code: account.code,
        account_name: account.name,
        type: account.type,
        role: account.role,
        debit,
        credit,
        balance,
        balance_formatted: formatMinor(balance, entity.functionalCurrency),
      };
    })
    .filter((r) => r.balance !== 0 || q.include_zero === "true")
    .sort((a, b) => a.account_code.localeCompare(b.account_code));

  const totalDebit = rows.reduce((a, r) => a + r.debit, 0);
  const totalCredit = rows.reduce((a, r) => a + r.credit, 0);

  return {
    object: "report",
    report: "trial_balance",
    entity: entity.publicId,
    as_of: asOf,
    currency: entity.functionalCurrency,
    rows,
    totals: {
      debit: totalDebit,
      credit: totalCredit,
      // If this is ever non-zero the ledger is broken, not the report.
      difference: totalDebit - totalCredit,
      balanced: totalDebit === totalCredit,
    },
  };
}

// --------------------------------------------------------- income statement

/** Which account subtypes make up each line of the P&L.
 *
 *  Exported because a subtype that exists in a jurisdiction pack but appears
 *  in none of these lists has no home on the income statement, and that is
 *  worth failing a test over rather than discovering from a P&L that does not
 *  match its own balance sheet. */
export const PNL_SECTIONS = {
  revenue: ["sales", "contra_revenue"],
  cost_of_sales: ["cost_of_sales"],
  operating_expenses: ["operating_expense", "payroll_expense", "depreciation"],
  other_income: ["other_income"],
  other_expenses: ["other_expense"],
  income_tax: ["income_tax"],
} as const;

export async function incomeStatement(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const q = input.query;
  const range = resolveRange(q.period, { today: ctx.today, from: q.from, to: q.to });
  const pack = getJurisdiction(entity.jurisdiction);

  const dimensionFilter = parseDimensionFilter(q.dimension);
  const lines = await postedLines(ctx, entity._id, range.from, range.to, dimensionFilter);
  const accounts = await accountsById(ctx, entity._id);

  const byAccount = new Map<Id<"accounts">, number>();
  for (const l of lines) {
    const account = accounts.get(l.accountId);
    if (!account || (account.type !== "income" && account.type !== "expense")) continue;
    byAccount.set(l.accountId, (byAccount.get(l.accountId) ?? 0) + l.baseAmount);
  }

  const groups = new Map<string, { subtype: string; accounts: unknown[]; total: number }>();
  for (const [id, raw] of byAccount) {
    const account = accounts.get(id)!;
    const amount = raw * presentationSign(account.type);
    if (amount === 0 && q.include_zero !== "true") continue;
    const key = `${account.type}:${account.subtype}`;
    const group = groups.get(key) ?? { subtype: account.subtype, accounts: [], total: 0 };
    group.accounts.push({
      account_code: account.code,
      account_name: account.name,
      amount,
      amount_formatted: formatMinor(amount, entity.functionalCurrency),
    });
    group.total += amount;
    groups.set(key, group);
  }

  // Sectioning is a partition, not a filter. Every income and expense account
  // that has movement must come out in exactly one section, because
  // `net_profit` here and `current_period_result` on the balance sheet are the
  // same number computed two ways — and the balance sheet groups by whatever
  // subtype it finds. A subtype this list has not heard of used to match no
  // section and vanish from the P&L while still counting on the balance sheet,
  // which is a set of books that disagrees with itself and still passes every
  // balance check. Unknown subtypes therefore fall back: income to other
  // income, expense to operating expenses. Being in the wrong section is a
  // presentation problem the caller can see and fix; being in none is not.
  const claimed = new Set<string>();
  const section = (type: "income" | "expense", subtypes: string[]) => {
    const out = [];
    for (const [key, g] of groups) {
      if (!key.startsWith(type + ":") || !subtypes.includes(key.slice(type.length + 1))) continue;
      claimed.add(key);
      out.push({
        subtype: g.subtype,
        total: g.total,
        accounts: (g.accounts as { account_code: string }[]).sort((a, b) =>
          a.account_code.localeCompare(b.account_code),
        ),
      });
    }
    return out;
  };
  const unclaimed = (type: "income" | "expense") =>
    [...groups.entries()]
      .filter(([k]) => k.startsWith(type + ":") && !claimed.has(k))
      .map(([, g]) => ({
        subtype: g.subtype,
        total: g.total,
        accounts: (g.accounts as { account_code: string }[]).sort((a, b) =>
          a.account_code.localeCompare(b.account_code),
        ),
      }));

  const revenueSection = section("income", [...PNL_SECTIONS.revenue]);
  const cogsSection = section("expense", [...PNL_SECTIONS.cost_of_sales]);
  const opexSection = section("expense", [...PNL_SECTIONS.operating_expenses]);
  const otherIncomeSection = section("income", [...PNL_SECTIONS.other_income]);
  const otherExpenseSection = section("expense", [...PNL_SECTIONS.other_expenses]);
  const taxSection = section("expense", [...PNL_SECTIONS.income_tax]);
  otherIncomeSection.push(...unclaimed("income"));
  opexSection.push(...unclaimed("expense"));

  const sum = (s: { total: number }[]) => s.reduce((a, g) => a + g.total, 0);
  const revenue = sum(revenueSection);
  const cogs = sum(cogsSection);
  const grossProfit = revenue - cogs;
  const opex = sum(opexSection);
  const operatingProfit = grossProfit - opex;
  const otherIncome = sum(otherIncomeSection);
  const otherExpense = sum(otherExpenseSection);
  const profitBeforeTax = operatingProfit + otherIncome - otherExpense;
  const incomeTax = sum(taxSection);

  const fmt = (n: number) => formatMinor(n, entity.functionalCurrency);

  return {
    object: "report",
    report: "income_statement",
    title: pack.labels.incomeStatement,
    entity: entity.publicId,
    period: { from: range.from, to: range.to, label: range.label },
    currency: entity.functionalCurrency,
    basis: entity.accountingBasis,
    dimension_filter: dimensionFilter ?? undefined,
    sections: [
      { key: "revenue", label: "Revenue", groups: revenueSection, total: revenue, total_formatted: fmt(revenue) },
      { key: "cost_of_sales", label: "Cost of sales", groups: cogsSection, total: cogs, total_formatted: fmt(cogs) },
      { key: "gross_profit", label: "Gross profit", total: grossProfit, total_formatted: fmt(grossProfit), computed: true },
      { key: "operating_expenses", label: "Operating expenses", groups: opexSection, total: opex, total_formatted: fmt(opex) },
      { key: "operating_profit", label: "Operating profit", total: operatingProfit, total_formatted: fmt(operatingProfit), computed: true },
      { key: "other_income", label: "Other income", groups: otherIncomeSection, total: otherIncome, total_formatted: fmt(otherIncome) },
      { key: "other_expenses", label: "Other expenses", groups: otherExpenseSection, total: otherExpense, total_formatted: fmt(otherExpense) },
      { key: "profit_before_tax", label: "Profit before tax", total: profitBeforeTax, total_formatted: fmt(profitBeforeTax), computed: true },
      { key: "income_tax", label: "Income tax", groups: taxSection, total: incomeTax, total_formatted: fmt(incomeTax) },
    ],
    net_profit: profitBeforeTax - incomeTax,
    net_profit_formatted: fmt(profitBeforeTax - incomeTax),
  };
}

// ------------------------------------------------------------- balance sheet

export async function balanceSheet(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const q = input.query;
  const asOf = q.as_of ? assertDate(q.as_of, "as_of") : resolveRange(q.period, { today: ctx.today, from: q.from, to: q.to }).to;
  const pack = getJurisdiction(entity.jurisdiction);

  const lines = await postedLines(ctx, entity._id, "0001-01-01", asOf);
  const accounts = await accountsById(ctx, entity._id);

  const byAccount = new Map<Id<"accounts">, number>();
  let retainedFromPnl = 0;
  for (const l of lines) {
    const account = accounts.get(l.accountId);
    if (!account) continue;
    if (account.type === "income" || account.type === "expense") {
      // The P&L result is not an account on the balance sheet — it is equity.
      // Rolling it up here is what makes assets = liabilities + equity hold
      // without requiring a year-end closing entry to have been posted.
      retainedFromPnl += l.baseAmount;
      continue;
    }
    byAccount.set(l.accountId, (byAccount.get(l.accountId) ?? 0) + l.baseAmount);
  }

  const buildSection = (type: Doc<"accounts">["type"]) => {
    const groups = new Map<string, { subtype: string; accounts: unknown[]; total: number }>();
    for (const [id, raw] of byAccount) {
      const account = accounts.get(id)!;
      if (account.type !== type) continue;
      const amount = raw * presentationSign(type);
      if (amount === 0 && q.include_zero !== "true") continue;
      const g = groups.get(account.subtype) ?? { subtype: account.subtype, accounts: [], total: 0 };
      g.accounts.push({
        account_code: account.code,
        account_name: account.name,
        amount,
        amount_formatted: formatMinor(amount, entity.functionalCurrency),
      });
      g.total += amount;
      groups.set(account.subtype, g);
    }
    const list = [...groups.values()].map((g) => ({
      subtype: g.subtype,
      total: g.total,
      accounts: (g.accounts as { account_code: string }[]).sort((a, b) => a.account_code.localeCompare(b.account_code)),
    }));
    return { groups: list, total: list.reduce((a, g) => a + g.total, 0) };
  };

  const assets = buildSection("asset");
  const liabilities = buildSection("liability");
  const equity = buildSection("equity");

  // retainedFromPnl is a debit-positive sum of income+expense; net profit is
  // its negation, and it increases equity.
  const netProfit = -retainedFromPnl;
  const equityTotal = equity.total + netProfit;
  const fmt = (n: number) => formatMinor(n, entity.functionalCurrency);

  return {
    object: "report",
    report: "balance_sheet",
    title: pack.labels.balanceSheet,
    entity: entity.publicId,
    as_of: asOf,
    currency: entity.functionalCurrency,
    sections: [
      { key: "assets", label: "Assets", groups: assets.groups, total: assets.total, total_formatted: fmt(assets.total) },
      { key: "liabilities", label: "Liabilities", groups: liabilities.groups, total: liabilities.total, total_formatted: fmt(liabilities.total) },
      {
        key: "equity",
        label: "Equity",
        groups: [
          ...equity.groups,
          {
            subtype: "current_period_result",
            total: netProfit,
            accounts: [
              {
                account_code: "—",
                account_name: "Result for the period (not yet closed to reserves)",
                amount: netProfit,
                amount_formatted: fmt(netProfit),
              },
            ],
          },
        ],
        total: equityTotal,
        total_formatted: fmt(equityTotal),
      },
    ],
    check: {
      assets: assets.total,
      liabilities_and_equity: liabilities.total + equityTotal,
      difference: assets.total - (liabilities.total + equityTotal),
      balanced: assets.total === liabilities.total + equityTotal,
    },
  };
}

// ----------------------------------------------------------- general ledger

export async function generalLedger(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const q = input.query;
  const range = resolveRange(q.period, { today: ctx.today, from: q.from, to: q.to });

  const accountFilter = q.account ? await resolveAccount(ctx, entity._id, q.account, "account") : null;
  const accounts = await accountsById(ctx, entity._id);

  const dimensionFilter = parseDimensionFilter(q.dimension);
  let lines = await postedLines(ctx, entity._id, range.from, range.to, dimensionFilter);
  if (accountFilter) lines = lines.filter((l) => l.accountId === accountFilter._id);
  if (q.party) {
    const party = await resolveParty(ctx, entity._id, q.party, "party");
    lines = lines.filter((l) => l.partyId === party._id);
  }

  // Opening balance so a period extract still reconciles.
  let opening = 0;
  if (accountFilter) {
    const prior = await ctx.db
      .query("journalLines")
      .withIndex("by_entity_account_date", (qq) =>
        qq.eq("entityId", entity._id).eq("accountId", accountFilter._id).lt("date", range.from),
      )
      .collect();
    opening = prior
      .filter((l) => l.status === "posted" && matchesDimensions(l, dimensionFilter))
      .reduce((a, l) => a + l.baseAmount, 0);
  }

  lines.sort((a, b) => a.date.localeCompare(b.date) || a.journalEntryPublicId.localeCompare(b.journalEntryPublicId) || a.lineNo - b.lineNo);

  let running = opening;
  const rows = lines.map((l) => {
    running += l.baseAmount;
    const account = accounts.get(l.accountId)!;
    const { debit, credit } = debitCredit(l.baseAmount);
    return {
      date: l.date,
      journal_entry_id: l.journalEntryPublicId,
      account_code: account.code,
      account_name: account.name,
      description: l.description,
      debit,
      credit,
      amount: l.baseAmount,
      currency: entity.functionalCurrency,
      transaction_amount: l.currency === entity.functionalCurrency ? undefined : l.amount,
      transaction_currency: l.currency === entity.functionalCurrency ? undefined : l.currency,
      tax_code: l.taxCode,
      dimensions: l.dimensions,
      running_balance: accountFilter ? running : undefined,
    };
  });

  return {
    object: "report",
    report: "general_ledger",
    entity: entity.publicId,
    period: { from: range.from, to: range.to, label: range.label },
    currency: entity.functionalCurrency,
    account: accountFilter ? { code: accountFilter.code, name: accountFilter.name } : undefined,
    dimension_filter: dimensionFilter ?? undefined,
    opening_balance: accountFilter ? opening : undefined,
    closing_balance: accountFilter ? running : undefined,
    rows,
    totals: {
      debit: rows.reduce((a, r) => a + r.debit, 0),
      credit: rows.reduce((a, r) => a + r.credit, 0),
      count: rows.length,
    },
  };
}

// ------------------------------------------------------------------- aging

export async function aging(ctx: ReadCtx, input: OpInput, kind: "receivable" | "payable") {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const asOf = input.query.as_of ? assertDate(input.query.as_of, "as_of") : ctx.today;
  const table = kind === "receivable" ? ("invoices" as const) : ("bills" as const);

  const rows = (await ctx.db
    .query(table)
    .withIndex("by_entity_date", (q) => q.eq("entityId", entity._id))
    .collect()) as Doc<"invoices">[];

  const open = rows.filter((r) => r.amountDue !== 0 && r.status !== "void" && r.status !== "draft" && r.issueDate <= asOf);

  const BUCKETS = [
    { key: "current", label: "Not yet due", min: -Infinity, max: 0 },
    { key: "1_30", label: "1–30 days", min: 1, max: 30 },
    { key: "31_60", label: "31–60 days", min: 31, max: 60 },
    { key: "61_90", label: "61–90 days", min: 61, max: 90 },
    { key: "over_90", label: "Over 90 days", min: 91, max: Infinity },
  ];

  const byParty = new Map<string, { name: string; buckets: Record<string, number>; total: number; documents: unknown[] }>();

  for (const doc of open) {
    const overdueDays = daysBetween(doc.dueDate, asOf);
    const bucket = BUCKETS.find((b) => overdueDays >= b.min && overdueDays <= b.max)!;
    const key = doc.partyId as unknown as string;
    // Buckets and totals are stated in the functional currency, so a PHP bill
    // and a PLN bill can be added together at all. The document row keeps its
    // own amount and currency — that is what the vendor will be paid in.
    const dueBase = convertMinor(
      doc.amountDue,
      doc.currency,
      entity.functionalCurrency,
      doc.fxRate ?? FX_SCALE,
    );
    const entry =
      byParty.get(key) ??
      {
        name: doc.partyName,
        buckets: Object.fromEntries(BUCKETS.map((b) => [b.key, 0])),
        total: 0,
        documents: [],
      };
    entry.buckets[bucket.key] += dueBase;
    entry.total += dueBase;
    entry.documents.push({
      id: doc.publicId,
      number: doc.number,
      issue_date: doc.issueDate,
      due_date: doc.dueDate,
      amount_due: doc.amountDue,
      currency: doc.currency,
      ...(doc.currency === entity.functionalCurrency
        ? {}
        : { amount_due_base: dueBase, base_currency: entity.functionalCurrency }),
      days_overdue: Math.max(0, overdueDays),
      bucket: bucket.key,
    });
    byParty.set(key, entry);
  }

  const parties = [...byParty.values()].sort((a, b) => b.total - a.total);
  const totals = Object.fromEntries(
    BUCKETS.map((b) => [b.key, parties.reduce((a, p) => a + p.buckets[b.key], 0)]),
  );

  return {
    object: "report",
    report: kind === "receivable" ? "ar_aging" : "ap_aging",
    entity: entity.publicId,
    as_of: asOf,
    currency: entity.functionalCurrency,
    buckets: BUCKETS.map((b) => ({ key: b.key, label: b.label })),
    parties: parties.map((p) => ({
      name: p.name,
      buckets: p.buckets,
      total: p.total,
      total_formatted: formatMinor(p.total, entity.functionalCurrency),
      documents: p.documents,
    })),
    totals: {
      ...totals,
      total: parties.reduce((a, p) => a + p.total, 0),
    },
  };
}

// --------------------------------------------------------------- cash flow

export async function cashFlow(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const q = input.query;
  const range = resolveRange(q.period, { today: ctx.today, from: q.from, to: q.to });

  const accounts = await accountsById(ctx, entity._id);
  const cashAccountIds = new Set(
    [...accounts.values()]
      .filter((a) => a.subtype === "bank" || a.subtype === "cash" || a.role === "cash" || a.role === "bank")
      .map((a) => a._id),
  );

  if (cashAccountIds.size === 0) {
    fail("not_found", "No bank or cash accounts are defined on this entity, so cash flow cannot be computed.", {
      hint: 'Mark at least one account with subtype "bank" or "cash".',
    });
  }

  const opening = (await postedLines(ctx, entity._id, "0001-01-01", range.from))
    .filter((l) => cashAccountIds.has(l.accountId) && l.date < range.from)
    .reduce((a, l) => a + l.baseAmount, 0);

  const lines = await postedLines(ctx, entity._id, range.from, range.to);

  // Direct method: for each entry that touched cash, classify the movement by
  // what the OTHER side of the entry was. Simpler to read than the indirect
  // method and far more useful for a small business.
  const byEntry = new Map<string, LineRow[]>();
  for (const l of lines) {
    const list = byEntry.get(l.journalEntryPublicId) ?? [];
    list.push(l);
    byEntry.set(l.journalEntryPublicId, list);
  }

  const categories = {
    operating: new Map<string, number>(),
    investing: new Map<string, number>(),
    financing: new Map<string, number>(),
  };
  let netCash = 0;

  // Paying a bill debits accounts payable, not the account the bill was for. So
  // the other side of the cash entry has to be read through to the document it
  // settled, or a laptop bought on a vendor bill lands in operating activities
  // and investing activities stays permanently empty — which is exactly what
  // happens on the flow this API recommends (record bill → match bank line).
  const entriesByPublicId = new Map(
    (
      await ctx.db
        .query("journalEntries")
        .withIndex("by_entity_date", (q) => q.eq("entityId", entity._id).gte("date", range.from).lte("date", range.to))
        .collect()
    ).map((e) => [e.publicId, e] as const),
  );
  const settledCache = new Map<string, { accountId: Id<"accounts">; weight: number }[]>();

  for (const [entryPublicId, entryLines] of byEntry) {
    const cashLines = entryLines.filter((l) => cashAccountIds.has(l.accountId));
    if (cashLines.length === 0) continue;
    const cashMovement = cashLines.reduce((a, l) => a + l.baseAmount, 0);
    netCash += cashMovement;

    const others = entryLines.filter((l) => !cashAccountIds.has(l.accountId));
    const weightTotal = others.reduce((a, l) => a + Math.abs(l.baseAmount), 0) || 1;

    for (const other of others) {
      const account = accounts.get(other.accountId);
      if (!account) continue;
      const share = Math.round((cashMovement * Math.abs(other.baseAmount)) / weightTotal);

      let parts: { account: Doc<"accounts">; amount: number }[] = [{ account, amount: share }];
      if (isControlAccount(account)) {
        const composition = await settledComposition(
          ctx, entriesByPublicId.get(entryPublicId), accounts, cashAccountIds, settledCache,
        );
        if (composition.length > 0) {
          const split = allocateProportionally(share, composition.map((c) => c.weight));
          parts = composition
            .map((c, i) => ({ account: accounts.get(c.accountId)!, amount: split[i] }))
            .filter((p) => p.account !== undefined);
        }
      }

      for (const part of parts) {
        const bucket =
          part.account.subtype === "fixed_asset"
            ? categories.investing
            : part.account.type === "equity" ||
                part.account.subtype === "long_term_liability" ||
                part.account.subtype === "credit_card"
              ? categories.financing
              : categories.operating;
        const label = `${part.account.code} ${part.account.name}`;
        bucket.set(label, (bucket.get(label) ?? 0) + part.amount);
      }
    }
  }

  const toSection = (m: Map<string, number>) =>
    [...m.entries()]
      .filter(([, v]) => v !== 0)
      .map(([label, amount]) => ({ label, amount, amount_formatted: formatMinor(amount, entity.functionalCurrency) }))
      .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));

  const operating = toSection(categories.operating);
  const investing = toSection(categories.investing);
  const financing = toSection(categories.financing);
  const sum = (s: { amount: number }[]) => s.reduce((a, x) => a + x.amount, 0);

  return {
    object: "report",
    report: "cash_flow",
    entity: entity.publicId,
    period: { from: range.from, to: range.to, label: range.label },
    currency: entity.functionalCurrency,
    method: "direct",
    opening_cash: opening,
    sections: [
      { key: "operating", label: "Operating activities", rows: operating, total: sum(operating) },
      { key: "investing", label: "Investing activities", rows: investing, total: sum(investing) },
      { key: "financing", label: "Financing activities", rows: financing, total: sum(financing) },
    ],
    net_change: netCash,
    closing_cash: opening + netCash,
    closing_cash_formatted: formatMinor(opening + netCash, entity.functionalCurrency),
  };
}

function isControlAccount(account: Doc<"accounts">): boolean {
  return account.role === "accounts_payable" || account.role === "accounts_receivable";
}

/**
 * What the payables or receivables movement on a cash entry actually bought or
 * sold, as account weights taken from the settled document's own journal entry.
 *
 * Returns an empty list when the link cannot be followed — a payment on account
 * with no allocation, a manual journal straight to the control account — and the
 * caller then falls back to classifying by the control account itself.
 */
async function settledComposition(
  ctx: ReadCtx,
  entry: Doc<"journalEntries"> | undefined,
  accounts: Map<Id<"accounts">, Doc<"accounts">>,
  cashAccountIds: Set<Id<"accounts">>,
  cache: Map<string, { accountId: Id<"accounts">; weight: number }[]>,
): Promise<{ accountId: Id<"accounts">; weight: number }[]> {
  if (!entry?.sourceId) return [];
  const key = `${entry.sourceType}:${entry.sourceId}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const documents: { type: "bill" | "invoice"; id: string }[] = [];
  if (entry.sourceType === "bank_match") {
    const tx = await ctx.db
      .query("bankTransactions")
      .withIndex("by_public_id", (q) => q.eq("publicId", entry.sourceId!))
      .unique();
    if (tx && tx.matchedId && (tx.matchedType === "bill" || tx.matchedType === "invoice")) {
      documents.push({ type: tx.matchedType, id: tx.matchedId });
    }
  } else if (entry.sourceType === "payment") {
    const payment = await ctx.db
      .query("payments")
      .withIndex("by_public_id", (q) => q.eq("publicId", entry.sourceId!))
      .unique();
    for (const a of payment?.allocations ?? []) {
      if (a.documentType === "bill" || a.documentType === "invoice") {
        documents.push({ type: a.documentType, id: a.documentId });
      }
    }
  }

  const weights = new Map<Id<"accounts">, number>();
  for (const d of documents) {
    const doc =
      d.type === "bill"
        ? await ctx.db.query("bills").withIndex("by_public_id", (q) => q.eq("publicId", d.id)).unique()
        : await ctx.db.query("invoices").withIndex("by_public_id", (q) => q.eq("publicId", d.id)).unique();
    if (!doc?.journalEntryId) continue;
    const docLines = await ctx.db
      .query("journalLines")
      .withIndex("by_entry", (q) => q.eq("journalEntryId", doc.journalEntryId!))
      .collect();
    for (const l of docLines) {
      const account = accounts.get(l.accountId);
      if (!account || isControlAccount(account) || cashAccountIds.has(l.accountId)) continue;
      weights.set(l.accountId, (weights.get(l.accountId) ?? 0) + Math.abs(l.baseAmount));
    }
  }

  const composition = [...weights.entries()]
    .filter(([, weight]) => weight !== 0)
    .map(([accountId, weight]) => ({ accountId, weight }));
  cache.set(key, composition);
  return composition;
}

// ------------------------------------------------------------------ overview

/** Open balances on a set of trade documents, in the functional currency. */
function outstandingBase(docs: Doc<"invoices">[] | Doc<"bills">[], functionalCurrency: string): number {
  return (docs as Doc<"invoices">[])
    .filter((d) => d.status !== "void")
    .reduce(
      (a, d) => a + convertMinor(d.amountDue, d.currency, functionalCurrency, d.fxRate ?? FX_SCALE),
      0,
    );
}

/** The date of the most recent posted line, or undefined on empty books. */
export function latestPostingDate(lines: Array<{ date: string }>): string | undefined {
  let latest: string | undefined;
  for (const l of lines) if (latest === undefined || l.date > latest) latest = l.date;
  return latest;
}

/** The one call a session makes first: where do the books stand? */
export async function overview(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const pack = getJurisdiction(entity.jurisdiction);

  const accounts = await accountsById(ctx, entity._id);
  const cashIds = new Set(
    [...accounts.values()].filter((a) => a.subtype === "bank" || a.subtype === "cash").map((a) => a._id),
  );
  const allLines = await postedLines(ctx, entity._id, "0001-01-01", ctx.today);
  const cash = allLines.filter((l) => cashIds.has(l.accountId)).reduce((a, l) => a + l.baseAmount, 0);

  const invoices = await ctx.db
    .query("invoices")
    .withIndex("by_entity_date", (q) => q.eq("entityId", entity._id))
    .collect();
  const bills = await ctx.db
    .query("bills")
    .withIndex("by_entity_date", (q) => q.eq("entityId", entity._id))
    .collect();
  const unmatchedBank = (
    await ctx.db
      .query("bankTransactions")
      .withIndex("by_entity_status", (q) => q.eq("entityId", entity._id).eq("status", "unmatched"))
      .collect()
  ).length;
  const openThreadRows = await ctx.db
    .query("threads")
    .withIndex("by_entity_status", (q) => q.eq("entityId", entity._id).eq("status", "open"))
    .collect();
  const waitingOnClient = openThreadRows.filter((t) => t.waitingOn === "client").length;
  const waitingOnFirm = openThreadRows.filter((t) => t.waitingOn === "firm").length;
  const status = await ctx.db
    .query("entityStatus")
    .withIndex("by_entity", (q) => q.eq("entityId", entity._id))
    .unique();

  const suspenseIds = new Set(
    [...accounts.values()]
      .filter((a) => a.role === "suspense" || a.role === "uncategorized_expense" || a.role === "uncategorized_income")
      .map((a) => a._id),
  );
  const suspenseBalance = allLines
    .filter((l) => suspenseIds.has(l.accountId))
    .reduce((a, l) => a + Math.abs(l.baseAmount), 0);

  // The month the books are actually in, not the month the clock is in. A firm
  // writing up last year gets a period of zeros from the calendar, on the one
  // call the API tells them to make first, and nothing says why.
  const latest = latestPostingDate(allLines) ?? ctx.today;
  const month = resolveRange(latest.slice(0, 7), { today: ctx.today });
  const monthLines = allLines.filter((l) => l.date >= month.from && l.date <= month.to);
  const revenue = -monthLines
    .filter((l) => accounts.get(l.accountId)?.type === "income")
    .reduce((a, l) => a + l.baseAmount, 0);
  const expenses = monthLines
    .filter((l) => accounts.get(l.accountId)?.type === "expense")
    .reduce((a, l) => a + l.baseAmount, 0);

  const attention: string[] = [];
  const overdueInvoices = invoices.filter((i) => i.amountDue > 0 && i.dueDate < ctx.today && i.status !== "void");
  if (overdueInvoices.length) attention.push(`${overdueInvoices.length} invoice(s) overdue.`);
  if (unmatchedBank) attention.push(`${unmatchedBank} bank line(s) still unclassified.`);
  if (suspenseBalance) {
    attention.push(`${formatMinor(suspenseBalance, entity.functionalCurrency)} sitting in suspense/uncategorized accounts.`);
  }
  // Both directions, because the second one is the reader's own backlog and it
  // is the one a briefing tends to leave out.
  if (waitingOnClient) attention.push(`${waitingOnClient} thread(s) waiting on the client.`);
  if (waitingOnFirm) attention.push(`${waitingOnFirm} thread(s) the client has answered and nobody has picked up.`);
  if (!entity.taxRegistered && pack.taxSystem === "vat") {
    attention.push("Entity is not marked as tax-registered — VAT postings will still compute but no return is due.");
  }

  return {
    object: "overview",
    entity: { id: entity.publicId, name: entity.name, jurisdiction: entity.jurisdiction },
    currency: entity.functionalCurrency,
    as_of: ctx.today,
    cash_balance: cash,
    cash_balance_formatted: formatMinor(cash, entity.functionalCurrency),
    // Both are stated in `currency` above, so a foreign-currency document has to
    // be translated at its own rate before being added to anything.
    accounts_receivable: outstandingBase(invoices, entity.functionalCurrency),
    accounts_payable: outstandingBase(bills, entity.functionalCurrency),
    latest_month: {
      period: month.label,
      is_current_month: month.to >= ctx.today,
      revenue,
      expenses,
      net: revenue - expenses,
    },
    books_health: {
      unmatched_bank_transactions: unmatchedBank,
      uncategorized_balance: suspenseBalance,
      overdue_invoices: overdueInvoices.length,
      open_threads: openThreadRows.length,
      waiting_on_client: waitingOnClient,
      waiting_on_firm: waitingOnFirm,
    },
    attention,
    status_summary: status?.summary ?? null,
    next_steps: [
      `GET /v1/entities/${entity.publicId}/status — the carry-over briefing and every open thread, before doing anything`,
      ...(waitingOnFirm
        ? [`GET /v1/entities/${entity.publicId}/threads?waiting_on=firm — ${waitingOnFirm} the client has already answered`]
        : []),
      `GET /v1/entities/${entity.publicId}/entity-doc — context and learnings about this company`,
      unmatchedBank
        ? `GET /v1/entities/${entity.publicId}/bank-transactions?status=unmatched — classify the bank feed`
        : `GET /v1/entities/${entity.publicId}/reports/trial-balance — confirm the books tie out`,
    ],
  };
}
