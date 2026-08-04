// The glyph for each section, in ONE place.
//
// The sidebar row and the page heading are the same idea seen twice — you click
// a tab and the screen you land on should say, in the same word and the same
// mark, that you arrived. Two copies of the map is how they drift, so both
// `AppShell`'s nav and every `Page`'s heading read this.

import {
  Archive,
  ArrowsDownUp,
  Bank,
  ChartLineUp,
  ClockCounterClockwise,
  CreditCard,
  Files,
  Gauge,
  HandCoins,
  ListChecks,
  Notebook,
  Percent,
  Receipt,
  Scales,
  TreeStructure,
  Users,
  type Icon as PhosphorIcon,
} from "@phosphor-icons/react";

export type Section =
  | "overview"
  | "invoices"
  | "bills"
  | "payments"
  | "expenses"
  | "journal"
  | "banking"
  | "reports"
  | "trialBalance"
  | "incomeStatement"
  | "balanceSheet"
  | "cashFlow"
  | "generalLedger"
  | "arAging"
  | "apAging"
  | "records"
  | "accounts"
  | "parties"
  | "taxCodes"
  | "documents"
  | "auditLog";

export const SECTION_ICONS: Record<Section, PhosphorIcon> = {
  overview: Gauge,
  invoices: Receipt,
  bills: Files,
  payments: HandCoins,
  expenses: CreditCard,
  journal: Notebook,
  banking: Bank,

  reports: ChartLineUp,
  trialBalance: Scales,
  incomeStatement: ChartLineUp,
  balanceSheet: Scales,
  cashFlow: ArrowsDownUp,
  generalLedger: ListChecks,
  // Both ageings wear the clock, because what they are ABOUT is time — how
  // long a balance has been sitting — and the direction is said by the label.
  arAging: ClockCounterClockwise,
  apAging: ClockCounterClockwise,

  records: Archive,
  accounts: TreeStructure,
  parties: Users,
  taxCodes: Percent,
  documents: Archive,
  auditLog: ClockCounterClockwise,
};

export type { PhosphorIcon };
