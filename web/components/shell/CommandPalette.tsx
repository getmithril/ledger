"use client";

// ⌘K — everything in these books, by name.
//
// The sidebar answers "what is in here"; this answers "take me to the thing I
// am already thinking of". Those are different questions, and the second one is
// the one somebody asks forty times a day: a bookkeeper working a statement has
// a vendor's name in their head, not a route.
//
// IT IS THE MENTION MENU, POINTED SOMEWHERE ELSE. `useMentionSearch` already
// searches accounts, people, invoices, bills, payments, expenses, documents and
// companies across one debounce, and the alternative was a second fan-out with
// its own idea of what these books contain. So the search is shared and only the
// verb differs: `@` puts the record into a sentence, ⌘K opens it.
//
// PAGES ARE FIRST AND FREE. They come from `nav.ts` — the same list the sidebar
// renders — and are filtered in the browser, so an empty palette is instant and
// makes no request at all. Records need a query before anything is fetched.
//
// THE BOX NEVER CHANGES SIZE. A palette that grows as answers land is a palette
// whose rows move under the cursor between the keypress and the click, and the
// row that was under it was the one you wanted. So it is 640×440 with the list
// scrolling inside, and while a query is in flight the list holds skeleton rows
// of exactly the height the real ones will be.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { MagnifyingGlass } from "@phosphor-icons/react";
import { useEntityId, useOrganization } from "@/lib/ledger/client";
import { href, type Scope } from "@/lib/ledger/paths";
import {
  MENTION_ICONS,
  useDebounced,
  useMentionSearch,
  type Mention,
  type MentionKind,
} from "@/components/ledger/Mentions";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import { DESTINATIONS } from "./nav";
import { type PhosphorIcon } from "./sections";
import { useNav } from "./PageTransition";

// ------------------------------------------------------------------ opening it

type Palette = { open: () => void };

const Ctx = createContext<Palette>({ open: () => {} });

/** For anything that wants to open the palette by hand — the sidebar row, and
 *  whatever else grows a search affordance later. */
export const useCommandPalette = () => useContext(Ctx);

/** How long the closing animation is given before the tree comes down. Must
 *  cover `.palette-panel--out` in globals.css. */
const OUT_MS = 120;

export function CommandPaletteProvider({ children }: { children: ReactNode }) {
  // Three states, not two: `closing` is on screen and on its way out, and a
  // boolean would have to unmount before the animation it is playing.
  const [phase, setPhase] = useState<"shut" | "open" | "closing">("shut");
  // Where focus was, so dismissing the palette gives it back rather than
  // dropping the reader at the top of the document.
  const returnTo = useRef<Element | null>(null);

  const open = useCallback(() => {
    returnTo.current = document.activeElement;
    setPhase("open");
  }, []);

  const close = useCallback(() => {
    setPhase((p) => (p === "open" ? "closing" : p));
    setTimeout(() => {
      setPhase((p) => (p === "closing" ? "shut" : p));
      const back = returnTo.current;
      if (back instanceof HTMLElement) back.focus();
    }, OUT_MS);
  }, []);

  // ONE listener for the whole app. On `keydown` at the document, so it answers
  // from inside the composer's contenteditable and from a page's own search box
  // alike — ⌘K is not text in any of them.
  //
  // Re-subscribed when the phase changes, which is what lets the same chord
  // close it again: adding and removing a listener is cheaper than a ref that
  // shadows state for the sake of one comparison.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "k" && e.key !== "K") return;
      if (!e.metaKey && !e.ctrlKey) return;
      e.preventDefault();
      // Closing takes the same path as Escape, so the animation and the focus
      // restore are not written twice.
      if (phase === "open") close();
      else open();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [phase, open, close]);

  const value = useMemo(() => ({ open }), [open]);

  return (
    <Ctx.Provider value={value}>
      {children}
      {phase !== "shut" && <Palette closing={phase === "closing"} onClose={close} />}
    </Ctx.Provider>
  );
}

/** The sidebar's own way in. A shortcut with no visible affordance is a
 *  shortcut only the person who built it knows about. */
export function SearchRow() {
  const { open } = useCommandPalette();
  return (
    <SidebarMenuButton tooltip="Search — ⌘K" onClick={open}>
      <MagnifyingGlass weight="duotone" />
      <span className="min-w-0 flex-1 truncate text-[var(--steel)]">Search</span>
      <Chord letter="K" />
    </SidebarMenuButton>
  );
}

