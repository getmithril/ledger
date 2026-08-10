"use client";

import { createContext, useContext, useRef, type ReactNode, type RefObject } from "react";
import type { PhosphorIcon } from "./sections";

/**
 * The element that scrolls, for the one screen that has to drive it.
 *
 * Almost nothing should: a page that moves the scroll position under a reader
 * is a page that takes the one control they were using. The session
 * conversation is the exception every chat makes — a question you just asked
 * goes to the top so the answer has the screen to be written into — and it can
 * only do that if it can reach the box that scrolls, which is here and not in
 * the page's own tree.
 *
 * Null outside a `Page`, so a caller that ends up somewhere else does nothing
 * rather than reaching for `document`.
 */
const ScrollBox = createContext<RefObject<HTMLDivElement | null> | null>(null);

export function usePageScroll() {
  return useContext(ScrollBox);
}

// The frame every screen renders in. One place, so page titles, gutters and the
// scroll container can't drift between sections — the thing that makes an app
// of twenty screens feel like one product rather than twenty.
export function Page({
  title,
  description,
  /** The section's mark, from `sections.ts` — the SAME glyph as the sidebar row
   *  that got you here, which is what makes the heading read as an arrival
   *  rather than as a second, unrelated label. */
  icon: Icon,
  iconColor,
  actions,
  /** Reading width. The default column suits prose and forms; `full` is for a
   *  screen that IS a table — a general ledger, a trial balance — where the
   *  column leaves twelve columns of figures cramped between two empty
   *  gutters. `wide` is for the screens that hold TWO columns of their own: a
   *  document beside the file it came from, where the reading measure has to be
   *  paid for twice. */
  width = "column",
  children,
}: {
  title: string;
  description?: ReactNode;
  icon?: PhosphorIcon;
  iconColor?: string;
  actions?: ReactNode;
  width?: "column" | "wide" | "full";
  children: ReactNode;
}) {
  const measure =
    width === "full" ? "max-w-none" : width === "wide" ? "max-w-[1400px]" : "max-w-[1040px]";
  const box = useRef<HTMLDivElement>(null);
  return (
    <ScrollBox.Provider value={box}>
      <div ref={box} className="flex-1 min-h-0 overflow-y-auto">
        <div className={`mx-auto w-full px-8 py-7 ${measure}`}>
          <div className="flex items-start gap-3 mb-7">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                {Icon && (
                  <Icon
                    weight="duotone"
                    // Sized off the heading's cap rather than its box, so the mark
                    // sits ON the baseline row instead of towering over the word.
                    className="w-[21px] h-[21px] shrink-0"
                    style={{ color: iconColor ?? "var(--steel)" }}
                    aria-hidden
                  />
                )}
                <h1 className="text-[22px] font-semibold tracking-[-0.02em] m-0 truncate">{title}</h1>
              </div>
              {description && <p className="subtle mt-1 mb-0">{description}</p>}
            </div>
            {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
          </div>
          {children}
        </div>
      </div>
    </ScrollBox.Provider>
  );
}

export function Empty({
  title,
  hint,
  action,
}: {
  title: string;
  hint: string;
  action?: ReactNode;
}) {
  return (
    <div className="surface flex flex-col items-center text-center gap-2 px-6 py-14">
      <p className="text-[15px] font-medium m-0">{title}</p>
      <p className="subtle m-0 max-w-[440px]">{hint}</p>
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function Button({
  children,
  onClick,
  variant = "ghost",
  disabled,
  type = "button",
  /** The accessible name, for a button whose content is only an icon. A prop
   *  and not a bare `aria-label` on the call site: TypeScript exempts
   *  hyphenated JSX attributes from prop checking, so an `aria-label` written
   *  there type-checks, is never forwarded, and leaves the button unnamed with
   *  nothing on screen to say so. It doubles as the tooltip. */
  label,
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: "primary" | "ghost" | "danger";
  disabled?: boolean;
  type?: "button" | "submit";
  label?: string;
}) {
  const base =
    "inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-[13px] font-medium border-none cursor-pointer transition-all disabled:opacity-50 disabled:cursor-default";
  const cls =
    variant === "primary"
      ? `${base} btn-primary`
      : variant === "danger"
        ? `${base} bg-transparent text-[var(--red)] hover:bg-[color-mix(in_oklab,var(--red)_10%,transparent)]`
        : `${base} btn-ghost`;
  return (
    <button
      type={type}
      className={cls}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
    >
      {children}
    </button>
  );
}

export function Field({
  label,
  hint,
  group,
  children,
}: {
  label: string;
  hint?: ReactNode;
  /** Set when the field holds SEVERAL controls (a radio table, a checkbox
   *  list). A `<label>` forwards any click that didn't land on a control to its
   *  first labelable descendant — inside a radio group that silently selects
   *  the wrong row — so a group gets a labelled div instead. */
  group?: boolean;
  children: ReactNode;
}) {
  const inner = (
    <>
      <span className="eyebrow">{label}</span>
      {hint && <span className="block subtle text-xs mt-0.5 mb-1.5">{hint}</span>}
      <div className={hint ? "" : "mt-1.5"}>{children}</div>
    </>
  );
  return group ? (
    <div className="block" role="group" aria-label={label}>
      {inner}
    </div>
  ) : (
    <label className="block">{inner}</label>
  );
}

export function TextInput({
  value,
  onChange,
  placeholder,
  maxLength,
  /** `password` for a value that should not be readable over a shoulder — a
   *  Ledger API key pasted into the connect screen. It also stops the browser
   *  offering to autofill it into the next text field it sees. */
  type = "text",
  /** Enter submits. For a one-field row whose button is right there — typing a
   *  name and pressing return is what everybody does, and a form that ignores
   *  it reads as broken rather than as strict. */
  onEnter,
  autoFocus,
  name,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  maxLength?: number;
  type?: "text" | "password" | "email" | "url";
  onEnter?: () => void;
  autoFocus?: boolean;
  name?: string;
}) {
  return (
    <div className="field">
      <input
        autoFocus={autoFocus}
        name={name}
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={
          onEnter &&
          ((e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            onEnter();
          })
        }
        placeholder={placeholder}
        maxLength={maxLength}
      />
    </div>
  );
}

/**
 * A figure with its label — the tiles across the top of an overview.
 *
 * The number is the point, so it is set at display size in tabular figures and
 * the label is a micro-caption above it. `tone` tints only where a figure
 * carries a judgement (money owed to you that is late); a plain balance stays
 * ink, because colouring every number is how none of them mean anything.
 */
export function Stat({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub?: ReactNode;
  tone?: "default" | "positive" | "negative" | "warn";
}) {
  const color =
    tone === "positive"
      ? "var(--cyan-text)"
      : tone === "negative"
        ? "var(--red)"
        : tone === "warn"
          ? "var(--amber)"
          : "var(--ink)";
  return (
    <div className="surface px-4 py-3.5">
      <span className="eyebrow">{label}</span>
      <p
        className="tnum m-0 mt-1.5 text-[21px] font-semibold tracking-[-0.02em] leading-none"
        style={{ color }}
      >
        {value}
      </p>
      {sub && <p className="subtle m-0 mt-1.5 text-[12px]">{sub}</p>}
    </div>
  );
}

/** A quiet pill. `.chip` and its four variants live in globals.css; this is the
 *  component so a page never hand-writes the class pair. */
export function Chip({
  children,
  tone = "default",
}: {
  children: ReactNode;
  tone?: "default" | "accent" | "success" | "warn" | "danger";
}) {
  return <span className={`chip${tone === "default" ? "" : ` chip--${tone}`}`}>{children}</span>;
}
