"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useAuthActions } from "@convex-dev/auth/react";
import {
  ArrowLeftRight,
  Check,
  ChevronRight,
  ChevronsUpDown,
  ChevronUp,
  LogOut,
  PanelLeft,
  Plus,
  Settings,
  Users,
} from "lucide-react";
import { Gear } from "@phosphor-icons/react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";

import { EntityAvatar } from "@/components/LedgerMark";
import {
  useConnection,
  useConnections,
  useEntities,
  useEntityId,
  useLedger,
} from "@/lib/ledger/client";
import { CHOOSE, CONNECT, api as apiPath, href } from "@/lib/ledger/paths";
import { SOLO } from "@/lib/ledger/mode";
import type { Overview } from "@/lib/ledger/types";
import { NavTransitionProvider, PageTransition, useNav } from "./PageTransition";
import { ConfirmProvider } from "./Confirm";
import { SECTION_ICONS, type PhosphorIcon } from "./sections";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

type NavItem = { to: string; label: string; icon: PhosphorIcon };
// One level of nesting, and no more: a row either goes somewhere or opens to
// rows that do. A group that could hold another group is a file tree, and a nav
// you have to navigate is not a nav.
type NavRow = NavItem | { label: string; icon: PhosphorIcon; children: NavItem[] };

const isGroup = (row: NavRow): row is Extract<NavRow, { children: NavItem[] }> => "children" in row;

// The nav answers ONE question — "what is in these books" — and the ordering is
// the order a bookkeeper's day runs in, not the order the API documents.
//
// The six flat rows are the DAILY surface: what you owe, what you're owed, what
// moved, and the bank feed that has to be cleared. The two folded groups are
// what you produce (reports) and what you maintain (records) — you open a chart
// of accounts when something is wrong with it, and a page you reach twice a
// month should not cost the same as one you reach twice an hour.
//
// Reports is a group rather than one page with tabs because each of the seven
// is a document somebody links to, prints, or leaves open beside their work.
const NAV: NavRow[] = [
  { to: "", label: "Overview", icon: SECTION_ICONS.overview },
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

// A nav row is active on its own page AND on anything nested under it, so an
// invoice's detail page keeps "Invoices" lit. The "/" boundary check rather
// than a bare `startsWith` is what stops `/reports` also lighting for
// `/reports-archive`. The Overview row is the entity root and must match
// exactly, or it would be active on every page in the app.
function isActive(pathname: string, base: string, to: string): boolean {
  const target = `${base}${to}`;
  if (to === "") return pathname === base || pathname === `${base}/`;
  return pathname === target || pathname.startsWith(`${target}/`);
}

/**
 * A folded group.
 *
 * It opens itself when you are on one of its pages and STAYS open once you have
 * opened it — a group that snapped shut on every navigation would make the
 * pages under it unreachable in one click each. Collapsed to the icon rail
 * there is nowhere to put children, so the row expands the sidebar first and
 * opens on the way.
 *
 * Height animates through `grid-template-rows: 0fr → 1fr`, which needs no
 * measuring and so survives a child list that changes length.
 */
function NavGroup({
  row,
  base,
  pathname,
}: {
  row: Extract<NavRow, { children: NavItem[] }>;
  base: string;
  pathname: string;
}) {
  const { state, setOpen } = useSidebar();
  const holdsActive = row.children.some((c) => isActive(pathname, base, c.to));
  const [open, setOpenGroup] = useState(holdsActive);
  // How many times it has opened, and nothing else. It keys the children, so
  // each opening REMOUNTS them and `.list-row-enter` plays again — a CSS
  // animation only runs on mount, and rows that stayed mounted behind a
  // zero-height box would fade in exactly once, the first time.
  const [opens, setOpens] = useState(0);
  const show = (v: boolean) => {
    setOpenGroup(v);
    if (v) setOpens((n) => n + 1);
  };
  // Landing on a child from anywhere else — a link in a page, a reload — opens
  // the group, so "where am I" is answered without a click.
  useEffect(() => {
    if (holdsActive) setOpenGroup(true);
  }, [holdsActive]);

  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        // Closed, the row still says one of its pages is where you are; open,
        // the lit child says it and a lit parent would be saying it twice.
        isActive={holdsActive && !open}
        tooltip={row.label}
        aria-expanded={open}
        onClick={() => {
          if (state === "collapsed") {
            setOpen(true);
            show(true);
            return;
          }
          show(!open);
        }}
      >
        <row.icon weight={holdsActive ? "fill" : "duotone"} />
        <span className="min-w-0 flex-1 truncate">{row.label}</span>
        <ChevronRight
          className={`w-3.5 h-3.5 shrink-0 text-[var(--steel)] transition-transform duration-200 ease-out group-data-[collapsible=icon]:hidden ${
            open ? "rotate-90" : ""
          }`}
        />
      </SidebarMenuButton>
      <div
        className="grid transition-[grid-template-rows] duration-200 ease-out"
        style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
      >
        <div className="overflow-hidden">
          {/* Keyed on the opening, not on `open`: closing must NOT remount, or
              the rows would vanish and the box would collapse over nothing. */}
          <SidebarMenuSub className="mt-0.5" key={opens}>
            {row.children.map((child, i) => {
              const active = isActive(pathname, base, child.to);
              return (
                // The same stagger a table's rows arrive on (`.list-row-enter`,
                // globals.css) — one system, so a list settling in the sidebar
                // reads like a list settling anywhere.
                //
                // On the ITEM, not the button: the animation fills `both`, and
                // on the button its `to { transform: none }` would sit on top
                // of the sub-button's own `-translate-x-px` for good.
                <SidebarMenuSubItem
                  key={child.to}
                  className="list-row-enter"
                  style={{ ["--row-i" as string]: i }}
                >
                  <SidebarMenuSubButton
                    isActive={active}
                    // Hidden rows stay out of the tab order while the group is
                    // shut — the box is zero-height, but its contents are not.
                    tabIndex={open ? undefined : -1}
                    aria-hidden={!open}
                    render={<Link href={`${base}${child.to}`} />}
                  >
                    <child.icon weight={active ? "fill" : "duotone"} />
                    <span className="min-w-0 flex-1 truncate">{child.label}</span>
                  </SidebarMenuSubButton>
                </SidebarMenuSubItem>
              );
            })}
          </SidebarMenuSub>
        </div>
      </div>
    </SidebarMenuItem>
  );
}

