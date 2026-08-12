// Ason's figures, on screen.
//
// They speak DECIMALS — `8500.5` francs — and this product speaks minor units
// everywhere else, so a payroll screen showing their numbers has to convert
// before it can use `money()` and get the same alignment, grouping and minus
// sign as every other figure in the app.
//
// FOR DISPLAY ONLY, and that is the whole reason this is allowed to look like
// `toMinor` in `connectors/ason/components.mjs` without being a second copy of
// it. The conversion that MATTERS — the one whose rounding lands in a journal
// entry — happens in the connector, server side, on the way to `POST
// /payroll/runs`, and nothing here is ever posted anywhere. If the two ever
// disagreed by a rappen the books would still be right and a label would be
// wrong, which is the correct place for that risk to sit.

import { money } from "@/lib/ledger/format";
import type { AsonLookupData } from "./types";

/**
 * A decimal from Ason, as minor units.
 *
 * `.toFixed(6)` before rounding is not decoration: `8.165 * 100` is
 * `816.4999999999999` in binary floating point, and rounding that gives 8.16
 * where the payslip says 8.17. Collapse the representation error, then round
 * half away from zero — the rule the ledger uses everywhere.
 */
export function toMinor(value: number, factor = 100): number {
  const scaled = Number((value * factor).toFixed(6));
  return scaled < 0 ? -Math.round(-scaled) : Math.round(scaled);
}

/** One of their figures, formatted like every other figure in the product. */
export function asonMoney(value: number | undefined, currency: string): string {
  if (value === undefined || value === null || Number.isNaN(value)) return "—";
  return money(toMinor(value), currency);
}

/**
 * Their list endpoints answer `{count, items}`; their single-purpose ones
 * answer a bare array. Both are unwrapped here so no screen has to remember
 * which is which — a distinction that is theirs to make and nobody else's to
 * carry around.
 */
export function itemsOf<T>(body: unknown): T[] {
  if (Array.isArray(body)) return body as T[];
  const items = (body as { items?: unknown } | null)?.items;
  return Array.isArray(items) ? (items as T[]) : [];
}

/**
 * A day from a date input → the instant their API insists on.
 *
 * `2026-07-29` is refused with `Case value start must be UTC`, and so is
 * `2026-07-29T00:00:00+02:00`. What they mean by "UTC" is a `Z` on the end;
 * the time of day is free. Since a `<input type="date">` produces exactly the
 * form they reject, every date this app sends goes through here — which is
 * also the only place that rule is written down.
 *
 * An END takes the last second of the day rather than its first. Their model
 * does not say whether the end is inclusive, and at day granularity
 * `23:59:59Z` is right under either reading: inclusive, it covers the whole
 * day; exclusive, it covers all but its final second. Sending `00:00:00Z`
 * would drop a whole day if the end is exclusive, and an absence a day short
 * is a wrong wage.
 */
export function toUtcInstant(
  day: string | undefined,
  edge: "start" | "end" = "start",
): string | undefined {
  if (!day) return undefined;
  // Already an instant — a value read back off one of their records.
  if (day.includes("T")) return day.endsWith("Z") ? day : `${day.replace(/[+-]\d{2}:\d{2}$/, "")}Z`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  return `${day}T${edge === "end" ? "23:59:59" : "00:00:00"}Z`;
}

/**
 * A lookup table plus a field's settings → the options for a select.
 *
 * `lookupSettings` names two properties of the row: `valueFieldName` is what
 * the engine stores, `textFieldName` is what a person reads. For
 * `CH.Swissdec.Country` those are `IsoCode2` and `Name`, so Spain is submitted
 * as "ES" and shown as "Spain" — and the row's own `key` is "Spain", which is
 * neither. Using the key would have written the display name into a coded
 * field and been refused on submit, or worse, accepted.
 *
 * Everything degrades rather than throws: a row whose `value` will not parse
 * falls back to its key, and a missing setting falls back to the whole parsed
 * value. A lookup this app cannot read must still produce a usable list.
 */
