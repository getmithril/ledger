// Reporting dimensions: axes, values, and the P&L sliced by them.
//
// The dimensional P&L is the reason the rest of this file exists, and it has
// one property worth insisting on: it always reconciles to the plain P&L. Every
// income and expense line lands in exactly one column — its value on the axis,
// or `__unallocated` if it carries none — so the column totals sum to the
// entity result exactly. A dimensional report that quietly drops untagged lines
// looks tidier and is a lie, because the untagged lines are precisely the ones
// somebody needs to go and fix.

import type { Doc, Id } from "../_generated/dataModel";
import { fail } from "../lib/errors";
import { resolveRange } from "../lib/dates";
import { newId } from "../lib/ids";
import { formatMinor } from "../lib/money";
import { asObject, bool, optStr, rejectUnknown, str } from "../lib/request";
import { audit } from "../model/audit";
import { loadEntity, requireScope, type ReadCtx, type WriteCtx } from "../model/context";
import { loadAxis, matchesDimensions, parseDimensionFilter } from "../model/dimensions";
import { latestPostingDate } from "./reports";
import type { OpInput } from "./types";

const KEY_RE = /^[a-z][a-z0-9_]{0,40}$/;
const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/;

function axisOut(a: Doc<"dimensionAxes">, values?: Doc<"dimensionValues">[]) {
  return {
    id: a.publicId,
    object: "dimension_axis",
    key: a.key,
    name: a.name,
    description: a.description,
    allow_ad_hoc_values: a.allowAdHocValues,
    is_active: a.isActive,
    value_count: values?.filter((v) => v.isActive).length,
    values: values?.filter((v) => v.isActive).map(valueOut),
  };
}

function valueOut(v: Doc<"dimensionValues">) {
  return {
    id: v.publicId,
    object: "dimension_value",
    axis: v.axisKey,
    code: v.code,
    name: v.name,
    description: v.description,
    owner: v.owner,
    parent_code: v.parentCode,
    is_active: v.isActive,
    external_id: v.externalId,
  };
}

// ---------------------------------------------------------------------- axes

export async function listDimensions(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const q = input.query;

  const axes = await ctx.db
    .query("dimensionAxes")
    .withIndex("by_entity", (qq) => qq.eq("entityId", entity._id))
    .collect();

  const values = await ctx.db
    .query("dimensionValues")
    .withIndex("by_entity_axis", (qq) => qq.eq("entityId", entity._id))
    .collect();

  // Coverage: of the P&L movement in the window, how much carries this axis?
  // An axis nobody actually tags is worse than no axis, and this is how you
  // find out without reading every line.
  //
  // The window defaults to the year the books are in rather than the year the
  // clock is in. A firm writing up 2025 in 2026 was told every axis had zero
  // coverage and nothing said the window was empty — which reads as "nobody
  // tagged anything", the exact failure this number exists to surface.
  const allPosted = (
    await ctx.db
      .query("journalLines")
      .withIndex("by_entity_date", (qq) => qq.eq("entityId", entity._id))
      .collect()
  ).filter((l) => l.status === "posted");

  const explicit = q.period !== undefined || q.from !== undefined || q.to !== undefined;
  const latest = latestPostingDate(allPosted);
  const range = explicit
    ? resolveRange(q.period, { today: ctx.today, from: q.from, to: q.to })
    : resolveRange(latest ? latest.slice(0, 4) : "this_year", { today: ctx.today });
  const lines = allPosted.filter((l) => l.date >= range.from && l.date <= range.to);

  const accounts = new Map(
    (
      await ctx.db
        .query("accounts")
        .withIndex("by_entity", (qq) => qq.eq("entityId", entity._id))
        .collect()
    ).map((a) => [a._id, a] as const),
  );
  const pnlLines = lines.filter((l) => {
    const t = accounts.get(l.accountId)?.type;
    return t === "income" || t === "expense";
  });

  return {
    object: "list",
    entity: entity.publicId,
    coverage_period: {
      from: range.from,
      to: range.to,
      label: range.label,
      // Named so a caller reading 0% can tell an untagged year from an empty one.
      defaulted: !explicit,
      source: explicit ? "requested" : latest ? "latest year with postings" : "current year",
    },
    data: axes.map((a) => {
      const tagged = pnlLines.filter((l) => l.dimensions?.[a.key]);
      const taggedAmount = tagged.reduce((acc, l) => acc + Math.abs(l.baseAmount), 0);
      const totalAmount = pnlLines.reduce((acc, l) => acc + Math.abs(l.baseAmount), 0);
      return {
        ...axisOut(
          a,
          values.filter((v) => v.axisKey === a.key),
        ),
        coverage: {
          tagged_lines: tagged.length,
          total_pnl_lines: pnlLines.length,
          percent_of_movement: totalAmount === 0 ? null : Math.round((taggedAmount / totalAmount) * 1000) / 10,
        },
      };
    }),
    hint:
      axes.length === 0
        ? 'No dimensions defined. Create one with POST /v1/entities/{entity}/dimensions {"key":"cost_center","name":"Cost centre"}.'
        : `Slice any report with ?dimension=${axes[0].key}:<value>, or run GET /v1/entities/${entity.publicId}/reports/dimension-pnl?axis=${axes[0].key}.`,
  };
}

