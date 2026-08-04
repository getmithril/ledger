// Validating the dimensions on a journal line.
//
// Called from every path that can put a `dimensions` map onto a line — document
// lines, manual journals, bank categorizations — so there is exactly one place
// that decides whether a tag is real.
//
// Strict by default, and deliberately so. The whole value of dimensional
// reporting is that "engineering" means the same thing on every line; a system
// that accepts free text produces "engineering", "Engineering" and "enginering"
// as three cost centres, splits the numbers between them, and gives no way to
// notice. Registering the axis and its values is one call, and after that a
// typo is a 404 with the valid options listed rather than a silently wrong P&L.
//
// An axis can opt out with `allow_ad_hoc_values` where the values genuinely are
// open-ended (an invoice reference, say) — but that is a choice made once, per
// axis, not per line.

import type { Doc, Id } from "../_generated/dataModel";
import { fail } from "../lib/errors";
import type { ReadCtx } from "./context";

export async function validateDimensions(
  ctx: ReadCtx,
  entityId: Id<"entities">,
  dimensions: Record<string, string> | undefined,
  field: string,
): Promise<Record<string, string> | undefined> {
  if (!dimensions || Object.keys(dimensions).length === 0) return undefined;

  const axes = await ctx.db
    .query("dimensionAxes")
    .withIndex("by_entity", (q) => q.eq("entityId", entityId))
    .collect();

  if (axes.length === 0) {
    fail("not_found", "This entity has no reporting dimensions defined.", {
      field,
      hint:
        "Create the axis first: POST /v1/entities/{entity}/dimensions " +
        '{"key":"cost_center","name":"Cost centre"}, then add its values. ' +
        "Dimensions are registered up front so a mistyped value cannot become a new one.",
      details: { received: Object.keys(dimensions) },
    });
  }

  const byKey = new Map(axes.map((a) => [a.key, a] as const));
  const out: Record<string, string> = {};

  for (const [key, value] of Object.entries(dimensions)) {
    const axis = byKey.get(key);
    if (!axis) {
      fail("not_found", `"${key}" is not a reporting dimension on this entity.`, {
        field: `${field}.${key}`,
        hint: `Defined axes: ${axes.map((a) => a.key).join(", ")}. Add a new one with POST /v1/entities/{entity}/dimensions.`,
        details: { available_axes: axes.map((a) => a.key) },
      });
    }
    if (!axis.isActive) {
      fail("invalid_field", `The "${key}" dimension is archived.`, { field: `${field}.${key}` });
    }
    if (typeof value !== "string" || !value.trim()) {
      fail("invalid_field", `\`${field}.${key}\` must be a non-empty value code.`, {
        field: `${field}.${key}`,
      });
    }

    const code = value.trim();
    if (axis.allowAdHocValues) {
      out[key] = code;
      continue;
    }

    const known = await ctx.db
      .query("dimensionValues")
      .withIndex("by_axis_code", (q) => q.eq("axisId", axis._id).eq("code", code))
      .unique();

    if (!known) {
      const all = await ctx.db
        .query("dimensionValues")
        .withIndex("by_entity_axis", (q) => q.eq("entityId", entityId).eq("axisKey", key))
        .collect();
      fail("not_found", `"${code}" is not a value of the "${key}" dimension.`, {
        field: `${field}.${key}`,
        hint:
          (all.length
            ? `Valid values: ${all.filter((v) => v.isActive).map((v) => v.code).join(", ")}. `
            : `No values are defined for "${key}" yet. `) +
          `Add one with POST /v1/entities/{entity}/dimensions/${key}/values, or set ` +
          `\`allow_ad_hoc_values\` on the axis if its values are genuinely open-ended.`,
        details: { axis: key, valid_values: all.filter((v) => v.isActive).map((v) => v.code) },
      });
    }
    if (!known.isActive) {
      fail("invalid_field", `"${code}" on the "${key}" dimension is archived.`, {
        field: `${field}.${key}`,
      });
    }
    out[key] = code;
  }

  return out;
}

/** Parse `?dimension=cost_center:eng` (repeatable via comma) into a filter. */
export function parseDimensionFilter(raw: string | undefined): Record<string, string> | null {
  if (!raw) return null;
  const out: Record<string, string> = {};
  for (const part of raw.split(",")) {
    const [key, ...rest] = part.split(":");
    const value = rest.join(":");
    if (!key.trim() || !value.trim()) {
      fail("invalid_field", `\`dimension\` must be formatted "axis:value".`, {
        field: "dimension",
        hint: 'For example `?dimension=cost_center:eng`. Combine several with a comma: `cost_center:eng,project:atlas`.',
      });
    }
    out[key.trim()] = value.trim();
  }
  return out;
}

export function matchesDimensions(
  line: { dimensions?: Record<string, string> },
  filter: Record<string, string> | null,
): boolean {
  if (!filter) return true;
  for (const [key, value] of Object.entries(filter)) {
    // "__unallocated" selects lines that carry no value on that axis, which is
    // the only way to see what is missing rather than what is present.
    if (value === "__unallocated") {
      if (line.dimensions?.[key]) return false;
    } else if (line.dimensions?.[key] !== value) {
      return false;
    }
  }
  return true;
}

export async function loadAxis(
  ctx: ReadCtx,
  entityId: Id<"entities">,
  ref: string,
): Promise<Doc<"dimensionAxes">> {
  const byKey = await ctx.db
    .query("dimensionAxes")
    .withIndex("by_entity_key", (q) => q.eq("entityId", entityId).eq("key", ref))
    .unique();
  if (byKey) return byKey;

  const byId = await ctx.db
    .query("dimensionAxes")
    .withIndex("by_public_id", (q) => q.eq("publicId", ref))
    .unique();
  if (byId && byId.entityId === entityId) return byId;

  const all = await ctx.db
    .query("dimensionAxes")
    .withIndex("by_entity", (q) => q.eq("entityId", entityId))
    .collect();
  fail("not_found", `No reporting dimension "${ref}" on this entity.`, {
    field: "axis",
    hint: all.length
      ? `Defined axes: ${all.map((a) => a.key).join(", ")}.`
      : "None are defined. Create one with POST /v1/entities/{entity}/dimensions.",
  });
}
