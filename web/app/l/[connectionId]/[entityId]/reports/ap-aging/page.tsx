"use client";

import { AgingReport } from "@/components/ledger/AgingReport";
import { SECTION_ICONS } from "@/components/shell/sections";

export default function ApAgingPage() {
  return (
    <AgingReport
      kind="ap-aging"
      title="Payables ageing"
      icon={SECTION_ICONS.apAging}
      partyHeading="Vendor"
      emptyTitle="Nothing owed"
      emptyHint="Every bill received has been paid or credited."
    />
  );
}