/** ⌘ or Ctrl and a letter, decided in an effect rather than at render: the
 *  server has no idea which keyboard this is, and guessing would hydrate to a
 *  mismatch. The box holds its width through the one frame where the answer is
 *  unknown. Exported because the sidebar has a second chord to show and two
 *  copies of this guess is how they end up disagreeing.
 *
 *  The modifiers are written in each platform's own order — ⇧⌘O on a Mac,
 *  ^⇧O everywhere else — because a chord printed in the other system's order
 *  is read twice before it is believed. */
export function Chord({ letter, shift = false }: { letter: string; shift?: boolean }) {
  const [mac, setMac] = useState<boolean | null>(null);
  useEffect(() => setMac(/mac|iphone|ipad/i.test(navigator.userAgent)), []);
  const keys =
    mac === null ? "" : mac ? `${shift ? "⇧" : ""}⌘${letter}` : `^${shift ? "⇧" : ""}${letter}`;
  return (
    <kbd className="shrink-0 min-w-[24px] rounded border border-[var(--line)] px-1 py-px text-center font-sans text-[10px] leading-[14px] text-[var(--steel)] group-data-[collapsible=icon]:hidden">
      {keys}
    </kbd>
  );
}

// -------------------------------------------------------------- what it finds

/** A row, whatever it came from. Both halves of the palette reduce to this, so
 *  the arrow keys walk one list and know nothing about kinds. */
type Row = {
  key: string;
  label: string;
  sub?: string;
  icon: PhosphorIcon;
  to: string;
};

/**
 * Where a record opens.
 *
 * Four kinds have a page of their own and go straight to it. The rest go to the
 * list that holds them, and their `sub` says so — landing on the chart of
 * accounts having searched for "6500" is still two keystrokes better than
 * finding it by hand, and pretending an account has a detail page it does not
 * have would be worse than saying where you are going.
 *
 * A COMPANY IS THE EXCEPTION, and the most useful row in here: picking one
 * switches books, so it is the same address with a different entity in it.
 */
const DETAIL: Partial<Record<MentionKind, string>> = {
  invoice: "invoices",
  bill: "bills",
  payment: "payments",
  expense: "expenses",
};
const LIST: Partial<Record<MentionKind, { to: string; where: string }>> = {
  account: { to: "/accounts", where: "in the chart of accounts" },
  party: { to: "/parties", where: "in customers & vendors" },
  document: { to: "/documents", where: "in documents" },
};

function rowFor(scope: Scope, item: Mention): Row {
  const base = { key: item.id, label: item.label, icon: MENTION_ICONS[item.kind] };
  if (item.kind === "entity") {
    return {
      ...base,
      sub: item.sub ? `${item.sub} · switch to these books` : "switch to these books",
      to: href({ organizationId: scope.organizationId, entityId: item.id }),
    };
  }
  const detail = DETAIL[item.kind];
  if (detail) return { ...base, sub: item.sub, to: href(scope, `/${detail}/${item.id}`) };
  const list = LIST[item.kind];
  return {
    ...base,
    sub: [item.sub, list?.where].filter(Boolean).join(" · "),
    to: href(scope, list?.to ?? ""),
  };
}

/**
 * Pages, ranked.
 *
 * Three tiers and nothing cleverer: what the label starts with, what it
 * contains, and what its group contains. Fuzzy matching would put "Cash flow"
 * under "chart of accounts" for `ca`, and a palette whose first row is a
 * surprise is a palette you stop pressing Enter in.
 */
function pagesFor(scope: Scope, query: string): Row[] {
  const needle = query.trim().toLowerCase();
  const ranked = DESTINATIONS.map((d) => {
    const label = d.label.toLowerCase();
    const group = (d.group ?? "").toLowerCase();
    const rank = label.startsWith(needle)
      ? 0
      : label.includes(needle)
        ? 1
        : group.includes(needle)
          ? 2
          : 3;
    return { d, rank };
  })
    .filter((r) => needle === "" || r.rank < 3)
    .sort((a, b) => a.rank - b.rank);

  return ranked.map(({ d }) => ({
    key: `page:${d.to}`,
    label: d.label,
    sub: d.group,
    icon: d.icon,
    to: href(scope, d.to),
  }));
}

// ------------------------------------------------------------------- the box

/** Rows on screen at once, and therefore the number of skeletons. The list
 *  scrolls past this; the point is that the box does not. */
const SKELETONS = 7;

