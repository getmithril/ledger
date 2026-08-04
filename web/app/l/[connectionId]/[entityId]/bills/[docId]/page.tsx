"use client";

import { use } from "react";
import { TradeDocumentDetail } from "@/components/ledger/TradeDocumentDetail";
import { SECTION_ICONS } from "@/components/shell/sections";

export default function BillPage({ params }: { params: Promise<{ docId: string }> }) {
  const { docId } = use(params);
  return (
    <TradeDocumentDetail
      kind="bills"
      docId={docId}
      icon={SECTION_ICONS.bills}
      partyLabel="Vendor"
      backLabel="All bills"
    />
  );
}