const AXIS_FIELDS = ["key", "name", "description", "allow_ad_hoc_values", "is_active", "values"] as const;

export async function createDimensionAxis(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const body = asObject(input.body);
  rejectUnknown(body, AXIS_FIELDS, "POST /v1/entities/{entity}/dimensions");

  const key = str(body, "key", { max: 40 }).toLowerCase();
  if (!KEY_RE.test(key)) {
    fail("invalid_field", `"${key}" is not a valid dimension key.`, {
      field: "key",
      hint: "Lower-case letters, digits and underscores, starting with a letter — e.g. cost_center, project, department.",
    });
  }

  const existing = await ctx.db
    .query("dimensionAxes")
    .withIndex("by_entity_key", (q) => q.eq("entityId", entity._id).eq("key", key))
    .unique();
  if (existing) {
    fail("conflict", `A "${key}" dimension already exists on this entity.`, {
      field: "key",
      hint: `It is "${existing.name}" (${existing.publicId}). PATCH it, or add values to it.`,
    });
  }

  const publicId = newId("dimensionAxis");
  const axisId = await ctx.db.insert("dimensionAxes", {
    publicId,
    entityId: entity._id,
    key,
    name: str(body, "name", { max: 200 }),
    description: optStr(body, "description", { max: 2000 }),
    allowAdHocValues: bool(body, "allow_ad_hoc_values", false),
    isActive: bool(body, "is_active", true),
    createdAt: ctx.now,
  });

  // Values can come along with the axis — creating a cost-centre list is one
  // thought, and making it two calls just invites the second to be skipped.
  const created: unknown[] = [];
  if (body.values !== undefined) {
    if (!Array.isArray(body.values)) {
      fail("invalid_field", "`values` must be an array.", { field: "values" });
    }
    for (let i = 0; i < body.values.length; i++) {
      created.push(valueOut(await insertValue(ctx, entity._id, axisId, key, body.values[i], `values[${i}]`)));
    }
  }

  await audit(ctx, {
    entityId: entity._id,
    action: "dimension.create",
    resourceType: "dimension_axis",
    resourceId: publicId,
    summary: `Created dimension "${key}" with ${created.length} value(s).`,
  });

  const axis = (await ctx.db.get(axisId))!;
  return { ...axisOut(axis), values: created };
}

