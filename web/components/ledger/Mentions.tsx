"use client";

// What `@` can point at, and the menu that finds it.
//
// A prompt about bookkeeping is nearly always a prompt ABOUT SOMETHING — this
// bill, that account, this customer — and typing the name of the thing leaves
// the agent to guess which one. "Acme" is two customers in half the books that
// exist. So `@` puts the record itself into the sentence: the reader sees a
// badge, and the agent receives the public id beside the label it was shown as.
//
// THE ID IS THE POINT. `@Acme Ltd (pty_9f3ak2…)` costs the agent nothing to
// resolve — `GET /v1/entities/{e}/parties/pty_9f3ak2…` is one call and cannot
// come back with the wrong Acme — whereas a name has to be searched, ranked and
// guessed at, and the guess is invisible when it is wrong. The label rides
// along because the transcript is read by people too.
//
// THE KINDS ARE THE NAV, near enough. What somebody can reference is what the
// sidebar already taught them these books contain, which is why there is no
// concept here that does not already have a screen.

import { useEffect, useState } from "react";
import { useEntities, useLedger, qs } from "@/lib/ledger/client";
import { api } from "@/lib/ledger/paths";
import { day } from "@/lib/ledger/format";
import type {
  Account,
  Expense,
  LedgerDocument,
  Page as PageEnvelope,
  Party,
  Payment,
  TradeDocument,
} from "@/lib/ledger/types";
import { SECTION_ICONS, type PhosphorIcon } from "@/components/shell/sections";

export type MentionKind =
  | "entity"
  | "account"
  | "party"
  | "invoice"
  | "bill"
  | "expense"
  | "payment"
  | "document";

export type Mention = {
  kind: MentionKind;
  /** The public id — `bill_9f3ak2…`. What the agent acts on. */
  id: string;
  /** What the badge reads as, and what the agent is told the id was called. */
  label: string;
  /** The disambiguating line under it in the menu. Never sent. */
  sub?: string;
};

/**
 * A mention, as it reaches the agent.
 *
 * Label first because the sentence has to still read like a sentence — "post
 * @BILL-0007 (bill_9f3…) to @6500 Office supplies (acc_2k1…)" is a legible
 * instruction, and a bare pair of ids is not. The parenthesis is the machine's
 * half; every id in this API carries a prefix that says what it is, so nothing
 * more is needed to make it unambiguous.
 */
export function mentionToken(mention: Pick<Mention, "id" | "label">): string {
  return `@${mention.label} (${mention.id})`;
}

// ------------------------------------------------------------- what @ finds

type Source<T> = {
  kind: MentionKind;
  /** The heading over its group in the menu, and its filter chip. */
  plural: string;
  icon: PhosphorIcon;
  /** The list to search, or null for a kind that is not fetched (entities are
   *  already in hand). `query` is what was typed after the `@`. */
  path: ((entityId: string, query: string) => string) | null;
  to: (row: T) => Mention;
};

/** How many of each kind the menu offers. Small on purpose: eight kinds at ten
 *  rows each is a screenful of results nobody reads, and the answer to "it's
 *  not in the list" is a more specific query rather than more scrolling. */
const PER_KIND = 5;

const search = (to: string) => (entityId: string, query: string) =>
  api(entityId, `${to}${qs({ search: query, limit: PER_KIND })}`);

/**
 * The catalog, in the order the menu shows it.
 *
 * Accounts and people first because they are what most instructions are about
 * ("book it to…", "chase…"), then the documents in the order the sidebar lists
 * them. The entity is LAST and only surfaces when it is searched for: a
 * reference to the books you are already looking at is redundant nine times in
 * ten, and the tenth is somebody saying "compare this with the other company".
 */
