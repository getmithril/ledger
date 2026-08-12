"use client";

// What the agent DID, between the things it said.
//
// A session used to be prose with gaps in it: two paragraphs, and four silent
// minutes in the middle where the agent was reading the ledger and posting
// entries with nothing on screen but three pulsing dots. The work was always
// recorded — the agent host has kept a row per tool call since before this
// screen existed — it was thrown away one layer up, and this is the other end
// of putting it back (`convex/agent.ts`, and `?include=timeline` on the host).
//
// CONSECUTIVE MACHINERY COLLAPSES INTO ONE BLOCK: a foldable count, then a
// compact row per call — a glyph, the tool's name, a one-line chip of what it
// was handed, and how long it took. Every row opens to the raw input and
// output. The prose stays prose, at full size, because that is still the thing
// somebody came to read; the machinery is available underneath it rather than
// competing with it.
//
// IT IS DELIBERATELY NOT A CHART. A time axis inside a transcript is a second
// reading mode in the middle of a conversation, and it re-scales every bar each
// time a row lands, so a settled block never looks the same twice. Latency is a
// number in a column. (This is the shape the agent host's own chat arrived at,
// the same way, after being a Gantt chart first.)

import { useEffect, useRef, useState } from "react";
import {
  Brain,
  CaretDown,
  FileText,
  Globe,
  HardDrives,
  MagnifyingGlass,
  PencilSimpleLine,
  SquaresFour,
  Terminal,
  WarningCircle,
  Wrench,
  type Icon,
} from "@phosphor-icons/react";

/**
 * A turn, as both sources give it.
 *
 * The screen reads two: `/v1`'s recorded transcript and the `agent.watch`
 * subscription. They are normalised to this one shape at the call site rather
 * than here, because this file should not know that one of them exists — see
 * the note on `Conversation` in the session page.
 */
export type Turn = {
  role: string;
  text: string;
  is_error?: boolean;
  at: string;
  /** Absent means prose. The agent host's vocabulary, unchanged: `tool_use`,
   *  `tool_result`, `thinking`, `span`. */
  kind?: string;
  tool_name?: string;
  tool_use_id?: string;
  duration_ms?: number;
};

export type TimelineRow = {
  id: string;
  toolName: string;
  input?: string;
  output?: string;
  /** Milliseconds, or undefined where nothing has ended this row yet. */
  durationMs?: number;
  /** A call with no result, or reasoning the agent has not acted on. Its clock
   *  counts up against the wall so a live block ticks rather than jumping when
   *  the next row lands. */
  running: boolean;
  startedAt: number;
  isError: boolean;
  variant: "tool" | "thinking" | "span";
};

export type TimelineNode = { kind: "turn"; turn: Turn } | { kind: "timeline"; rows: TimelineRow[] };

const isProse = (t: Turn) => (t.kind ?? "text") === "text";

/** ISO in, milliseconds out; an unparseable stamp is treated as "no clock"
 *  rather than as 1970, which would render a 56-year tool call. */