function Palette({ closing, onClose }: { closing: boolean; onClose: () => void }) {
  const entityId = useEntityId();
  const organization = useOrganization();
  const { leaveTo } = useNav();
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;

  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  const typed = query.trim();
  const settled = useDebounced(typed, 140);
  // Null until something is typed, which is what keeps opening the palette free:
  // `useMentionSearch` fetches nothing for a null query.
  const { groups, loading } = useMentionSearch(entityId, typed === "" ? null : settled);
  // The debounce is part of waiting. Between the keystroke and the fetch there
  // is nothing to show, and a list that empties for those 140ms flickers.
  const waiting = typed !== "" && (settled !== typed || loading);

  const sections = useMemo(() => {
    if (!scope) return [];
    const pages = pagesFor(scope, typed);
    return [
      ...(pages.length > 0 ? [{ title: "Pages", rows: pages }] : []),
      ...groups.map((g) => ({ title: g.plural, rows: g.items.map((i) => rowFor(scope, i)) })),
    ];
  }, [groups, scope, typed]);

  const flat = useMemo(() => sections.flatMap((s) => s.rows), [sections]);

  // Back to the top whenever the answer changes. Holding the old position would
  // leave the highlight on row nine of a list that now has three.
  useEffect(() => setIndex(0), [typed]);
  useEffect(() => {
    setIndex((i) => Math.min(i, Math.max(0, flat.length - 1)));
  }, [flat.length]);

  useEffect(() => {
    input.current?.focus();
  }, []);

  // Keep the highlighted row in view for the arrow keys. `nearest` so moving
  // one row scrolls by one row rather than centring the list on every press.
  useEffect(() => {
    list.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [index, flat.length]);

  const go = useCallback(
    (row: Row | undefined) => {
      if (!row) return;
      onClose();
      // Picking the page you are already on is a dismissal, not a navigation.
      // `leaveTo` fades the screen out and waits for a route change that will
      // never come — the same reason the link interceptor in `PageTransition`
      // checks this before intercepting.
      if (row.to === window.location.pathname) return;
      leaveTo(row.to);
    },
    [leaveTo, onClose],
  );

  if (!scope) return null;

  return (
    <div
      className={`fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh] ${
        closing ? "palette-veil--out" : "palette-veil"
      }`}
      style={{ background: "rgba(var(--ink-rgb), 0.28)", backdropFilter: "blur(2px)" }}
      // The veil is the dismiss target. `onMouseDown` rather than `onClick`, so
      // a drag that began on a row and ended out here does not close it.
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Find a page or a record"
        // Fixed, in both directions — see the header. The `max-h` is not a
        // second size: it never binds above a 540px-tall window, and below that
        // an unreachable footer is worse than a box of a different height.
        className={`surface flex h-[440px] max-h-[calc(100dvh-6rem)] w-[min(640px,100%)] flex-col overflow-hidden shadow-[0_24px_60px_rgba(0,0,0,0.22)] ${
          closing ? "palette-panel--out" : "palette-panel"
        }`}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
            return;
          }
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setIndex((i) => (flat.length === 0 ? 0 : (i + 1) % flat.length));
            return;
          }
          if (e.key === "ArrowUp") {
            e.preventDefault();
            setIndex((i) => (flat.length === 0 ? 0 : (i - 1 + flat.length) % flat.length));
            return;
          }
          if (e.key === "Enter") {
            e.preventDefault();
            go(flat[index]);
            return;
          }
          // The focus trap, in one line. There is exactly one focusable thing in
          // here — the input — and the rows are driven by the arrow keys, so Tab
          // has nowhere useful to go and must not leave a modal dialog to walk
          // the page behind it.
          if (e.key === "Tab") e.preventDefault();
        }}
      >
        <div className="flex h-[52px] shrink-0 items-center gap-2.5 border-b border-[var(--rule)] px-4">
          <MagnifyingGlass
            weight="duotone"
            className="h-4 w-4 shrink-0 text-[var(--steel)]"
            aria-hidden
          />
          <input
            ref={input}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find a page, a bill, a customer…"
            aria-label="Find a page or a record"
            // Focus never leaves the input — the arrow keys move a highlight,
            // not the caret — so the selected row is announced from here rather
            // than by focusing it. That is what `activedescendant` is for.
            role="combobox"
            aria-expanded
            aria-controls="palette-results"
            aria-activedescendant={flat[index] ? `palette-row-${index}` : undefined}
            autoComplete="off"
            spellCheck={false}
            className="min-w-0 flex-1 border-none bg-transparent text-[14px] text-[var(--ink)] outline-none placeholder:text-[var(--steel)]"
          />
          {/* Holds its place while nothing is loading, so the header does not
              reflow the moment a query goes out. */}
          <span
            aria-hidden
            className={`h-3.5 w-3.5 shrink-0 rounded-full border-2 border-[var(--line)] border-t-[var(--steel)] transition-opacity duration-150 ${
              waiting ? "animate-spin opacity-100" : "opacity-0"
            }`}
          />
        </div>

        <div
          ref={list}
          id="palette-results"
          role="listbox"
          aria-label="Results"
          className="min-h-0 flex-1 overflow-y-auto p-1.5"
        >
          {/* Keyed on the query, so each new answer fades up as one block
              instead of rows swapping in place. */}
          <div key={settled} className="palette-rows">
            {sections.map((section) => (
              <div key={section.title} role="group" aria-label={section.title}>
                <div className="eyebrow px-2.5 pb-1 pt-2">{section.title}</div>
                {section.rows.map((row) => {
                  // Identity, not a running counter: `flat` is built from these
                  // very objects, so this is the index the arrow keys move
                  // through without every section having to know its offset.
                  const i = flat.indexOf(row);
                  return (
                    <Result
                      key={row.key}
                      id={`palette-row-${i}`}
                      row={row}
                      selected={i === index}
                      onHover={() => setIndex(i)}
                      onPick={() => go(row)}
                    />
                  );
                })}
              </div>
            ))}

            {waiting && (
              <>
                <div className="eyebrow px-2.5 pb-1 pt-2">In these books</div>
                {Array.from({ length: SKELETONS }, (_, i) => (
                  <Skeleton key={i} i={i} />
                ))}
              </>
            )}

            {/* Only reachable with something typed: every page matches an empty
                query, so an empty palette is never an empty list. */}
            {!waiting && flat.length === 0 && (
              <p className="subtle m-0 px-2.5 pt-6 text-center">Nothing matches “{typed}”.</p>
            )}
          </div>
        </div>

        <div className="flex h-[32px] shrink-0 items-center gap-3 border-t border-[var(--rule)] px-3 text-[10.5px] text-[var(--steel)]">
          <span>↑↓ to move</span>
          <span>↵ to open</span>
          <span>esc to close</span>
          <span className="flex-1" />
          {/* The count, not the list, is what tells you whether to keep typing. */}
          {flat.length > 0 && <span className="tnum">{flat.length}</span>}
        </div>
      </div>
    </div>
  );
}

