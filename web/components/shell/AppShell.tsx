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
import { Gear, PencilSimpleLine } from "@phosphor-icons/react";
import { useQuery } from "convex/react";
import { api } from "@ledger/_generated/api";

import { EntityAvatar } from "@/components/LedgerMark";
import { Composer, NewSessionProvider, useNewSession } from "@/components/ledger/Composer";
import {
  useCan,
  useOrganization,
  useOrganizations,
  useEntities,
  useEntityId,
  useLedger,
} from "@/lib/ledger/client";
import {
  CHOOSE,
  NEW,
  SESSIONS,
  api as apiPath,
  href,
  startingSession,
} from "@/lib/ledger/paths";
import { SOLO } from "@/lib/ledger/mode";
import type { AgentSession, Overview, Page as PageEnvelope } from "@/lib/ledger/types";
import { NavTransitionProvider, PageTransition, useNav } from "./PageTransition";
import { ConfirmProvider } from "./Confirm";
import { Chord, CommandPaletteProvider, SearchRow } from "./CommandPalette";
import { NAV, isGroup, type NavItem, type NavRow } from "./nav";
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
 * The two counts in the nav, and only those two.
 *
 * Both mean "there is something to DO" rather than "there is something here",
 * which is the test a badge has to pass: bank lines still unclassified are the
 * work that gates every report being true, and open requests are the work that
 * is waiting on the reader personally. A count beside a row that is merely
 * populated — invoices, parties — is how a badge stops meaning anything, so
 * there isn't one.
 *
 * Both ride on the overview rather than a call of its own, because that
 * response already carries them and the Overview page is fetching it anyway —
 * so this is free from the cache on every page after the first.
 *
 * Messages counts `waiting_on_client` and NOT every open thread: a conversation
 * the reader has already answered is not something they owe, and badging it
 * would ask them to act on their own bookkeeper's backlog.
 */
const BADGES: Record<string, { of: (h: NonNullable<Overview["books_health"]>) => number; color: string }> = {
  "/messages": { of: (h) => h.waiting_on_client, color: "var(--indigo)" },
  "/banking": { of: (h) => h.unmatched_bank_transactions, color: "var(--amber)" },
};

