"use client";

// The three states every screen in this app has, resolved once.
//
// Each page fetches one path and then has to answer the same three questions —
// is there nothing yet, did it fail, is there data — and the interesting part is
// that they are not exclusive. A refresh that fails over cached rows must show
// BOTH: the figures the reader was looking at, and a banner saying they may be
// behind. Written per page, that fourth case is the one everybody drops, and
// the symptom is a table that empties itself because one request timed out.
//
// So: the error renders above the content, never instead of it, whenever there
// is content to keep.
//
// AND A FIFTH CASE, which is why there is a boundary here. This app is a
// CONSUMER of a versioned HTTP API it does not deploy. A self-hoster upgrades
// Ledger on their own schedule, so this UI will meet responses older and newer
// than it expects, and a field that moved is a `TypeError` in the middle of a
// render — which React answers by unmounting the whole tree. A blank page with
// a stack trace is the worst possible way to say "your deployment is a version
// behind". The boundary turns it into a sentence, on a page that still has its
// sidebar.

import { Component, type ReactNode } from "react";
import type { LedgerResult } from "@/lib/ledger/client";
import { ApiError } from "./ApiError";

export function Loaded<T>({
  result,
  skeleton,
  children,
}: {
  result: LedgerResult<T>;
  /** What stands in while the FIRST response is in flight. Sized like the
   *  content it replaces, so the page does not jump when figures land. */
  skeleton: ReactNode;
  children: (data: T) => ReactNode;
}) {
  const { data, error, loading, reload } = result;

  if (data !== undefined) {
    return (
      <>
        {error && (
          <div className="mb-4">
            <ApiError error={error} onRetry={reload} stale />
          </div>
        )}
        {/* Keyed on the response, so a retry after a shape error actually
            re-attempts the render rather than staying latched on the failure. */}
        <RenderBoundary key={String(loading)} onRetry={reload}>
          {children(data)}
        </RenderBoundary>
      </>
    );
  }

  if (error) return <ApiError error={error} onRetry={reload} />;
  if (loading) return <>{skeleton}</>;

  // Neither loading, nor failed, nor holding data: the path was null, which is
  // how a page says "not yet" (an entity that hasn't resolved, a panel behind a
  // closed disclosure). Rendering the skeleton is right — something IS coming.
  return <>{skeleton}</>;
}

/**
 * Catches a render that threw on the shape of a response.
 *
 * A class, because that is still the only way to catch a render error in React.
 * It deliberately does NOT try to name the field — the message is whatever the
 * engine said, and the useful part is the sentence above it telling the reader
 * which of the two systems to look at.
 */
class RenderBoundary extends Component<
  { children: ReactNode; onRetry: () => void },
  { message: string | null }
> {
  state: { message: string | null } = { message: null };

  static getDerivedStateFromError(error: unknown) {
    return { message: error instanceof Error ? error.message : String(error) };
  }

  componentDidCatch(error: unknown) {
    // Still logged, because the message on screen is deliberately vague about
    // WHICH field and somebody debugging needs the stack.
    console.error("Ledger UI could not render this response:", error);
  }

  render() {
    if (this.state.message === null) return this.props.children;
    return (
      <div
        role="alert"
        className="surface px-4 py-3.5"
        style={{ borderColor: "color-mix(in oklab, var(--amber) 45%, var(--rule))" }}
      >
        <p className="m-0 text-[14px] font-medium">This screen couldn&rsquo;t read that response.</p>
        <p className="subtle m-0 mt-1">
          Usually this means the Ledger deployment is a different version from this app — a field
          it sends, or doesn&rsquo;t, has moved. The books are fine; this page is out of step.
        </p>
        <p className="mono m-0 mt-2 text-[10px]">{this.state.message}</p>
        <button
          type="button"
          onClick={() => {
            this.setState({ message: null });
            this.props.onRetry();
          }}
          className="btn-ghost inline-flex items-center h-8 px-3 mt-3 rounded-lg text-[13px] font-medium cursor-pointer"
        >
          Try again
        </button>
      </div>
    );
  }
}
