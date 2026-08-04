"use client";

import { use, type ReactNode } from "react";
import { LedgerProvider } from "@/lib/ledger/client";
import { AppShell } from "@/components/shell/AppShell";
import type { Id } from "@/convex/_generated/dataModel";

/**
 * Everything under one entity.
 *
 * The two ids come from the ADDRESS and are handed to the provider, which is
 * the whole of "which books am I in". Holding that in a store instead would
 * mean two tabs on two companies fight over one value — a bookkeeper working a
 * client in each window is the normal case, not the exotic one — and it would
 * make every link in the app unshareable.
 *
 * The layout does NOT verify that this person may open this entity. It cannot
 * usefully: the only authority on that is `convex/ledger.ts`, which refuses the
 * request itself, so a check here would be a second opinion that can only be
 * wrong. What the reader sees instead is the page's own error, carrying
 * Ledger's message.
 */
export default function EntityLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ connectionId: string; entityId: string }>;
}) {
  const { connectionId, entityId } = use(params);
  return (
    <LedgerProvider connectionId={connectionId as Id<"connections">} entityId={entityId}>
      <AppShell>{children}</AppShell>
    </LedgerProvider>
  );
}