/**
 * How many bank lines are still unclassified.
 *
 * The only count in the nav, and it is the right one to have: clearing the bank
 * feed is the work that gates every report being true, and it is the one number
 * that means "there is something to do" rather than "there is something here".
 * Renders nothing at zero — a badge sitting permanently at 0 is how a badge
 * stops meaning anything.
 *
 * It rides on the overview rather than a call of its own, because that response
 * already carries it and the Overview page is fetching it anyway — so this is
 * free from the cache on every page after the first.
 */
function UnclearedBankLines({ entityId }: { entityId: string }) {
  const { data } = useLedger<Overview>(apiPath(entityId, "/overview"));
  const n = data?.books_health?.unmatched_bank_transactions ?? 0;
  if (!n) return null;
  return <SidebarMenuBadge className="text-[var(--amber)]">{n}</SidebarMenuBadge>;
}

// The collapse control. Expanded it sits at the right end of the header row;
// collapsed it slides to the middle of the rail and stays invisible until the
// sidebar is hovered — the entity mark fades out underneath it, so the 8×8 slot
// never holds two glyphs at once.
function SidebarToggle({ className }: { className?: string }) {
  const { toggleSidebar } = useSidebar();
  return (
    <button
      type="button"
      onClick={toggleSidebar}
      aria-label="Toggle sidebar"
      className={`inline-flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-md text-[var(--steel)] transition-[opacity,background,color] duration-200 ease-out hover:bg-[rgba(var(--ink-rgb),0.06)] hover:text-[var(--ink)] ${className ?? ""}`}
    >
      <PanelLeft className="w-[18px] h-[18px]" strokeWidth={1.75} />
    </button>
  );
}

// The trigger's box, shared with the placeholder below so the two occupy exactly
// the same rectangle — a skeleton of a different size is a second jump.
const SWITCHER_BOX =
  "flex-1 min-w-0 flex items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 py-1.5 text-left group-data-[collapsible=icon]:!p-0 group-data-[collapsible=icon]:!h-8 group-data-[collapsible=icon]:!w-8 group-data-[collapsible=icon]:justify-center group-data-[state=collapsed]:group-hover:opacity-0";

/**
 * WHICH BOOKS AM I IN.
 *
 * The most important control in the product, and the reason it is the first
 * thing in the sidebar rather than a setting: everything below it — every
 * figure on every page — is about one company, and a person doing three
 * companies' books needs that stated permanently, not discoverable.
 *
 * It switches ENTITY at the top and CONNECTION in a submenu underneath, in that
 * order, because switching company happens many times a day and switching
 * ledger deployment happens twice a year.
 */
