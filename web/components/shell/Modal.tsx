"use client";

// THE dialog. Every modal in the product is this shell.
//
// It exists because the alternative kept happening: a screen needs to ask one
// question, `window.confirm` is one line, and the answer is a grey OS box that
// says "app.localhost:3000 says" above your copy. That box is not styleable, not
// themeable, blocks the main thread, cannot hold a second line of formatting,
// and announces the hostname of your product to somebody deciding whether to
// delete their work. It is also the only piece of chrome in the app that a
// designer never sees, because it never appears in the code as anything that
// looks like UI.
//
// So there is one shell here, and `useConfirm` / `usePrompt` below turn it into
// the two questions a native dialog was being used for. A screen with a real
// form (folder permissions) uses `Modal` directly.
//
// NOT `components/ui/dialog.tsx` — that is unused shadcn scaffolding over Radix,
// and this app's own surfaces are the hand-rolled ones (`.surface`, `--rule`,
// `icon-btn`). One shell over the product's own primitives is fewer moving parts
// than a portal library configured to look like them.
//
// Escape closes, the backdrop closes, and the panel does not: the three
// behaviours everybody expects and nobody thanks you for. Focus moves into the
// panel on open and RETURNS to whatever opened it on close, which is the part a
// hand-rolled overlay usually forgets — without it, dismissing a dialog drops
// keyboard focus onto `<body>` and the next Tab starts from the top of the page.

import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

export function Modal({
  title,
  icon,
  onClose,
  children,
  footer,
  /** The panel's max width. A question is narrow; a form with a list in it is
   *  not. Numbers rather than a size vocabulary — there are two of them. */
  width = 420,
  labelledBy,
}: {
  title: string;
  icon?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  labelledBy?: string;
}) {
  const panel = useRef<HTMLDivElement>(null);

  // RUNS ONCE, and `onClose` is read through a ref rather than being a
  // dependency. As a dependency it re-ran on every render — every keystroke in a
  // dialog with a text box — and the cleanup half of it moved focus, so typing
  // one character kicked focus back out of the input. A mount/unmount effect is
  // also the only honest shape for "remember what was focused before this
  // opened".
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    // Only if nothing inside has claimed it: a field with `autoFocus` is
    // focused during the same commit, and stealing it back would put the caret
    // nowhere. Otherwise the panel itself takes focus rather than the first
    // control, because that first control is the close button — which would
    // quietly make Escape and Enter do the same thing.
    if (!panel.current?.contains(document.activeElement)) {
      panel.current?.focus({ preventScroll: true });
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      // Back where it came from: without this, dismissing drops focus on
      // `<body>` and the next Tab starts from the top of the page.
      opener?.focus?.({ preventScroll: true });
    };
  }, []);

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center p-4 bg-[rgba(0,0,0,0.4)] animate-fade-in"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-label={labelledBy ? undefined : title}
        style={{ maxWidth: width }}
        className="surface w-full max-h-full flex flex-col overflow-hidden outline-none"
      >
        <header className="flex items-center gap-2 h-12 px-4 border-b border-[var(--rule)] shrink-0">
          {icon}
          <h2 className="m-0 text-[14px] font-medium truncate">{title}</h2>
          <span className="flex-1" />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="icon-btn w-7 h-7 shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col gap-4">
          {children}
        </div>

        {footer && (
          <footer className="flex items-center gap-2 h-12 px-4 border-t border-[var(--rule)] shrink-0">
            {footer}
          </footer>
        )}
      </div>
    </div>
  );
}
