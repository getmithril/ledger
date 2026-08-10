// Every screen in these books, in one list.
//
// It lived inside `AppShell` until a second thing needed it. The command palette
// searches the same destinations the sidebar shows, and it has to: a palette
// that knows about a page the nav has dropped, or misses one it has gained, is a
// palette that is wrong twice a year and never at a moment anybody would notice.

import { SECTION_ICONS, type PhosphorIcon } from "./sections";

export type NavItem = { to: string; label: string; icon: PhosphorIcon };
// One level of nesting, and no more: a row either goes somewhere or opens to
// rows that do. A group that could hold another group is a file tree, and a nav
// you have to navigate is not a nav.
export type NavRow = NavItem | { label: string; icon: PhosphorIcon; children: NavItem[] };

export const isGroup = (row: NavRow): row is Extract<NavRow, { children: NavItem[] }> =>
  "children" in row;

// The nav answers ONE question — "what is in these books" — and the ordering is
// the order a bookkeeper's day runs in, not the order the API documents.
//
// Messages sits second, directly under Overview and above everything that is a
// record, because it is the only row that is addressed TO the reader: the
// overview says where the books stand, and the row under it is the conversation
// about why. Everything below is the books themselves.
//
// The flat rows are the DAILY surface: what you owe, what you're owed, what
// moved, and the bank feed that has to be cleared. The two folded groups are
// what you produce (reports) and what you maintain (records) — you open a chart
// of accounts when something is wrong with it, and a page you reach twice a
// month should not cost the same as one you reach twice an hour.
//
// Reports is a group rather than one page with tabs because each of the seven
// is a document somebody links to, prints, or leaves open beside their work.
export const NAV: NavRow[] = [
  { to: "", label: "Overview", icon: SECTION_ICONS.overview },
  // Both conversations, and in this order: Sessions is what the reader says to
  // the agent that keeps these books, Messages is what they say to the people
  // who own the engagement. Neither row starts anything — the box that does is
  // docked under the page, on every screen — so this one goes to the record of
  // what has been asked.
  { to: "/sessions", label: "Sessions", icon: SECTION_ICONS.sessions },
  { to: "/messages", label: "Messages", icon: SECTION_ICONS.messages },
  { to: "/invoices", label: "Invoices", icon: SECTION_ICONS.invoices },
  { to: "/bills", label: "Bills", icon: SECTION_ICONS.bills },
  { to: "/payments", label: "Payments", icon: SECTION_ICONS.payments },
  { to: "/expenses", label: "Expenses", icon: SECTION_ICONS.expenses },
  { to: "/journal", label: "Journal", icon: SECTION_ICONS.journal },
  { to: "/banking", label: "Banking", icon: SECTION_ICONS.banking },
  {
    label: "Reports",
    icon: SECTION_ICONS.reports,
    children: [
      { to: "/reports/income-statement", label: "Income statement", icon: SECTION_ICONS.incomeStatement },
      { to: "/reports/balance-sheet", label: "Balance sheet", icon: SECTION_ICONS.balanceSheet },
      { to: "/reports/cash-flow", label: "Cash flow", icon: SECTION_ICONS.cashFlow },
      { to: "/reports/trial-balance", label: "Trial balance", icon: SECTION_ICONS.trialBalance },
      { to: "/reports/general-ledger", label: "General ledger", icon: SECTION_ICONS.generalLedger },
      { to: "/reports/ar-aging", label: "Receivables ageing", icon: SECTION_ICONS.arAging },
      { to: "/reports/ap-aging", label: "Payables ageing", icon: SECTION_ICONS.apAging },
    ],
  },
  {
    label: "Records",
    icon: SECTION_ICONS.records,
    children: [
      { to: "/accounts", label: "Chart of accounts", icon: SECTION_ICONS.accounts },
      { to: "/parties", label: "Customers & vendors", icon: SECTION_ICONS.parties },
      { to: "/tax-codes", label: "Tax codes", icon: SECTION_ICONS.taxCodes },
      { to: "/documents", label: "Documents", icon: SECTION_ICONS.documents },
      { to: "/audit-log", label: "Audit log", icon: SECTION_ICONS.auditLog },
    ],
  },
];

/** Somewhere the palette can send you. */
export type Destination = NavItem & { group?: string };

/**
 * The nav flattened to its leaves.
 *
 * The GROUP comes along as a field rather than being folded into the label,
 * because "Balance sheet" is what somebody types and "Reports" is what tells
 * them which of the seven they are about to open. Searching one and reading the
 * other is only possible if they stay separate.
 */
export const DESTINATIONS: Destination[] = NAV.flatMap((row) =>
  isGroup(row) ? row.children.map((child) => ({ ...child, group: row.label })) : [row],
);
