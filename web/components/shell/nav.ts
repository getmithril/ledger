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
// Sessions are NOT in here, and that is the point of the list. A "Sessions" tab
// would lead to a page-shaped copy of the list that is already on screen — the
// sidebar carries every session under its own heading — which is a destination
// that exists to hold a button.
//
// There IS a screen for starting one (`sessions/new`, reached by the "New" row
// above this list), and it is not in here either, for the same reason Search
// isn't: it is an act, and the two rows above the nav are the two acts the
// whole app is driven by.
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
  // What the reader says to the people who own the engagement — the other
  // conversation, the one with a record of its own worth a page.
  { to: "/messages", label: "Messages", icon: SECTION_ICONS.messages },
  { to: "/invoices", label: "Invoices", icon: SECTION_ICONS.invoices },
  { to: "/bills", label: "Bills", icon: SECTION_ICONS.bills },
  { to: "/payments", label: "Payments", icon: SECTION_ICONS.payments },
  { to: "/expenses", label: "Expenses", icon: SECTION_ICONS.expenses },
  // payroll module. Between what the company spent and the journal, because
  // that is the order the month runs in: a payroll run is the largest thing
  // most companies pay out, and the entry it posts is the one the bank line
  // downstream gets matched against.
  { to: "/payroll", label: "Payroll", icon: SECTION_ICONS.payroll },
  { to: "/journal", label: "Journal", icon: SECTION_ICONS.journal },
  { to: "/banking", label: "Banking", icon: SECTION_ICONS.banking },
  {
    label: "Reports",
    icon: SECTION_ICONS.reports,
    children: [
      { to: "/reports/income-statement", label: "Income statement", icon: SECTION_ICONS.incomeStatement },
      // Directly under the income statement, because it IS the income
      // statement — the same period, the same figures, split into a column per
      // cost centre. Anywhere else in this list it reads as a different report.
      { to: "/reports/dimension-pnl", label: "P&L by dimension", icon: SECTION_ICONS.dimensionPnl },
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
      // "Cost centres & projects" rather than "Dimensions", for the same reason
      // the row above it says "Customers & vendors" rather than "Parties": the
      // API's word is the general one, and the reader's word is the two things
      // they actually keep in there. Somebody looking for cost centres in the
      // palette types "cost", not "dimension".
      { to: "/dimensions", label: "Cost centres & projects", icon: SECTION_ICONS.dimensions },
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