function at(turn: Turn): number {
  const ms = Date.parse(turn.at);
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * Fold the flat turn list into render nodes.
 *
 * Runs of machinery become one block; prose stays a turn of its own. A
 * `tool_result` is paired into the `tool_use` it answered — by `tool_use_id`,
 * which is the only thing that says two adjacent rows are one event — and then
 * skipped, so a call and its output are one row with a duration rather than
 * two rows the reader has to marry up.
 */
export function buildRenderList(turns: Turn[]): TimelineNode[] {
  const resultFor = new Map<string, { turn: Turn; index: number }>();
  turns.forEach((t, index) => {
    if (t.kind === "tool_result" && t.tool_use_id) resultFor.set(t.tool_use_id, { turn: t, index });
  });
  const paired = new Set<number>();

  const out: TimelineNode[] = [];
  let group: TimelineRow[] = [];
  const flush = () => {
    if (group.length) out.push({ kind: "timeline", rows: group });
    group = [];
  };

  turns.forEach((t, i) => {
    if (isProse(t)) {
      flush();
      out.push({ kind: "turn", turn: t });
      return;
    }
    // An id is enough to be stable across re-renders: the list only ever grows
    // at the end, so a row's position is its identity.
    const id = `${i}:${t.kind}:${t.tool_use_id ?? ""}`;
    const start = at(t);

    if (t.kind === "tool_use") {
      const result = t.tool_use_id ? resultFor.get(t.tool_use_id) : undefined;
      if (result) paired.add(result.index);
      group.push({
        id,
        toolName: t.tool_name ?? "tool",
        input: t.text,
        output: result?.turn.text,
        durationMs: result ? Math.max(0, at(result.turn) - start) : undefined,
        running: !result,
        startedAt: start,
        isError: result?.turn.is_error === true,
        variant: "tool",
      });
      return;
    }

    if (t.kind === "span") {
      // The one row not timed by when it arrived: a span is described after the
      // work is over, so it carries its own duration. The first line is the
      // summary and the rest expands.
      const newline = t.text.indexOf("\n");
      group.push({
        id,
        toolName: t.tool_name ?? "span",
        input: newline === -1 ? t.text : t.text.slice(0, newline),
        output: newline === -1 ? undefined : t.text.slice(newline + 1),
        durationMs: t.duration_ms,
        running: false,
        startedAt: start,
        isError: false,
        variant: "span",
      });
      return;
    }

    if (t.kind === "tool_result") {
      if (paired.has(i)) return; // Already folded into the call it answered.
      group.push({
        id,
        toolName: t.tool_name ?? "result",
        output: t.text,
        running: false,
        startedAt: start,
        isError: t.is_error === true,
        variant: "tool",
      });
      return;
    }

    // `thinking`, and anything a future host invents. A reasoning block runs
    // until the agent does the next thing — that IS the thinking time — so
    // nothing after it means it is still going.
    const next = turns[i + 1];
    group.push({
      id,
      toolName: "thinking",
      output: t.text,
      durationMs: next ? Math.max(0, at(next) - start) : undefined,
      running: !next,
      startedAt: start,
      isError: false,
      variant: t.kind === "thinking" ? "thinking" : "tool",
    });
  });

  flush();
  return out;
}

/** Wall-clock, for a reader: 220ms · 2.25s · 12s · 2m 05s. */
function duration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 10) return `${s.toFixed(2)}s`;
  if (s < 60) return `${Math.round(s)}s`;
  const m = Math.floor(s / 60);
  const rest = Math.round(s % 60);
  return rest ? `${m}m ${String(rest).padStart(2, "0")}s` : `${m}m`;
}

/** One line of what a call was handed: bash gets its command, a query its
 *  query, anything else its argument values. A bare string is itself. */
function preview(input: string | undefined): string {
  if (!input) return "";
  const text = input.trim();
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return text.replace(/\s+/g, " ");
  }
  if (typeof value === "string") return value.replace(/\s+/g, " ");
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const fields = value as Record<string, unknown>;
    if (typeof fields.command === "string") return fields.command.replace(/\s+/g, " ");
    if (typeof fields.query === "string") return fields.query.replace(/\s+/g, " ");
    return Object.values(fields)
      .map((x) => (typeof x === "string" ? x : JSON.stringify(x)))
      .join(", ")
      .replace(/\s+/g, " ");
  }
  try {
    return JSON.stringify(value).replace(/\s+/g, " ");
  } catch {
    return text.replace(/\s+/g, " ");
  }
}

/** A glyph per FAMILY of tool, matched on the name, because the tool list is
 *  open — the agent host can put a name on the wire this app has never heard.
 *  An unmatched one gets the wrench rather than nothing, so a row never loses
 *  its left column. */
const GLYPHS: Array<[RegExp, Icon]> = [
  [/^(bash|shell|exec|run)/, Terminal],
  [/(push|write|create|edit|replace|save|publish|post)/, PencilSimpleLine],
  [/(search|grep|glob|find)/, MagnifyingGlass],
  [/widget/, SquaresFour],
  [/(fetch|web|api_request|integration|http|url)/, Globe],
  [/(read|view|tree|status|pull|file|skill|ledger)/, FileText],
];

function glyphFor(row: TimelineRow): Icon {
  if (row.variant === "thinking") return Brain;
  if (row.variant === "span") return HardDrives;
  if (row.isError) return WarningCircle;
  const name = row.toolName.toLowerCase();
  for (const [pattern, icon] of GLYPHS) if (pattern.test(name)) return icon;
  return Wrench;
}