const SOURCES = [
  {
    kind: "account",
    plural: "Accounts",
    icon: SECTION_ICONS.accounts,
    path: search("/accounts"),
    to: (a: Account) => ({
      kind: "account" as const,
      id: a.id,
      label: `${a.code} ${a.name}`,
      sub: a.type,
    }),
  } satisfies Source<Account>,
  {
    kind: "party",
    plural: "Customers & vendors",
    icon: SECTION_ICONS.parties,
    path: search("/parties"),
    to: (p: Party) => ({
      kind: "party" as const,
      id: p.id,
      label: p.name,
      sub: p.kind === "both" ? "customer & vendor" : p.kind,
    }),
  } satisfies Source<Party>,
  {
    kind: "invoice",
    plural: "Invoices",
    icon: SECTION_ICONS.invoices,
    path: search("/invoices"),
    to: (d: TradeDocument) => ({
      kind: "invoice" as const,
      id: d.id,
      label: d.number,
      sub: `${d.customer?.name ?? "—"} · ${d.total_formatted} · ${day(d.issue_date)}`,
    }),
  } satisfies Source<TradeDocument>,
  {
    kind: "bill",
    plural: "Bills",
    icon: SECTION_ICONS.bills,
    path: search("/bills"),
    to: (d: TradeDocument) => ({
      kind: "bill" as const,
      id: d.id,
      label: d.number,
      sub: `${d.vendor?.name ?? "—"} · ${d.total_formatted} · ${day(d.issue_date)}`,
    }),
  } satisfies Source<TradeDocument>,
  {
    kind: "payment",
    plural: "Payments",
    icon: SECTION_ICONS.payments,
    path: search("/payments"),
    to: (p: Payment) => ({
      kind: "payment" as const,
      // A payment has no number to be known by, so the badge says what it was:
      // who, and how much. Without the amount two payments to one vendor in one
      // month are the same badge twice.
      id: p.id,
      label: `${p.party?.name ?? (p.direction === "received" ? "Received" : "Paid")} ${p.amount_formatted}`,
      sub: `${p.direction === "received" ? "received" : "paid"} · ${day(p.date)}`,
    }),
  } satisfies Source<Payment>,
  {
    kind: "expense",
    plural: "Expenses",
    icon: SECTION_ICONS.expenses,
    path: search("/expenses"),
    to: (e: Expense) => ({
      kind: "expense" as const,
      id: e.id,
      label: `${e.vendor?.name ?? "Expense"} ${e.total_formatted}`,
      sub: day(e.date),
    }),
  } satisfies Source<Expense>,
  {
    kind: "document",
    plural: "Documents",
    icon: SECTION_ICONS.documents,
    path: search("/documents"),
    to: (d: LedgerDocument) => ({
      kind: "document" as const,
      id: d.id,
      label: d.name,
      sub: d.linked ? `attached to ${d.linked.id}` : "not attached",
    }),
  } satisfies Source<LedgerDocument>,
  {
    kind: "entity",
    plural: "Companies",
    icon: SECTION_ICONS.overview,
    // Already in hand — `useEntities` holds the switcher's list — so this one
    // is filtered in the browser rather than asked for again.
    path: null,
    to: (e: { id: string; name: string; jurisdiction: string; functional_currency: string }) => ({
      kind: "entity" as const,
      id: e.id,
      label: e.name,
      sub: `${e.jurisdiction} · ${e.functional_currency}`,
    }),
  },
] as const;

export const MENTION_ICONS: Record<MentionKind, PhosphorIcon> = Object.fromEntries(
  SOURCES.map((s) => [s.kind, s.icon]),
) as Record<MentionKind, PhosphorIcon>;

export type MentionGroup = { kind: MentionKind; plural: string; items: Mention[] };

// ------------------------------------------------------------------ the search

/**
 * What `@<query>` finds, across every kind at once.
 *
 * ONE HOOK PER KIND, unconditionally, with the path set to null for the ones
 * that are not wanted — which is what lets the caller open and close the menu,
 * and switch which kind it is scoped to, without breaking the rules of hooks.
 * `useLedger` caches by path at module level, so backspacing over a query
 * re-renders from the cache instead of asking again.
 *
 * The query is DEBOUNCED by the caller. Every keystroke fanning out to seven
 * endpoints would be seven times the load for six answers nobody read.
 */
function useSource<T>(
  source: { path: ((entityId: string, query: string) => string) | null; to: (row: T) => Mention },
  entityId: string | null,
  query: string | null,
): { items: Mention[]; loading: boolean } {
  const path =
    source.path && entityId && query !== null ? source.path(entityId, query) : null;
  const { data, loading } = useLedger<PageEnvelope<T>>(path);
  return { items: (data?.data ?? []).map(source.to), loading };
}

export type MentionSearch = {
  groups: MentionGroup[];
  /** True while there is nothing to show for this query YET. False once any
   *  kind has answered from cache, so a menu re-opened on the same query does
   *  not flash a skeleton over rows it already has. */
  loading: boolean;
};