export async function updateDimensionAxis(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const axis = await loadAxis(ctx, entity._id, input.params.axisRef);
  const body = asObject(input.body);
  rejectUnknown(body, AXIS_FIELDS.filter((f) => f !== "key" && f !== "values"), "PATCH on a dimension");

  const patch: Record<string, unknown> = {};
  if (body.name !== undefined) patch.name = str(body, "name", { max: 200 });
  if (body.description !== undefined) patch.description = optStr(body, "description", { max: 2000 });
  if (body.allow_ad_hoc_values !== undefined) {
    patch.allowAdHocValues = bool(body, "allow_ad_hoc_values", false);
  }
  if (body.is_active !== undefined) patch.isActive = bool(body, "is_active", true);

  await ctx.db.patch(axis._id, patch);
  await audit(ctx, {
    entityId: entity._id,
    action: "dimension.update",
    resourceType: "dimension_axis",
    resourceId: axis.publicId,
    summary: `Updated dimension "${axis.key}": ${Object.keys(patch).join(", ")}.`,
  });
  return axisOut((await ctx.db.get(axis._id))!);
}

// -------------------------------------------------------------------- values

export async function listDimensionValues(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const axis = await loadAxis(ctx, entity._id, input.params.axisRef);
  let rows = await ctx.db
    .query("dimensionValues")
    .withIndex("by_entity_axis", (q) => q.eq("entityId", entity._id).eq("axisKey", axis.key))
    .collect();
  if (input.query.include_inactive !== "true") rows = rows.filter((v) => v.isActive);
  rows.sort((a, b) => a.code.localeCompare(b.code));
  return { object: "list", axis: axisOut(axis), data: rows.map(valueOut) };
}

const VALUE_FIELDS = ["code", "name", "description", "owner", "parent_code", "is_active", "external_id"] as const;

export async function createDimensionValue(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const axis = await loadAxis(ctx, entity._id, input.params.axisRef);
  const value = await insertValue(ctx, entity._id, axis._id, axis.key, input.body, "body");

  await audit(ctx, {
    entityId: entity._id,
    action: "dimension_value.create",
    resourceType: "dimension_value",
    resourceId: value.publicId,
    summary: `Added "${value.code}" to dimension "${axis.key}".`,
  });
  return valueOut(value);
}

async function insertValue(
  ctx: WriteCtx,
  entityId: Id<"entities">,
  axisId: Id<"dimensionAxes">,
  axisKey: string,
  raw: unknown,
  field: string,
): Promise<Doc<"dimensionValues">> {
  const body = asObject(raw, `\`${field}\``);
  rejectUnknown(body, VALUE_FIELDS, field);

  const code = str(body, "code", { max: 60 });
  if (!CODE_RE.test(code)) {
    fail("invalid_field", `"${code}" is not a valid dimension value code.`, {
      field: `${field}.code`,
      hint: "Letters, digits, dot, dash and underscore only.",
    });
  }
  if (code === "__unallocated") {
    fail("invalid_field", "`__unallocated` is reserved — it is how reports refer to untagged lines.", {
      field: `${field}.code`,
    });
  }

  const existing = await ctx.db
    .query("dimensionValues")
    .withIndex("by_axis_code", (q) => q.eq("axisId", axisId).eq("code", code))
    .unique();
  if (existing) {
    fail("conflict", `"${code}" already exists on the "${axisKey}" dimension.`, {
      field: `${field}.code`,
    });
  }

  const publicId = newId("dimensionValue");
  const id = await ctx.db.insert("dimensionValues", {
    publicId,
    entityId,
    axisId,
    axisKey,
    code,
    name: optStr(body, "name", { max: 200 }) ?? code,
    description: optStr(body, "description", { max: 2000 }),
    owner: optStr(body, "owner", { max: 200 }),
    parentCode: optStr(body, "parent_code"),
    isActive: bool(body, "is_active", true),
    externalId: optStr(body, "external_id"),
    createdAt: ctx.now,
  });
  return (await ctx.db.get(id))!;
}

