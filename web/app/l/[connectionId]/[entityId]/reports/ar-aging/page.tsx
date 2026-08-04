"use client";

import { AgingReport } from "@/components/ledger/AgingReport";
import { SECTION_ICONS } from "@/components/shell/sections";

export default function ArAgingPage() {
  return (
    <AgingReport
      kind="ar-aging"
      title="Receivables ageing"
      icon={SECTION_ICONS.arAging}
      partyHeading="Customer"
      emptyTitle="Nothing outstanding"
      emptyHint="Every invoice raised has been settled or credited."
    />
  );
}
