"use client";

// Cost centres, projects and departments, wherever they are READ.
//
// Ledger calls them dimensions and models them as axes: a journal line carries
// `{cost_center: "eng"}`, the axis and its values are registered up front, and
// every report can be sliced by one. Three things in this app need the same
// pieces of that — the two screens under `/dimensions`, the reports that filter
// by one, and every table that shows a line — so the pieces live here.
//
// THE TAG SHOWS CODES, NOT NAMES, and that is deliberate rather than lazy. The
// code is what is on the line; resolving it to "Engineering" would mean
// fetching `/dimensions` from inside a table of forty rows, and that endpoint
// walks every posting in the entity to compute coverage. The account and tax
// columns beside it already show codes, so a reader is not being asked to learn
// a second habit.

import type { ReactNode } from "react";
import { useEntityId, useLedger } from "@/lib/ledger/client";
import { api } from "@/lib/ledger/paths";
import type { DimensionList } from "@/lib/ledger/types";
import type { LedgerResult } from "@/lib/ledger/client";

/**
 * The code every report uses for movement carrying no value on the axis.
 *
 * Reserved by the API — `POST .../values` refuses it — which is what makes it
 * safe for a screen to read it as "untagged" wherever it appears, rather than
 * as a cost centre somebody unfortunately named.
 */
export const UNALLOCATED = "__unallocated";

/** Every axis on this entity, with its values and its coverage. One path, so
 *  every screen that asks shares the one cached response. */
export function useDimensionAxes(): LedgerResult<DimensionList> {
  const entityId = useEntityId();
  return useLedger<DimensionList>(entityId ? api(entityId, "/dimensions") : null);
}

/**
 * The dimension filter over a report — one `axis:code`, as the API spells it.
 *
 * RENDERS NOTHING when the entity has no axes. A filter for a feature nobody
 * has set up is a control that can only disappoint, and the reports it sits on
 * are perfectly good without it.
 *
 * The value is passed through to `?dimension=` untouched, including
 * `axis:__unallocated` — which is not a hack but the documented way to ask
 * "what did nobody tag", and the most useful thing on the menu.
 */
export function DimensionFilter({
  value,
  onChange,
  label = "Dimension",
}: {
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  label?: string;
}) {
  const axes = useDimensionAxes();
  const rows = (axes.data?.data ?? []).filter((a) => a.is_active);
  if (rows.length === 0) return null;

  return (
    <label className="block">
      <span className="eyebrow">{label}</span>
      <select
        className="mt-1.5 w-full"
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value || undefined)}
      >
        <option value="">Whole entity</option>
        {rows.map((axis) => (
          <optgroup key={axis.key} label={axis.name}>
            {(axis.values ?? []).map((v) => (
              <option key={v.code} value={`${axis.key}:${v.code}`}>
                {v.name === v.code ? v.code : `${v.name} (${v.code})`}
              </option>
            ))}
            {/* Last, and named in words rather than by its reserved code: it is
                a question about the axis, not one of its values. */}
            <option value={`${axis.key}:${UNALLOCATED}`}>Untagged</option>
          </optgroup>
        ))}
      </select>
    </label>
  );
}

/** `cost_center:eng` → "Engineering", when the axes are to hand. Falls back to
 *  the filter string itself, which is still readable. */
export function describeDimensionFilter(
  filter: string | undefined,
  axes: DimensionList | undefined,
): string | undefined {
  if (!filter) return undefined;
  const [axisKey, code] = filter.split(":");
  const axis = axes?.data.find((a) => a.key === axisKey);
  const axisName = axis?.name ?? axisKey;
  if (code === UNALLOCATED) return `${axisName}: untagged`;
  const value = axis?.values?.find((v) => v.code === code);
  return `${axisName}: ${value?.name ?? code}`;
}

/**
 * The tags on one line, as they are stored: axis key, then value code.
 *
 * NOT `.chip` — a chip is uppercase tracked mono, which is right for a status
 * said once at the top of a screen and wrong for something repeated on every
 * posting of a forty-line entry. This keeps the row's own size and case, like
 * `.mention` does in a sentence.
 */
export function DimensionTags({ dimensions }: { dimensions?: Record<string, string> }) {
  const entries = Object.entries(dimensions ?? {});
  if (entries.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1 mt-1">
      {entries.map(([axis, code]) => (
        <span
          key={axis}
          className="inline-flex items-baseline gap-1 rounded-md px-1.5 py-[1px] leading-[1.5]"
          style={{ background: "rgba(86, 84, 230, 0.10)" }}
          title={`${axis}: ${code}`}
        >
          <span className="font-mono text-[10px] text-[var(--steel)]">{axis}</span>
          <span className="text-[11.5px] font-medium text-[var(--indigo)]">{code}</span>
        </span>
      ))}
    </span>
  );
}

/**
 * How much of the P&L carries an axis, as a bar and a figure.
 *
 * A percentage alone does not say whether it is a real number: 100% of a period
 * in which nothing moved is not coverage. So `null` prints as "—" and the line
 * count underneath is what turns the bar into evidence.
 */
export function Coverage({
  percent,
  taggedLines,
  totalLines,
}: {
  percent: number | null | undefined;
  taggedLines?: number;
  totalLines?: number;
}) {
  if (percent === null || percent === undefined) {
    return <span className="text-[var(--steel)]">—</span>;
  }
  // Amber below half: an axis that half the movement ignores cannot be reported
  // on, and the number should say so before somebody builds a board pack on it.
  const tone = percent >= 90 ? "var(--cyan-text)" : percent >= 50 ? "var(--ink)" : "var(--amber)";
  return (
    <span className="flex flex-col gap-1">
      <span className="flex items-center gap-2">
        <span
          aria-hidden
          className="h-[5px] w-full max-w-[90px] rounded-full overflow-hidden"
          style={{ background: "rgba(var(--ink-rgb),0.08)" }}
        >
          <span
            className="block h-full rounded-full"
            style={{ width: `${Math.min(100, Math.max(0, percent))}%`, background: tone }}
          />
        </span>
        <span className="tnum text-[12.5px] font-medium" style={{ color: tone }}>
          {percent}%
        </span>
      </span>
      {totalLines !== undefined && (
        <span className="text-[11px] text-[var(--steel)] tabular-nums">
          {taggedLines} of {totalLines} lines
        </span>
      )}
    </span>
  );
}

/** A labelled row in a form — the same shape `Fact` gives a detail page, so a
 *  dialog that edits what a page shows reads as the same object. */
export function FormRow({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="eyebrow">{label}</span>
      <div className="mt-1.5">{children}</div>
      {hint && <span className="block subtle text-[12px] mt-1">{hint}</span>}
    </label>
  );
}