export async function updateDimensionValue(ctx: WriteCtx, input: OpInput) {
  requireScope(ctx, "write");
  const entity = await loadEntity(ctx, input.params.entityId);
  const axis = await loadAxis(ctx, entity._id, input.params.axisRef);
  const value = await ctx.db
    .query("dimensionValues")
    .withIndex("by_axis_code", (q) => q.eq("axisId", axis._id).eq("code", input.params.valueRef))
    .unique();
  if (!value) {
    fail("not_found", `No value "${input.params.valueRef}" on the "${axis.key}" dimension.`);
  }

  const body = asObject(input.body);
  rejectUnknown(body, VALUE_FIELDS.filter((f) => f !== "code"), "PATCH on a dimension value");

  const patch: Record<string, unknown> = {};
  if (body.name !== undefined) patch.name = str(body, "name", { max: 200 });
  if (body.description !== undefined) patch.description = optStr(body, "description", { max: 2000 });
  if (body.owner !== undefined) patch.owner = optStr(body, "owner", { max: 200 });
  if (body.parent_code !== undefined) patch.parentCode = optStr(body, "parent_code");
  if (body.external_id !== undefined) patch.externalId = optStr(body, "external_id");
  if (body.is_active !== undefined) patch.isActive = bool(body, "is_active", true);

  await ctx.db.patch(value._id, patch);
  await audit(ctx, {
    entityId: entity._id,
    action: "dimension_value.update",
    resourceType: "dimension_value",
    resourceId: value.publicId,
    summary: `Updated "${value.code}" on dimension "${axis.key}".`,
  });
  return valueOut((await ctx.db.get(value._id))!);
}

// ------------------------------------------------------------ dimensional P&L