function NavBadge({ entityId, to }: { entityId: string; to: string }) {
  const badge = BADGES[to];
  const { data } = useLedger<Overview>(badge ? apiPath(entityId, "/overview") : null);
  if (!badge) return null;
  const n = data?.books_health ? badge.of(data.books_health) : 0;
  // Renders nothing at zero — a badge sitting permanently at 0 is noise, and
  // on this row it would be worse than noise: it would say somebody is waiting.
  if (!n) return null;
  return <SidebarMenuBadge style={{ color: badge.color }}>{n}</SidebarMenuBadge>;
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
 * It switches COMPANY at the top and ORGANIZATION in a submenu underneath, in
 * that order, because switching company happens many times a day and crossing
 * into another organization — somebody else's books, that you were invited to —
 * happens rarely and to few people.
 */
function EntitySwitcher() {
  const organization = useOrganization();
  const organizations = useOrganizations();
  const entityId = useEntityId();
  const { entities } = useEntities();
  const { leaveTo } = useNav();

  // NOT `?? []`. "We haven't asked yet" and "there are none" are different, and
  // collapsing them makes the fallback name the truth for a round trip — so
  // every reload would write a placeholder into the corner and then replace it.
  // A name we don't know yet is a skeleton.
  if (!organization || entities === undefined) {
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
            {/* The organization, small, under the company — but ONLY for
                somebody who is in more than one. The question "which books" has
                two halves for an accountant who has been invited into a
                client's, and finding out afterwards that you filed against the
                wrong one is not recoverable. For everybody else the second line
                is their own organization, named after the first company they
                opened, sitting under the company name: a label that says the
                same word twice and introduces a concept to no end. */}
            {!SOLO && (organizations?.length ?? 0) > 1 && (
              <span className="block text-[11px] text-[var(--steel)] truncate leading-tight">
                {organization.name}
              </span>
            )}
          </span>
          <ChevronUp className="w-3.5 h-3.5 shrink-0 text-[var(--steel)] group-data-[collapsible=icon]:hidden" />
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="start" className="min-w-[280px]">
        {!SOLO && (organizations?.length ?? 0) > 1 && (
          <DropdownMenuLabel className="truncate">{organization.name}</DropdownMenuLabel>
        )}
        {entities.map((entity) => (
          <DropdownMenuItem
            key={entity.id}
            onSelect={() => leaveTo(href({ organizationId: organization.id, entityId: entity.id }))}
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
        {!SOLO && organization.capabilities.includes("members.manage") && (
          <DropdownMenuItem
            onSelect={() =>
              leaveTo(href({ organizationId: organization.id, entityId: entityId ?? "" }, "/settings/members"))
            }
          >
            <Users className="w-4 h-4" />
            People with access
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          onSelect={() =>
            leaveTo(href({ organizationId: organization.id, entityId: entityId ?? "" }, "/settings"))
          }
        >
          <Settings className="w-4 h-4" />
          Ledger settings
        </DropdownMenuItem>

        {/* Crossing organizations is LAST and behind a submenu, because it is
            the rare act — and it appears at all only for the people it is true
            of, which is anyone who has been invited into books that are not
            their own. An earlier cut flattened every organization's companies
            into one list; two companies with the same name in two of them made
            that list a guessing game. */}
        {!SOLO && (organizations?.length ?? 0) > 1 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <ArrowLeftRight className="w-4 h-4" />
                Other organizations
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="min-w-[240px]">
                {organizations?.map((o) => (
                  <DropdownMenuItem key={o.id} onSelect={() => leaveTo(`${CHOOSE}?c=${o.id}`)}>
                    <span className="flex-1 min-w-0 text-[13px] truncate">{o.name}</span>
                    {o.id === organization.id && (
                      <Check className="w-3.5 h-3.5 text-[var(--cyan)] shrink-0" />
                    )}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </>
        )}
        {/* Adding a COMPANY, in both shapes — there is no deployment to attach
            and no organization to open, so the only thing left to add is
            another set of books. Last, because it is rare, and shown to solo
            too: one person keeping two companies is the ordinary case there. */}
        {organization.capabilities.includes("entities.create") && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => leaveTo(NEW)}>
              <Plus className="w-3.5 h-3.5" />
              Add a company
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
  const organization = useOrganization();
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;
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

/**
 * Where a session stands, as one glyph in a 12px slot.
 *
 * A word would be better prose and worse here: the rows are titles, the titles
 * are long, and a status that costs six characters of a truncated title is a
 * status that made the list harder to read. The colours are the ones the rest
 * of the app already uses for the same three ideas.
 */
function SessionDot({ status }: { status: AgentSession["status"] }) {
  const tone =
    status === "running"
      ? "var(--indigo)"
      : status === "completed"
        ? "var(--sage)"
        : status === "expired"
          ? "var(--amber)"
          : "var(--red)";
  return (
    <span
      aria-hidden
      className={`w-1.5 h-1.5 shrink-0 rounded-full ${status === "running" ? "animate-pulse" : ""}`}
      style={{ background: tone }}
    />
  );
}

/**
 * Starting one.
 *
 * It sits with Search rather than in the "Books" list, because it is not one of
 * the books' sections: it is an ACT, and the two rows above the nav are the two
 * acts the whole app is driven by.
 *
 * It GOES SOMEWHERE — `sessions/new`, which offers a few openings and hands the
 * caret to the box docked at the bottom of the screen. It used to do only the
 * second half of that, on the theory that a box already on screen needs no page
 * to be typed in; what that theory missed is that pressing a control and seeing
 * the screen not change reads as a control that is broken, however well the
 * caret moved.
 *
 * Nothing at all for somebody who may only read, exactly as the composer it
 * points at renders nothing for them. A control that opens a box that is not
 * there is worse than the absence.
 */
function NewSessionRow({ pathname }: { pathname: string }) {
  const { start } = useNewSession();
  const can = useCan();
  if (!can("books.write")) return null;
  return (
    <SidebarMenuButton
      isActive={startingSession(pathname)}
      onClick={() => start()}
      // "New" is what it says and "New session" is what it does. The word on
      // its own is enough BECAUSE of where it sits — directly above the list of
      // sessions, which is the only thing in this sidebar you can have a new
      // one of — and anything longer would be a row explaining itself. The
      // full phrase stays in the tooltip and for a screen reader, where there
      // is no list underneath to say it for us.
      aria-label="New session"
      tooltip="New session — ⇧⌘O"
      // The plus is a 22px disc rather than a 16px glyph, so the padding is
      // pulled in by the difference: the label then starts on exactly the same
      // x as "Search" above it, which is the one thing that would give this
      // away as a different kind of row rather than a heavier one.
      className="!pl-[5px] !pr-2 gap-[5px] group-data-[collapsible=icon]:!pr-[5px]"
    >
      {/* A PENCIL, not a plus. A plus adds a record — another invoice, another
          account — and this adds nothing to the books: it puts a caret in a box
          and waits for a sentence. The mark for that is the one every surface
          you write into uses. */}
      <span
        aria-hidden
        className="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full bg-[rgba(var(--ink-rgb),0.10)] text-[var(--ink)] transition-colors duration-200 group-hover/menu-button:bg-[rgba(var(--ink-rgb),0.16)]"
      >
        {/* Past the sidebar's `[&_svg]:size-4`, which is sized for a bare row
            icon and reads as a crowded disc inside one. */}
        <PencilSimpleLine className="!size-3.5" weight="bold" />
      </span>
      <span className="min-w-0 flex-1 truncate">New</span>
      <Chord letter="O" shift />
    </SidebarMenuButton>
  );
}

/**
 * Every session on these books, newest first.
 *
 * IT IS THE FLEXIBLE ROW IN THE SIDEBAR — `flex-1 min-h-0` with its own
 * scroller — so that a hundred sessions scroll here instead of pushing the
 * account footer off the bottom of the window.
 *
 * THIS IS THE RECORD, all of it, and not a preview of a page elsewhere — there
 * is no Sessions index, only the screen that starts one, and a list that
 * stopped at the most recent handful would put the session from March out of
 * reach for good. It shows everything the one fetch returns, which is what
 * `SESSIONS` asks for.
 */
function SessionList({
  base,
  entityId,
  pathname,
}: {
  base: string;
  entityId: string;
  pathname: string;
}) {
  const { data } = useLedger<PageEnvelope<AgentSession>>(apiPath(entityId, SESSIONS));
  const sessions = data?.data ?? [];
  // Nothing at all until there is something to show. An empty labelled group is
  // a permanent piece of furniture explaining its own emptiness.
  if (sessions.length === 0) return null;

  return (
    <SidebarGroup className="min-h-0 flex-1 group-data-[collapsible=icon]:hidden">
      <SidebarGroupLabel>Sessions</SidebarGroupLabel>
      <SidebarGroupContent className="min-h-0 overflow-y-auto">
        <SidebarMenu>
          {sessions.map((session, i) => {
            const to = `${base}/sessions/${session.id}`;
            return (
              <SidebarMenuItem
                key={session.id}
                className="list-row-enter"
                style={{ ["--row-i" as string]: i }}
              >
                <SidebarMenuButton
                  isActive={pathname === to}
                  tooltip={session.title}
                  render={<Link href={to} />}
                >
                  <SessionDot status={session.status} />
                  <span className="min-w-0 flex-1 truncate">{session.title}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            );
          })}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

function AppSidebar() {
  const pathname = usePathname();
  const organization = useOrganization();
  const entityId = useEntityId();
  const base = organization && entityId ? href({ organizationId: organization.id, entityId }) : "";

  return (
    <Sidebar collapsible="icon" variant="inset">
      <SidebarHeader className="flex-row items-center gap-1 relative">
        <EntitySwitcher />
        <SidebarToggle className="group-data-[state=collapsed]:absolute group-data-[state=collapsed]:inset-0 group-data-[state=collapsed]:m-auto group-data-[state=collapsed]:opacity-0 group-data-[state=collapsed]:group-hover:opacity-100" />
      </SidebarHeader>
      <SidebarContent>
        {/* Above the "Books" label and outside the group, because neither of
            these is one of the books' sections: one is the way to all of them at
            once, the other is the way to ask for something. First, because a
            keyboard shortcut nobody can see is a shortcut nobody uses. */}
        <SidebarGroup className="shrink-0 pb-0">
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SearchRow />
              </SidebarMenuItem>
              <SidebarMenuItem>
                <NewSessionRow pathname={pathname} />
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        {/* `shrink-0`: the nav is a fixed list and the session list below is the
            flexible one. Without this, opening a Reports group would squeeze
            the sessions rather than scroll them. */}
        <SidebarGroup className="shrink-0">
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
                    {entityId && <NavBadge entityId={entityId} to={row.to} />}
                  </SidebarMenuItem>
                ),
              )}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        {entityId && <SessionList base={base} entityId={entityId} pathname={pathname} />}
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

/** The shell: the sidebar, one surface beside it, and the box you ask in.
 *
 *  The composer is docked HERE rather than on a page, so that asking for
 *  something never costs a navigation — see `components/ledger/Composer.tsx`.
 *  It is a sibling of the transition, not inside it, because it does not belong
 *  to the page: fading it out and back on every link would make a permanent
 *  fixture flicker, and a half-typed draft would go with it. */
function Shell({ children }: { children: ReactNode }) {
  return (
    <SidebarProvider style={{ background: "var(--paper-deep)", color: "var(--ink)" }}>
      <AppSidebar />
      <SidebarInset
        className="ledger-ground md:peer-data-[variant=inset]:!m-4 md:peer-data-[variant=inset]:!shadow-[0_0_12px_rgba(0,0,0,0.08)]"
        style={{ minWidth: 0, display: "flex", flexDirection: "column" }}
      >
        <PageTransition>{children}</PageTransition>
        <Composer />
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
          {/* Inside the transition provider, because picking a result NAVIGATES
              and the fade belongs to that navigation; outside the shell,
              because ⌘K is answered from anywhere on the page and the sidebar's
              own row opens the same one dialog. */}
          <CommandPaletteProvider>
            {/* Spans the sidebar and the composer both: the row that says "new
                session" is in one and the box that becomes one is in the other,
                and ⌘N is answered from anywhere between them. */}
            <NewSessionProvider>
              <Shell>{children}</Shell>
            </NewSessionProvider>
          </CommandPaletteProvider>
        </ConfirmProvider>
      </NavTransitionProvider>
    </TooltipProvider>
  );
}
