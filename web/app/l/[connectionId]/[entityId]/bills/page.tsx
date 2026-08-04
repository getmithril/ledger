"use client";

import { TradeDocuments } from "@/components/ledger/TradeDocuments";
import { SECTION_ICONS } from "@/components/shell/sections";

export default function BillsPage() {
  return (
    <TradeDocuments
      kind="bills"
      title="Bills"
      icon={SECTION_ICONS.bills}
      partyHeading="Vendor"
      emptyHint="Bills received from vendors appear here — created through the API, by an agent, or imported."
    />
  );
}