export function lookupOptions(
  data: AsonLookupData | undefined,
  settings: { valueFieldName?: string; textFieldName?: string } | undefined,
): { value: string; label: string }[] {
  const rows = data?.values ?? [];
  const options: { value: string; label: string }[] = [];

  for (const row of rows) {
    let parsed: unknown = undefined;
    if (typeof row.value === "string") {
      try {
        parsed = JSON.parse(row.value);
      } catch {
        parsed = row.value;
      }
    }

    const pick = (field: string | undefined): string | undefined => {
      if (!field || typeof parsed !== "object" || parsed === null) return undefined;
      const found = (parsed as Record<string, unknown>)[field];
      return found === undefined || found === null ? undefined : String(found);
    };

    const value =
      pick(settings?.valueFieldName) ??
      (typeof parsed === "string" ? parsed : undefined) ??
      row.key;
    const label = pick(settings?.textFieldName) ?? row.key ?? value;
    if (value !== undefined && value !== "") options.push({ value, label: label ?? value });
  }

  // Two hundred and fifty-two countries arrive in whatever order their
  // regulation holds them; a person looking for Spain expects an alphabet.
  return options.sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * A case value on the wire: JSON, in a string.
 *
 * Their case fields carry `value: "8500"`, `value: "\"CH\""`, `value: "true"` —
 * the JSON encoding of the value, not the value — and a form that sent `CH`
 * where they expect `"CH"` would store a string that no lookup matches. So
 * every value written by these screens goes through here, and every value read
 * off one of their records comes back through `fromJsonValue`.
 */
export function toJsonValue(raw: string, valueType: string | undefined): string | undefined {
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  // A value that cannot be encoded as its type is DROPPED rather than sent in
  // the wrong one. `valueError` below is what stops it getting this far, and
  // what tells the person which field it was — this is the backstop, and it
  // must not lie about a type on the way out.
  if (valueError(trimmed, valueType)) return undefined;

  switch (valueType) {
    case "Integer":
    case "Decimal":
    case "Money":
    case "Percent":
    case "Hour":
    case "Day":
    case "Week":
    case "Month":
    case "Year":
    case "Distance":
    case "NumericBoolean":
      return String(Number(trimmed.replace(",", ".")));
    case "Boolean":
      return trimmed === "true" ? "true" : "false";
    default:
      // Dates included: they are JSON strings on their side, and the control
      // that produced this one already answers in ISO.
      return JSON.stringify(trimmed);
  }
}

/**
 * Why this text cannot be that type, in a sentence, or nothing.
 *
 * The form asks this BEFORE submitting, because the alternative is what
 * happened the first time somebody mistyped: `fds` in an Integer field was
 * encoded as the JSON string `"fds"` and sent, and Ason answered
 * `Invalid value for case field CH.Swissdec.EmployeeAddressCommunityId
 * (Integer): "fds"`. That is a true message and a bad experience — a round
 * trip to a payroll engine to be told what the field's own label already
 * implies.
 *
 * It checks the SHAPE and nothing else. Whether 9999 is a real community, or
 * that AHV number belongs to anybody, is the engine's to know and this app's
 * to stay out of.
 */
export function valueError(raw: string, valueType: string | undefined): string | undefined {
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;

  switch (valueType) {
    case "Integer":
      return /^-?\d+$/.test(trimmed) ? undefined : "This takes a whole number.";
    case "Decimal":
    case "Money":
    case "Percent":
    case "Hour":
    case "Day":
    case "Week":
    case "Month":
    case "Year":
    case "Distance":
    case "NumericBoolean":
      return Number.isFinite(Number(trimmed.replace(",", "."))) ? undefined : "This takes a number.";
    case "Date":
    case "DateTime":
      return /^\d{4}-\d{2}-\d{2}/.test(trimmed) ? undefined : "This takes a date.";
    case "Boolean":
      return trimmed === "true" || trimmed === "false" ? undefined : "This takes yes or no.";
    default:
      return undefined;
  }
}

/** The other direction, for showing a value they already hold. A string that
 *  is not JSON comes back unchanged rather than throwing — their older records
 *  are not uniformly encoded, and a detail screen must not blank itself over
 *  one field. */
export function fromJsonValue(value: string | undefined): string {
  if (value === undefined || value === null) return "";
  try {
    const parsed = JSON.parse(value) as unknown;
    if (parsed === null) return "";
    if (typeof parsed === "object") return value;
    return String(parsed);
  } catch {
    return value;
  }
}
