"use client";

// `window.confirm` and `window.prompt`, as this product's own dialog.
//
// The API is deliberately the shape the native ones have — ask a question, get
// an answer back — because that is what makes the replacement a one-line edit at
// every call site instead of a refactor nobody finishes:
//
//     if (!window.confirm("Delete it?")) return;          →
//     if (!(await confirm({ title: "Delete it?" }))) return;
//
// ONE DIALOG, MOUNTED ONCE, at the shell. A per-screen `useState` for "is the
// delete dialog open" is the version of this that ends with four slightly
// different confirmations and one screen that forgot to write the copy.
//
// THE PROMISE ALWAYS RESOLVES. A dialog that unmounts with somebody awaiting it
// — a navigation mid-question — would leave that `await` hanging forever, and
// the symptom is a button that never re-enables rather than an error anybody can
// see. So the pending resolver is settled on unmount too.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AlertTriangle } from "lucide-react";
import { Modal } from "./Modal";
import { Button, TextInput } from "./Page";

export type ConfirmOptions = {
  /** The question, in the header. Short — "Delete this file?" */
  title: string;
  /** What happens, in the body. The consequence, and the undo if there is one. */
  body?: ReactNode;
  /** The verb on the button. Never "OK": a button that says what it does is the
   *  difference between confirming and dismissing. */
  confirmLabel?: string;
  cancelLabel?: string;
  /** Destructive. Tints the button and puts a warning glyph in the header. */
  danger?: boolean;
};

export type PromptOptions = {
  title: string;
  body?: ReactNode;
  label?: string;
  placeholder?: string;
  initial?: string;
  confirmLabel?: string;
};

type Pending =
  | { kind: "confirm"; opts: ConfirmOptions; resolve: (ok: boolean) => void }
  | {
      kind: "prompt";
      opts: PromptOptions;
      resolve: (value: string | null) => void;
    };

const Ctx = createContext<{
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
  prompt: (opts: PromptOptions) => Promise<string | null>;
} | null>(null);

/** Ask a yes/no question. Resolves false for cancel, Escape, the backdrop and
 *  the close button — every way out that is not the affirmative one. */
export function useConfirm() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useConfirm must be used inside <ConfirmProvider>");
  return ctx.confirm;
}

/** Ask for one line of text. Resolves null when dismissed, and never resolves an
 *  empty string — "they pressed Create with an empty box" is a cancel. */
export function usePrompt() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("usePrompt must be used inside <ConfirmProvider>");
  return ctx.prompt;
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [text, setText] = useState("");

  // Held in a ref as well so the unmount cleanup can settle whatever is open
  // without re-running on every question.
  const open = useRef<Pending | null>(null);
  open.current = pending;
  useEffect(
    () => () => {
      const p = open.current;
      if (!p) return;
      if (p.kind === "confirm") p.resolve(false);
      else p.resolve(null);
    },
    [],
  );

  const confirm = useCallback(
    (opts: ConfirmOptions) =>
      new Promise<boolean>((resolve) =>
        setPending({ kind: "confirm", opts, resolve }),
      ),
    [],
  );

  const prompt = useCallback(
    (opts: PromptOptions) =>
      new Promise<string | null>((resolve) => {
        setText(opts.initial ?? "");
        setPending({ kind: "prompt", opts, resolve });
      }),
    [],
  );

  const settle = (value: boolean | string | null) => {
    const p = pending;
    setPending(null);
    if (!p) return;
    if (p.kind === "confirm") p.resolve(value === true);
    else
      p.resolve(
        typeof value === "string" && value.trim() ? value.trim() : null,
      );
  };

  return (
    <Ctx.Provider value={{ confirm, prompt }}>
      {children}
      {pending?.kind === "confirm" && (
        <Modal
          title={pending.opts.title}
          icon={
            pending.opts.danger ? (
              <AlertTriangle className="w-3.5 h-3.5 text-[var(--red)]" />
            ) : undefined
          }
          onClose={() => settle(false)}
          footer={
            <>
              <span className="flex-1" />
              <Button onClick={() => settle(false)}>
                {pending.opts.cancelLabel ?? "Cancel"}
              </Button>
              {/* Destructive actions are NOT the default-focused button, so
                  Enter on a dialog you did not read does nothing. */}
              <Button
                variant={pending.opts.danger ? "danger" : "primary"}
                onClick={() => settle(true)}
              >
                {pending.opts.confirmLabel ?? "Confirm"}
              </Button>
            </>
          }
        >
          {pending.opts.body && (
            <div className="text-[13px] leading-[1.55] text-[var(--ink-soft)]">
              {pending.opts.body}
            </div>
          )}
        </Modal>
      )}

      {pending?.kind === "prompt" && (
        <Modal
          title={pending.opts.title}
          onClose={() => settle(null)}
          footer={
            <>
              <span className="flex-1" />
              <Button onClick={() => settle(null)}>Cancel</Button>
              <Button
                variant="primary"
                disabled={!text.trim()}
                onClick={() => settle(text)}
              >
                {pending.opts.confirmLabel ?? "Create"}
              </Button>
            </>
          }
        >
          {pending.opts.body && (
            <div className="text-[13px] leading-[1.55] text-[var(--ink-soft)]">
              {pending.opts.body}
            </div>
          )}
          <label className="flex flex-col gap-1.5">
            {pending.opts.label && (
              <span className="eyebrow">{pending.opts.label}</span>
            )}
            <TextInput
              value={text}
              onChange={setText}
              placeholder={pending.opts.placeholder}
              onEnter={() => settle(text)}
              autoFocus
            />
          </label>
        </Modal>
      )}
    </Ctx.Provider>
  );
}
