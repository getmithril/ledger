"use client";

import { use } from "react";
import { TradeDocumentDetail } from "@/components/ledger/TradeDocumentDetail";
import { SECTION_ICONS } from "@/components/shell/sections";

export default function InvoicePage({ params }: { params: Promise<{ docId: string }> }) {
  const { docId } = use(params);
  return (
    <TradeDocumentDetail
      kind="invoices"
      docId={docId}
      icon={SECTION_ICONS.invoices}
      partyLabel="Customer"
      backLabel="All invoices"
    />
  );
}