export async function dimensionProfitAndLoss(ctx: ReadCtx, input: OpInput) {
  requireScope(ctx, "read");
  const entity = await loadEntity(ctx, input.params.entityId);
  const q = input.query;

  if (!q.axis) {
    const axes = await ctx.db
      .query("dimensionAxes")
      .withIndex("by_entity", (qq) => qq.eq("entityId", entity._id))
      .collect();
    fail("missing_field", "`axis` is required.", {
      field: "axis",
      hint: axes.length
        ? `Which dimension to break the P&L down by: ${axes.map((a) => a.key).join(", ")}.`
        : "No dimensions are defined on this entity yet.",
    });
  }

  const axis = await loadAxis(ctx, entity._id, q.axis);
  const range = resolveRange(q.period, { today: ctx.today, from: q.from, to: q.to });
  const filter = parseDimensionFilter(q.dimension);

  const values = await ctx.db
    .query("dimensionValues")
    .withIndex("by_entity_axis", (qq) => qq.eq("entityId", entity._id).eq("axisKey", axis.key))
    .collect();

  const accounts = new Map(
    (
      await ctx.db
        .query("accounts")
        .withIndex("by_entity", (qq) => qq.eq("entityId", entity._id))
        .collect()
    ).map((a) => [a._id, a] as const),
  );

  const lines = (
    await ctx.db
      .query("journalLines")
      .withIndex("by_entity_date", (qq) =>
        qq.eq("entityId", entity._id).gte("date", range.from).lte("date", range.to),
      )
      .collect()
  ).filter((l) => l.status === "posted" && matchesDimensions(l, filter));

  const UNALLOCATED = "__unallocated";
  type Cell = Record<string, number>;
  const rows = new Map<Id<"accounts">, Cell>();
  const columnsSeen = new Set<string>();

  for (const line of lines) {
    const account = accounts.get(line.accountId);
    if (!account || (account.type !== "income" && account.type !== "expense")) continue;

    const column = line.dimensions?.[axis.key] ?? UNALLOCATED;
    columnsSeen.add(column);

    // Presentation sign: revenue positive, expenses positive, matching the
    // plain income statement so the two can be read side by side.
    const amount = line.baseAmount * (account.type === "income" ? -1 : 1);
    const row = rows.get(line.accountId) ?? {};
    row[column] = (row[column] ?? 0) + amount;
    rows.set(line.accountId, row);
  }

  const declared = values.filter((v) => v.isActive).map((v) => v.code);
  const columnCodes = [
    ...declared.filter((c) => columnsSeen.has(c)),
    // Ad-hoc values that were never declared (only possible on an ad-hoc axis).
    ...[...columnsSeen].filter((c) => c !== UNALLOCATED && !declared.includes(c)).sort(),
    ...(columnsSeen.has(UNALLOCATED) ? [UNALLOCATED] : []),
  ];

  const valueByCode = new Map(values.map((v) => [v.code, v] as const));
  const columns = columnCodes.map((code) => ({
    code,
    name: code === UNALLOCATED ? "Unallocated" : (valueByCode.get(code)?.name ?? code),
    owner: valueByCode.get(code)?.owner,
    unallocated: code === UNALLOCATED,
  }));

  const zero = () => Object.fromEntries(columnCodes.map((c) => [c, 0])) as Cell;
  const addInto = (target: Cell, source: Cell) => {
    for (const c of columnCodes) target[c] += source[c] ?? 0;
    return target;
  };

  const revenueTotals = zero();
  const expenseTotals = zero();

  const outRows = [...rows.entries()]
    .map(([id, cells]) => {
      const account = accounts.get(id)!;
      const filled = zero();
      addInto(filled, cells);
      const total = columnCodes.reduce((a, c) => a + filled[c], 0);
      addInto(account.type === "income" ? revenueTotals : expenseTotals, filled);
      return {
        account_code: account.code,
        account_name: account.name,
        type: account.type,
        subtype: account.subtype,
        amounts: filled,
        total,
        total_formatted: formatMinor(total, entity.functionalCurrency),
      };
    })
    .filter((r) => r.total !== 0 || q.include_zero === "true")
    .sort((a, b) => a.type.localeCompare(b.type) || a.account_code.localeCompare(b.account_code));

  const net = zero();
  for (const c of columnCodes) net[c] = revenueTotals[c] - expenseTotals[c];

  const sum = (cell: Cell) => columnCodes.reduce((a, c) => a + cell[c], 0);
  const unallocatedShare = columnsSeen.has(UNALLOCATED)
    ? Math.abs(revenueTotals[UNALLOCATED]) + Math.abs(expenseTotals[UNALLOCATED])
    : 0;
  const allShare = columnCodes.reduce(
    (a, c) => a + Math.abs(revenueTotals[c]) + Math.abs(expenseTotals[c]),
    0,
  );

  return {
    object: "report",
    report: "dimension_profit_and_loss",
    entity: entity.publicId,
    axis: { key: axis.key, name: axis.name },
    period: { from: range.from, to: range.to, label: range.label },
    currency: entity.functionalCurrency,
    columns,
    rows: outRows,
    totals: {
      revenue: revenueTotals,
      expenses: expenseTotals,
      net,
      // These three equal the plain income statement for the same period. If
      // they ever do not, a line has gone missing rather than been reallocated.
      entity_revenue: sum(revenueTotals),
      entity_expenses: sum(expenseTotals),
      entity_net: sum(net),
    },
    allocation: {
      unallocated_net: columnsSeen.has(UNALLOCATED) ? net[UNALLOCATED] : 0,
      percent_allocated: allShare === 0 ? null : Math.round(((allShare - unallocatedShare) / allShare) * 1000) / 10,
      hint: columnsSeen.has(UNALLOCATED)
        ? `Some P&L movement carries no "${axis.key}". Find it with ` +
          `GET /v1/entities/${entity.publicId}/reports/general-ledger?period=${range.label}&dimension=${axis.key}:__unallocated`
        : `Every P&L line in this period carries a "${axis.key}".`,
    },
  };
}
