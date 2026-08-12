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
  Columns,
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
  Tag,
  TreeStructure,
  Users,
  UsersThree, // payroll module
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
  | "payroll" // payroll module
  | "banking"
  | "reports"
  | "trialBalance"
  | "incomeStatement"
  | "balanceSheet"
  | "cashFlow"
  | "generalLedger"
  | "dimensionPnl"
  | "arAging"
  | "apAging"
  | "records"
  | "accounts"
  | "parties"
  | "taxCodes"
  | "dimensions"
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
  // payroll module. Three figures rather than the two of "Customers & vendors":
  // the row is about the people INSIDE the company, and the marks have to say
  // which side of the business you are looking at before the labels do.
  payroll: UsersThree,
  banking: Bank,

  reports: ChartLineUp,
  trialBalance: Scales,
  incomeStatement: ChartLineUp,
  balanceSheet: Scales,
  cashFlow: ArrowsDownUp,
  generalLedger: ListChecks,
  // Columns, because that is literally what the report is: one column per cost
  // centre, and one more for what nobody tagged.
  dimensionPnl: Columns,
  // Both ageings wear the clock, because what they are ABOUT is time — how
  // long a balance has been sitting — and the direction is said by the label.
  arAging: ClockCounterClockwise,
  apAging: ClockCounterClockwise,

  records: Archive,
  accounts: TreeStructure,
  parties: Users,
  taxCodes: Percent,
  // A tag, because that is what a dimension is on a line — a label put on a
  // posting so a report can gather it up later.
  dimensions: Tag,
  documents: Archive,
  auditLog: ClockCounterClockwise,
};

export type { PhosphorIcon };