/** Every row is ONE LINE and exactly 38px, including the skeleton. Two-line rows
 *  would make the list's height depend on which kinds answered, which is the
 *  thing this box is built not to do. */
const ROW = "flex h-[38px] w-full items-center gap-2.5 rounded-[10px] px-2.5 text-left";

function Result({
  id,
  row,
  selected,
  onHover,
  onPick,
}: {
  id: string;
  row: Row;
  selected: boolean;
  onHover: () => void;
  onPick: () => void;
}) {
  const Icon = row.icon;
  return (
    <button
      id={id}
      type="button"
      role="option"
      // Out of the tab order: focus belongs to the input, and twenty tab stops
      // between the query and the footer is not a keyboard interface.
      tabIndex={-1}
      aria-selected={selected}
      data-selected={selected}
      onMouseMove={onHover}
      onClick={onPick}
      className={`${ROW} cursor-pointer border-none font-[inherit] transition-colors duration-100`}
      style={{ background: selected ? "var(--paper-deep)" : "transparent" }}
    >
      <Icon
        weight="duotone"
        className="h-4 w-4 shrink-0"
        style={{ color: selected ? "var(--ink)" : "var(--steel)" }}
        aria-hidden
      />
      <span className="shrink-0 max-w-[55%] truncate text-[13px]">{row.label}</span>
      {row.sub && (
        <span className="min-w-0 flex-1 truncate text-[11.5px] text-[var(--steel)]">
          {row.sub}
        </span>
      )}
    </button>
  );
}

/** A row that has not arrived. The bars are two widths that alternate, because
 *  seven identical ones read as a loading BAR rather than as rows. */
function Skeleton({ i }: { i: number }) {
  return (
    <div className={ROW} aria-hidden>
      <span className="h-4 w-4 shrink-0 animate-pulse rounded bg-[rgba(var(--ink-rgb),0.08)]" />
      <span
        className="h-[10px] shrink-0 animate-pulse rounded-full bg-[rgba(var(--ink-rgb),0.08)]"
        style={{ width: i % 2 === 0 ? 118 : 92 }}
      />
      <span
        className="h-[10px] animate-pulse rounded-full bg-[rgba(var(--ink-rgb),0.05)]"
        style={{ width: i % 2 === 0 ? 150 : 196 }}
      />
    </div>
  );
}
