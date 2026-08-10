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
  ChatsCircle,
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
  Sparkle,
  TreeStructure,
  Users,
  type Icon as PhosphorIcon,
} from "@phosphor-icons/react";

export type Section =
  | "overview"
  | "sessions"
  | "messages"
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
  // A spark rather than a robot. What the row leads to is work being done on
  // these books, and the reader cares which books moved — not what kind of
  // thing moved them.
  sessions: Sparkle,
  // The only section that is a conversation rather than a record — two
  // overlapping bubbles, because a thread has two sides and the mark should
  // say so before the label does.
  messages: ChatsCircle,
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
