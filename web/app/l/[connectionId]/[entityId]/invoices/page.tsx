"use client";

import { TradeDocuments } from "@/components/ledger/TradeDocuments";
import { SECTION_ICONS } from "@/components/shell/sections";

export default function InvoicesPage() {
  return (
    <TradeDocuments
      kind="invoices"
      title="Invoices"
      icon={SECTION_ICONS.invoices}
      partyHeading="Customer"
      emptyHint="Invoices raised against customers appear here — created through the API, by an agent, or imported."
    />
  );
}