export function useMentionSearch(entityId: string | null, query: string | null): MentionSearch {
  // Fixed order, fixed count — the array below is indexed positionally by the
  // groups it builds, so `SOURCES` may not become conditional.
  const accounts = useSource(SOURCES[0], entityId, query);
  const parties = useSource(SOURCES[1], entityId, query);
  const invoices = useSource(SOURCES[2], entityId, query);
  const bills = useSource(SOURCES[3], entityId, query);
  const payments = useSource(SOURCES[4], entityId, query);
  const expenses = useSource(SOURCES[5], entityId, query);
  const documents = useSource(SOURCES[6], entityId, query);

  const { entities } = useEntities();
  const needle = (query ?? "").trim().toLowerCase();
  const companies =
    query === null || needle === ""
      ? []
      : (entities ?? [])
          .filter((e) => e.name.toLowerCase().includes(needle))
          .slice(0, PER_KIND)
          .map(SOURCES[7].to);

  const fetched = [accounts, parties, invoices, bills, payments, expenses, documents];
  const found = [...fetched.map((f) => f.items), companies];
  return {
    groups: SOURCES.map((s, i) => ({ kind: s.kind, plural: s.plural, items: found[i] })).filter(
      (g) => g.items.length > 0,
    ),
    // EVERY kind still in flight, not any: the first one to answer is enough to
    // put rows on screen, and the six that follow arrive under them. Waiting for
    // the slowest would hold a complete answer back for an incomplete one.
    loading: query !== null && fetched.every((f) => f.loading),
  };
}

/** A debounced copy of a value. The menu's query goes through this so that
 *  typing "office" is one round of requests rather than six. */
export function useDebounced<T>(value: T, ms: number): T {
  const [held, setHeld] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setHeld(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return held;
}

// -------------------------------------------------------------------- the menu

/**
 * The list `@` opens.
 *
 * Above the box rather than at the caret. A menu that follows the caret has to
 * know where the caret IS, which means measuring a range on every keystroke and
 * flipping the panel when it would fall off the screen — for a box that is
 * three lines tall at the bottom of the window, where "above the box" and "at
 * the caret" are the same place to within a line of text.
 *
 * Selection is the CALLER's state. The arrow keys are pressed in the editor,
 * not here, and a menu that owned its own index would have to be told about
 * every one of them through a ref.
 */
export function MentionMenu({
  groups,
  loading,
  flat,
  index,
  onHover,
  onPick,
}: {
  groups: MentionGroup[];
  loading: boolean;
  /** The groups flattened in display order — the array `index` points into. */
  flat: Mention[];
  index: number;
  onHover: (i: number) => void;
  onPick: (mention: Mention) => void;
}) {
  if (groups.length === 0) {
    return (
      <div className="composer-menu px-4 py-3 text-[12.5px] text-[var(--steel)]">
        {loading ? "Looking…" : "Nothing matches. Keep typing, or press Escape."}
      </div>
    );
  }

  let n = -1;
  return (
    <div
      role="listbox"
      aria-label="Reference something in these books"
      className="composer-menu max-h-[min(320px,45vh)] overflow-y-auto p-1.5"
    >
      {groups.map((group) => (
        <div key={group.kind}>
          <div className="eyebrow px-2.5 pt-2 pb-1">{group.plural}</div>
          {group.items.map((item) => {
            n += 1;
            const i = n;
            const Icon = MENTION_ICONS[item.kind];
            return (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={i === index}
                onMouseEnter={() => onHover(i)}
                // `onMouseDown` with the default prevented, not `onClick`: the
                // caret in the editor is what the pick REPLACES, and a click
                // that blurs first has already thrown that position away.
                onMouseDown={(e) => {
                  e.preventDefault();
                  onPick(item);
                }}
                className="flex w-full items-center gap-2.5 rounded-[10px] border-none px-2.5 py-1.5 text-left font-[inherit] cursor-pointer"
                style={{ background: i === index ? "var(--paper-deep)" : "transparent" }}
              >
                <Icon weight="duotone" className="w-4 h-4 shrink-0 text-[var(--steel)]" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px]">{item.label}</span>
                  {item.sub && (
                    <span className="block truncate text-[11px] text-[var(--steel)]">
                      {item.sub}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      ))}
      <div className="px-2.5 pt-1.5 pb-1 text-[10.5px] text-[var(--steel)] opacity-70">
        ↑↓ to move · Enter to reference · Esc to dismiss
      </div>
    </div>
  );
}