/** Tick only while `active`. When it goes false the last value sticks, so a
 *  settled block stops re-rendering entirely. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function summarize(rows: TimelineRow[]): string {
  const calls = rows.filter((r) => r.variant !== "thinking").length;
  const thoughts = rows.length - calls;
  const parts: string[] = [];
  if (calls) parts.push(`${calls} tool call${calls === 1 ? "" : "s"}`);
  if (thoughts) parts.push(`${thoughts} thought${thoughts === 1 ? "" : "s"}`);
  return parts.join(", ");
}

/**
 * A run of machinery, folded.
 *
 * OPEN BY DEFAULT while the session is live and shut once it has settled. The
 * two readers want opposite things: somebody watching a run wants to see it
 * working, and somebody opening a finished session wants the answer, with the
 * evidence one click away rather than in front of it.
 */
export function ToolTimeline({ rows, live }: { rows: TimelineRow[]; live: boolean }) {
  const now = useNow(live && rows.some((r) => r.running));
  const [open, setOpen] = useState(live);

  /**
   * Whether this is the block's first paint, which is the whole of the entry
   * animation's bookkeeping.
   *
   * A row animates in when its element MOUNTS and never again — a CSS animation
   * does not restart because the component re-rendered, and every row is keyed
   * by its id, so React mounts exactly the ones that are new. That is what makes
   * this safe next to a duration ticking four times a second: the class is on
   * the element from the start and nothing about it changes.
   *
   * All this ref decides is the DELAY. A conversation that is already there when
   * the screen opens comes in as a staggered list, the way a table does; a row
   * that lands mid-run has nothing to queue behind and arrives at once.
   */
  const firstPaint = useRef(true);
  useEffect(() => {
    firstPaint.current = false;
  }, []);

  const resolved = rows.map((r) =>
    r.running && live && r.startedAt
      ? { ...r, durationMs: Math.max(r.durationMs ?? 0, now - r.startedAt) }
      : r,
  );

  return (
    <div className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((x) => !x)}
        className="-mx-1.5 flex w-fit items-center gap-1.5 rounded-lg px-1.5 py-1 text-[12.5px] text-[var(--steel)] transition-colors duration-100 hover:bg-[rgba(var(--ink-rgb),0.05)]"
      >
        <CaretDown
          className="w-3 h-3 shrink-0 transition-transform duration-200"
          style={{ transform: open ? "rotate(0deg)" : "rotate(-90deg)" }}
        />
        <span className="tabular-nums">{summarize(resolved)}</span>
      </button>

      {/* 0fr → 1fr reveals the block by its own height, so folding it away
          never needs a measured pixel value. */}
      <div
        className="grid transition-[grid-template-rows,opacity] duration-300"
        style={{
          gridTemplateRows: open ? "1fr" : "0fr",
          opacity: open ? 1 : 0,
          transitionTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)",
        }}
      >
        {/* -mx-1 + px-1 keeps the rows at the same x while giving their hover
            pills room inside this clip box. */}
        <div className="min-h-0 -mx-1 overflow-hidden px-1">
          <div className="mt-1 flex flex-col gap-0.5">
            {resolved.map((row, i) => (
              <ToolRow key={row.id} row={row} stagger={firstPaint.current ? i : 0} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function ToolRow({ row, stagger }: { row: TimelineRow; stagger: number }) {
  const [open, setOpen] = useState(false);
  const thinking = row.variant === "thinking";
  const span = row.variant === "span";
  const Glyph = glyphFor(row);

  // Running glows amber; a span is muted on purpose — it is not something the
  // agent did, it is the machine underneath, and it should read as the
  // explanation for a neighbouring row rather than compete with it.
  const colour = row.isError
    ? "var(--red)"
    : row.running
      ? "var(--amber)"
      : span
        ? "var(--steel)"
        : "var(--ink-soft)";

  // A thinking row has no arguments: its first line is the preview and the
  // whole block is the detail.
  const line = thinking
    ? (row.output ?? "").trim().split("\n")[0]
    : preview(row.input) || (span ? "" : (row.output ?? "").split("\n")[0]);

  return (
    // The same arrival as a table row — 8px up, 260ms, `--row-i` behind the one
    // above it (`globals.css`). Shared rather than written again here because a
    // second easing for the same idea is how two parts of an app start feeling
    // like two apps; it also inherits the reduced-motion escape, which an
    // inline animation could not be given.
    <div className="list-row-enter" style={{ ["--row-i" as string]: stagger }}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((x) => !x)}
        className="group/row -mx-[3px] flex h-7 w-[calc(100%+6px)] min-w-0 items-center gap-2 rounded-lg px-[3px] text-left transition-colors duration-100 hover:bg-[rgba(var(--ink-rgb),0.05)]"
      >
        <span className="relative flex w-4 h-4 shrink-0 items-center justify-center">
          {row.running && !thinking ? (
            <span
              aria-label="running"
              className="w-[8px] h-[8px] rounded-full animate-pulse"
              style={{ background: "var(--amber)" }}
            />
          ) : (
            <Glyph
              className={`w-[13px] h-[13px] transition-opacity duration-100 group-hover/row:opacity-0 ${open ? "opacity-0" : ""}`}
              style={{ color: colour }}
            />
          )}
          {/* The caret lives in the glyph's slot and takes it over on hover: a
              row that opens says so where you are already looking, without
              spending a column on a triangle. */}
          <CaretDown
            className={`absolute w-3 h-3 transition-[opacity,transform] duration-150 group-hover/row:opacity-100 ${open ? "opacity-100" : "opacity-0"}`}
            style={{ color: "var(--steel)", transform: open ? "rotate(0deg)" : "rotate(-90deg)" }}
          />
        </span>

        <span
          className="shrink-0 text-[12.5px] font-medium"
          style={{
            color: row.isError ? "var(--red)" : "var(--ink)",
            fontFamily: thinking ? undefined : "var(--font-mono)",
          }}
        >
          {thinking ? "Thinking" : row.toolName}
        </span>

        {line ? (
          <span
            className="inline-flex h-[22px] min-w-0 flex-1 items-center rounded-[7px] px-1.5 text-[11.5px] transition-colors duration-100"
            style={{
              color: "var(--ink-soft)",
              background: "rgba(var(--ink-rgb),0.05)",
              boxShadow: "inset 0 0 0 1px var(--rule)",
              fontFamily: thinking ? undefined : "var(--font-mono)",
            }}
          >
            {/* The ellipsis has to live on a block-level child: text directly
                inside a flex container is an anonymous item, which
                `text-overflow` never reaches. */}
            <span className="min-w-0 truncate">{line}</span>
          </span>
        ) : (
          <span className="min-w-0 flex-1" />
        )}

        <span
          className="shrink-0 text-[11px] tabular-nums whitespace-nowrap"
          style={{
            color: row.running ? "var(--amber)" : "var(--steel)",
            fontFamily: "var(--font-mono)",
          }}
        >
          {row.durationMs !== undefined && row.durationMs > 0 ? duration(row.durationMs) : ""}
        </span>
      </button>

      {/* Hung off a left rule so it reads as belonging to the row above rather
          than as a new block. */}
      <div
        className="grid transition-[grid-template-rows,opacity] duration-300"
        style={{
          gridTemplateRows: open ? "1fr" : "0fr",
          opacity: open ? 1 : 0,
          transitionTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)",
        }}
      >
        <div className="min-h-0 overflow-hidden">
          <div
            className="mt-0.5 mb-1.5 ml-2 flex flex-col gap-2 py-0.5 pl-3.5"
            style={{ borderLeft: "1px solid var(--rule)" }}
          >
            {row.input && !thinking && <ToolIO label="Input" text={row.input} />}
            {row.output && (
              <ToolIO
                label={row.isError ? "Error" : thinking ? "Reasoning" : "Output"}
                text={row.output}
                error={row.isError}
                prose={thinking}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function ToolIO({
  label,
  text,
  error,
  prose,
}: {
  label: string;
  text: string;
  error?: boolean;
  prose?: boolean;
}) {
  return (
    <div>
      <div
        className="text-[10px] uppercase tracking-[0.06em] mb-[3px]"
        style={{ color: error ? "var(--red)" : "var(--steel)" }}
      >
        {label}
      </div>
      <pre
        className="m-0 px-2.5 py-2 text-[11.5px] leading-[1.55] whitespace-pre-wrap break-words rounded-lg max-h-[360px] overflow-y-auto"
        style={{
          color: "var(--ink-soft)",
          background: "var(--paper-deep)",
          border: "1px solid var(--line)",
          fontFamily: prose ? "var(--font-body)" : "var(--font-mono)",
        }}
      >
        {text}
      </pre>
    </div>
  );
}