function EntitySwitcher() {
  const connection = useConnection();
  const connections = useConnections();
  const entityId = useEntityId();
  const { entities } = useEntities();
  const { leaveTo } = useNav();

  // NOT `?? []`. "We haven't asked yet" and "there are none" are different, and
  // collapsing them makes the fallback name the truth for a round trip — so
  // every reload would write a placeholder into the corner and then replace it.
  // A name we don't know yet is a skeleton.
  if (!connection || entities === undefined) {
    return (
      <div className={SWITCHER_BOX} aria-hidden>
        <span className="w-[26px] h-[26px] shrink-0 rounded-[7px] bg-[rgba(var(--ink-rgb),0.08)] animate-pulse" />
        {/* Sized to the type it replaces, not to the name — which we do not
            know. 14px semibold sits on a 20px line, so the bar is the height of
            the glyphs rather than of the line box. */}
        <span className="flex-1 min-w-0 h-[10px] max-w-[110px] rounded-full bg-[rgba(var(--ink-rgb),0.08)] animate-pulse group-data-[collapsible=icon]:hidden" />
      </div>
    );
  }

  const current = entities.find((e) => e.id === entityId);
  const name = current?.name ?? "Pick a company";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={`${SWITCHER_BOX} transition-[background-color,opacity] duration-200 hover:bg-[var(--paper-deep)]`}
        >
          <EntityAvatar name={name} id={current?.id ?? "none"} size={26} />
          <span className="flex-1 min-w-0 group-data-[collapsible=icon]:hidden">
            <span className="block text-[14px] font-semibold tracking-[-0.01em] truncate leading-tight">
              {name}
            </span>
            {/* The organization, small, under the company. Two labels because
                the question "which books" has two halves once somebody keeps
                more than one connection — and finding out you filed against the
                staging deployment afterwards is not recoverable. In SOLO there
                is exactly one ledger and the second line would be a constant. */}
            {!SOLO && (
              <span className="block text-[11px] text-[var(--steel)] truncate leading-tight">
                {connection.name}
              </span>
            )}
          </span>
          <ChevronUp className="w-3.5 h-3.5 shrink-0 text-[var(--steel)] group-data-[collapsible=icon]:hidden" />
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="start" className="min-w-[280px]">
        {!SOLO && <DropdownMenuLabel className="truncate">{connection.name}</DropdownMenuLabel>}
        {entities.map((entity) => (
          <DropdownMenuItem
            key={entity.id}
            onSelect={() => leaveTo(href({ connectionId: connection._id, entityId: entity.id }))}
          >
            <EntityAvatar name={entity.name} id={entity.id} size={20} />
            <span className="flex-1 min-w-0">
              <span className="block text-[13px] truncate">{entity.name}</span>
              <span className="block text-[11px] text-[var(--steel)] truncate">
                {entity.jurisdiction} · {entity.functional_currency}
              </span>
            </span>
            {entity.id === entityId && <Check className="w-3.5 h-3.5 text-[var(--cyan)] shrink-0" />}
          </DropdownMenuItem>
        ))}

        <DropdownMenuSeparator />
        {/* There is nobody to share with when there are no accounts. */}
        {!SOLO && connection.role === "admin" && (
          <DropdownMenuItem
            onSelect={() =>
              leaveTo(href({ connectionId: connection._id, entityId: entityId ?? "" }, "/settings/members"))
            }
          >
            <Users className="w-4 h-4" />
            People with access
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          onSelect={() =>
            leaveTo(href({ connectionId: connection._id, entityId: entityId ?? "" }, "/settings"))
          }
        >
          <Settings className="w-4 h-4" />
          Ledger settings
        </DropdownMenuItem>

        {/* Switching deployment is LAST and behind a submenu, because it is the
            rare act. An earlier cut had every connection's entities flattened
            into one list; two companies with the same name in two organizations
            made that list a guessing game. */}
        {!SOLO && (connections?.length ?? 0) > 1 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <ArrowLeftRight className="w-4 h-4" />
                Switch ledger
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="min-w-[240px]">
                {connections?.map((c) => (
                  <DropdownMenuItem key={c._id} onSelect={() => leaveTo(`${CHOOSE}?c=${c._id}`)}>
                    <span className="flex-1 min-w-0">
                      <span className="block text-[13px] truncate">{c.name}</span>
                      <span className="block text-[11px] text-[var(--steel)] truncate">
                        {c.baseUrl.replace(/^https?:\/\//, "")}
                      </span>
                    </span>
                    {c._id === connection._id && (
                      <Check className="w-3.5 h-3.5 text-[var(--cyan)] shrink-0" />
                    )}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </>
        )}
        {!SOLO && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => leaveTo(CONNECT)}>
              <Plus className="w-3.5 h-3.5" />
              Connect another ledger
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The account menu, which only exists when there are accounts. In SOLO the
 *  footer carries appearance alone — there is nobody to sign out. */
function AccountFooter() {
  if (SOLO) return <SoloFooter />;
  return <SignedInFooter />;
}

function SoloFooter() {
  const entityId = useEntityId();
  const connection = useConnection();
  const scope = connection && entityId ? { connectionId: connection._id, entityId } : null;
  return (
    <SidebarMenuButton
      tooltip="Settings"
      render={<Link href={scope ? href(scope, "/settings") : "/"} />}
    >
      <Gear className="w-4 h-4 text-[var(--steel)]" />
      <span className="min-w-0 flex-1 truncate">Settings</span>
    </SidebarMenuButton>
  );
}

function SignedInFooter() {
  const { signOut } = useAuthActions();
  const router = useRouter();
  const me = useQuery(api.users.me, {});

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <SidebarMenuButton className="justify-between">
          <span className="flex items-center gap-2 min-w-0">
            <span
              aria-hidden
              className="w-5 h-5 shrink-0 rounded-full bg-[var(--indigo)] text-[10px] font-semibold text-white grid place-items-center"
            >
              {(me?.name ?? me?.email ?? "?").slice(0, 1).toUpperCase()}
            </span>
            <span className="truncate text-[13px]">{me?.name ?? me?.email ?? "Account"}</span>
          </span>
          <ChevronsUpDown className="w-3.5 h-3.5 text-[var(--steel)]" />
        </SidebarMenuButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="min-w-[220px]">
        <DropdownMenuLabel className="truncate">{me?.email ?? ""}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={async () => {
            await signOut();
            router.push("/signin");
          }}
        >
          <LogOut className="w-3.5 h-3.5" />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function AppSidebar() {
  const pathname = usePathname();
  const connection = useConnection();
  const entityId = useEntityId();
  const base = connection && entityId ? href({ connectionId: connection._id, entityId }) : "";

  return (
    <Sidebar collapsible="icon" variant="inset">
      <SidebarHeader className="flex-row items-center gap-1 relative">
        <EntitySwitcher />
        <SidebarToggle className="group-data-[state=collapsed]:absolute group-data-[state=collapsed]:inset-0 group-data-[state=collapsed]:m-auto group-data-[state=collapsed]:opacity-0 group-data-[state=collapsed]:group-hover:opacity-100" />
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Books</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {NAV.map((row) =>
                isGroup(row) ? (
                  <NavGroup key={row.label} row={row} base={base} pathname={pathname} />
                ) : (
                  <SidebarMenuItem key={row.label}>
                    <SidebarMenuButton
                      isActive={isActive(pathname, base, row.to)}
                      tooltip={row.label}
                      render={<Link href={`${base}${row.to}`} />}
                    >
                      <row.icon weight={isActive(pathname, base, row.to) ? "fill" : "duotone"} />
                      <span className="min-w-0 flex-1 truncate">{row.label}</span>
                    </SidebarMenuButton>
                    {row.to === "/banking" && entityId && <UnclearedBankLines entityId={entityId} />}
                  </SidebarMenuItem>
                ),
              )}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <AccountFooter />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

/** The shell: the sidebar, and one surface beside it. */
function Shell({ children }: { children: ReactNode }) {
  return (
    <SidebarProvider style={{ background: "var(--paper-deep)", color: "var(--ink)" }}>
      <AppSidebar />
      <SidebarInset
        className="ledger-ground md:peer-data-[variant=inset]:!m-4 md:peer-data-[variant=inset]:!shadow-[0_0_12px_rgba(0,0,0,0.08)]"
        style={{ minWidth: 0, display: "flex", flexDirection: "column" }}
      >
        <PageTransition>{children}</PageTransition>
      </SidebarInset>
    </SidebarProvider>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <TooltipProvider delay={300}>
      {/* The provider spans BOTH the sidebar and the surface: the click that
          starts the fade happens in one and the fade in the other. */}
      <NavTransitionProvider>
        <ConfirmProvider>
          <Shell>{children}</Shell>
        </ConfirmProvider>
      </NavTransitionProvider>
    </TooltipProvider>
  );
}
