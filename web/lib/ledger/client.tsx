"use client";

// Reading the books, from a component.
//
// `useLedger("/v1/entities/ent_1/invoices")` and you have the rows. A page never
// sees a key, a base URL, or an `Authorization` header — and that is true in
// both modes, which is the point of putting a TRANSPORT in the context rather
// than letting screens reach for `useAction` themselves:
//
//   ACCOUNTS  one Convex action (`convex/ledger.ts`) that holds the key and
//             refuses paths outside your entity allowlist
//   SOLO      one Next.js route handler (`app/api/ledger/route.ts`) that holds
//             the key from `LEDGER_API_KEY`
//
// Every screen above this file is identical under both. That is the whole
// reason the mode branch lives here and nowhere else — twenty pages that each
// know which backend they are talking to is twenty places to get it wrong.
//
// WHY THIS IS NOT `useQuery`. Convex's reactivity works over Convex's own
// tables, and the books are not in them — they are in another deployment,
// behind HTTP. There is no subscription to be had. The honest options were a
// fetch hook or caching every response into local tables, and the second one
// puts a second, stale answer to "what is the cash balance" inside this app.
// A bookkeeping UI may be a second late; it may not be wrong.
//
// So: stale-while-revalidate. A path already fetched renders from cache on the
// first frame and refreshes behind it, which is what makes going back to a list
// instant instead of a spinner over data that has not changed. `reload()` is
// there for after a write.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery } from "convex/react";
import { api } from "@ledger/_generated/api";
import { CAPABILITIES, type Capability, type OrganizationRole } from "@ledger/lib/permissions";
import type { ApiErrorBody } from "./types";
import { errorMessage } from "./errors";
import { SOLO, SOLO_ORGANIZATION_ID } from "./mode";

// ---------------------------------------------------------------- the cache

type CacheEntry = { value: unknown; at: number };

/** Module-level, deliberately. It must outlive the component tree so that
 *  navigating away from a list and back does not re-blank it, and it must NOT
 *  outlive the tab — a cache in `localStorage` would serve one person's trial
 *  balance to the next person to sign in on a shared machine. */
const CACHE = new Map<string, CacheEntry>();

/** Drop everything. Called when the organization changes, because a cache keyed
 *  only by path would otherwise show one organization's rows under another's
 *  name for the moment before the refetch lands. */
export function clearLedgerCache() {
  CACHE.clear();
}

/**
 * Who is reading which path, so a write can tell them it has moved.
 *
 * `reload()` only reaches the hook that owns it, and the reader that goes stale
 * after a write is usually somewhere else on the screen: answering a request
 * changes the open-request count in the SIDEBAR, which rides on `/overview` in
 * a component the Requests page has never heard of. Dropping the cache entry
 * alone would not do it either — that component is mounted and holding its last
 * response — so the entry is dropped and its readers are woken.
 */
const READERS = new Map<string, Set<() => void>>();

function subscribe(key: string, wake: () => void): () => void {
  const set = READERS.get(key) ?? new Set();
  set.add(wake);
  READERS.set(key, set);
  return () => {
    set.delete(wake);
    if (set.size === 0) READERS.delete(key);
  };
}

// ------------------------------------------------------------- the transport

export type LedgerResponse = { status: number; body: unknown };

export type EntitySummary = {
  id: string;
  name: string;
  jurisdiction: string;
  functional_currency: string;
};

/** How a screen reaches the books. One implementation now, in both modes: a
 *  POST to `app/api/ledger/route.ts`, which holds the key. */
type Transport = {
  request: (path: string, method?: string, body?: unknown) => Promise<LedgerResponse>;
  listEntities: () => Promise<EntitySummary[]>;
};

// ------------------------------------------------------------- the provider

export type OrganizationInfo = {
  id: string;
  name: string;
  role: OrganizationRole;
  /** What this person may do, already resolved against the organization's own
   *  role settings. Screens ask this rather than comparing role names, for the
   *  same reason the API does: a role is configurable and a capability is the
   *  question actually being asked. */
  capabilities: Capability[];
  /** Which books they may reach. `undefined` is every one, now and in future. */
  entityIds: string[] | undefined;
};

type LedgerContext = {
  organization: OrganizationInfo | null;
  /** Every organization this person belongs to; `undefined` while it is in
   *  flight. The distinction matters — "we haven't asked yet" and "you belong
   *  to none" send the visitor to two different screens. */
  organizations: OrganizationInfo[] | undefined;
  entityId: string | null;
  transport: Transport | null;
};

const Ctx = createContext<LedgerContext>({
  organization: null,
  organizations: undefined,
  entityId: null,
  transport: null,
});

export function useOrganization() {
  return useContext(Ctx).organization;
}

export function useOrganizations() {
  return useContext(Ctx).organizations;
}

/** The entity whose books are on screen. Null on the screens that have none —
 *  choosing, joining, opening. */
export function useEntityId() {
  return useContext(Ctx).entityId;
}

/** Whether this person holds a capability. The names are Ledger's own
 *  (`convex/lib/permissions.ts`), so a control hidden here and a call refused
 *  there are answering from the same list rather than two that drift. */
export function useCan(): (capability: Capability) => boolean {
  const organization = useOrganization();
  return useCallback(
    (capability) => organization?.capabilities.includes(capability) ?? false,
    [organization],
  );
}

/** The one transport, built per organization. In SOLO there is no organization
 *  to name and the handler uses its configured key instead. */
function transportFor(organizationId: string | null): Transport {
  const post = async (path: string, method?: string, body?: unknown): Promise<LedgerResponse> => {
    const response = await fetch("/api/ledger", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ organizationId, path, method, body }),
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  };

  return {
    request: post,
    // A plain call now. It used to be a separate server-side action because the
    // entity list had to be filtered by the member's allowlist before it
    // reached the browser — Ledger does that itself now, so asking it for the
    // entities this key can see returns exactly those.
    async listEntities() {
      const response = await post("/v1/entities?limit=500");
      if (response.status !== 200) return [];
      return ((response.body as { data?: EntitySummary[] } | null)?.data ?? []) as EntitySummary[];
    },
  };
}

/**
 * The frame every screen renders inside.
 *
 * Two implementations, chosen by a MODULE CONSTANT. That is what makes the
 * branch safe: `SOLO` is fixed for the lifetime of the bundle, so the two
 * components below never swap at runtime and neither calls a hook
 * conditionally. Branching inside one component would call `useQuery` in a tree
 * with no Convex client under it, which throws.
 */
export function LedgerProvider(props: {
  organizationId: string | null;
  entityId: string | null;
  children: ReactNode;
}) {
  return SOLO ? <SoloProvider {...props} /> : <AccountsProvider {...props} />;
}

/** One person, one ledger, no accounts. There is one organization and it is
 *  synthetic — nothing is stored here, so nothing is fetched to describe it. */
function SoloProvider({
  entityId,
  children,
}: {
  organizationId: string | null;
  entityId: string | null;
  children: ReactNode;
}) {
  const value = useMemo<LedgerContext>(
    () => ({
      // Every capability, because the only limit in this mode is what Ledger
      // will accept from the configured key. Claiming anything narrower here
      // would hide controls that would in fact work.
      organization: {
        id: SOLO_ORGANIZATION_ID,
        name: "Ledger",
        role: "owner",
        capabilities: [...CAPABILITIES],
        entityIds: undefined,
      },
      organizations: undefined,
      entityId,
      transport: transportFor(null),
    }),
    [entityId],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Many people, one ledger. */
function AccountsProvider({
  organizationId,
  entityId,
  children,
}: {
  organizationId: string | null;
  entityId: string | null;
  children: ReactNode;
}) {
  // Ledger's own deployment answers this — the only Convex query this app makes
  // that is not sign-in. Books never come this way; see `scripts/architecture.test.ts`.
  const organizations = useQuery(api.organizations.mine, {}) as OrganizationInfo[] | undefined;
  const previous = useRef<string | null>(null);

  useEffect(() => {
    if (previous.current && previous.current !== organizationId) clearLedgerCache();
    previous.current = organizationId;
  }, [organizationId]);

  const value = useMemo<LedgerContext>(() => {
    const organization = organizations?.find((o) => o.id === organizationId) ?? null;
    return {
      organizations,
      organization,
      entityId,
      transport: organization ? transportFor(organization.id) : null,
    };
  }, [organizations, organizationId, entityId]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

// ----------------------------------------------------------------- the hook

export type LedgerResult<T> = {
  data: T | undefined;
  /** Ledger's own error body, when it answered with one. Rendered by
   *  `components/ledger/ApiError.tsx` — the `hint` is written as an
   *  instruction and is usually the only line worth showing. */
  error: ApiErrorBody | undefined;
  /** True only when there is nothing to show yet. A background revalidation
   *  over cached data leaves this false on purpose: flipping a populated table
   *  back to a skeleton on every visit is worse than showing figures that are
   *  two seconds old. */
  loading: boolean;
  reload: () => void;
};

/**
 * Fetch one Ledger path.
 *
 * Pass `null` to fetch nothing — a page whose entity is not resolved yet, or a
 * panel behind a closed disclosure. That is the supported way to skip; a
 * conditional `useLedger` call is not, for the usual reason.
 */
export function useLedger<T>(path: string | null): LedgerResult<T> {
  const { organization, transport } = useContext(Ctx);

  const key = organization && path ? `${organization.id}${path}` : null;
  const cached = key ? CACHE.get(key) : undefined;

  const [data, setData] = useState<T | undefined>(cached?.value as T | undefined);
  const [error, setError] = useState<ApiErrorBody | undefined>(undefined);
  const [loading, setLoading] = useState(!cached && Boolean(key));
  const [nonce, setNonce] = useState(0);

  // The path a response is FOR, so a slow answer to a path we have navigated
  // away from cannot overwrite the current one. Comparing against the render's
  // closed-over `key` inside the effect is not enough — two effects can be in
  // flight at once, and the loser must not win by finishing last.
  const latest = useRef<string | null>(null);

  useEffect(() => {
    if (!key || !path || !transport) {
      setData(undefined);
      setError(undefined);
      setLoading(false);
      return;
    }

    latest.current = key;
    const hit = CACHE.get(key);
    // Show what we have INSTANTLY, then refresh behind it. Both branches run
    // the fetch; they differ only in whether the screen goes blank first.
    if (hit) {
      setData(hit.value as T);
      setError(undefined);
      setLoading(false);
    } else {
      setData(undefined);
      setError(undefined);
      setLoading(true);
    }

    let cancelled = false;
    void (async () => {
      try {
        const response = await transport.request(path);
        if (cancelled || latest.current !== key) return;
        if (response.status >= 200 && response.status < 300) {
          CACHE.set(key, { value: response.body, at: Date.now() });
          setData(response.body as T);
          setError(undefined);
        } else {
          const body = response.body as { error?: ApiErrorBody } | null;
          setError(
            body?.error ?? {
              code: "unexpected",
              message: `The ledger answered HTTP ${response.status}.`,
            },
          );
          // The stale rows are LEFT on screen beside the error. A list that
          // empties itself because one refresh failed loses the thing the
          // reader was in the middle of, and the banner already says the
          // figures may be behind.
        }
      } catch (thrown) {
        if (cancelled || latest.current !== key) return;
        setError({ code: "unavailable", message: errorMessage(thrown, "Couldn't reach the ledger.") });
      } finally {
        if (!cancelled && latest.current === key) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [key, path, transport, nonce]);

  /**
   * Fetch it again, WITHOUT throwing away what is on screen.
   *
   * This used to delete the cache entry first, which quietly defeated the
   * stale-while-revalidate above: the re-run then found a miss, blanked the
   * data and showed the skeleton, so every refresh flashed the empty state for
   * as long as the request took. On a session page — reloaded when a run ends
   * and again on every follow-up — that read as the screen resetting itself
   * several times a minute.
   *
   * Bumping the nonce re-runs the effect, which fetches unconditionally. The
   * cached value stays visible until the new one replaces it, which is what the
   * skeleton was always meant to be an alternative to rather than a stage of.
   */
  const reload = useCallback(() => {
    setNonce((n) => n + 1);
  }, []);

  // Woken by `useLedgerInvalidate` when somebody else's write moved this path.
  useEffect(() => {
    if (!key) return;
    return subscribe(key, () => setNonce((n) => n + 1));
  }, [key]);

  return { data, error, loading, reload };
}

/** A response that carries rows and Ledger's paging envelope. */
type Paged<T> = { data: T[]; page: { count: number; has_more: boolean; next_cursor: string | null } };

export type LedgerPages<T, E extends Paged<T>> = {
  /** The FIRST page's envelope, whole — it carries whatever the endpoint puts
   *  beside `data` (the journal's resolved `range`, a summary, a total). */
  first: E | undefined;
  /** Every row loaded so far, first page and each `loadMore` after it. */
  rows: T[];
  error: ApiErrorBody | undefined;
  loading: boolean;
  /** True only while a FOLLOWING page is in flight; the rows already on screen
   *  stay on screen, so this drives a button's own spinner, never a skeleton. */
  loadingMore: boolean;
  /** The server's answer, not a guess from `rows.length` — `page.count` is the
   *  size of the page in hand and says nothing about what follows it. */
  hasMore: boolean;
  loadMore: () => void;
  reload: () => void;
};

/**
 * Fetch a list path, and let the reader ask for the rest of it.
 *
 * Ledger pages every list: `limit` rows, `page.has_more`, and an opaque
 * `page.next_cursor` to pass back for the next slice. Every screen in this app
 * used to fetch page one and stop, which is invisible until a period has more
 * rows than the limit — and then the screen is quietly wrong. The journal made
 * it visible: 341 entries in 2026, 50 on screen, and a footer confidently
 * reporting the page size as the total.
 *
 * The first page goes through `useLedger`, so it keeps the cache, the
 * stale-while-revalidate and the invalidation every other read has. Following
 * pages are held here in state and deliberately NOT cached: they are a reading
 * position, not a resource, and re-entering the screen should start at the top
 * again rather than restore a scroll somebody has forgotten making.
 *
 * The rows already fetched are never thrown away to fetch more — that is the
 * whole point of accumulating rather than raising `limit` and re-requesting,
 * which would blank the table on every press for exactly the reason `reload`
 * stopped deleting its cache entry.
 */
export function useLedgerPages<T, E extends Paged<T>>(path: string | null): LedgerPages<T, E> {
  const { transport } = useContext(Ctx);
  const base = useLedger<E>(path);

  const [more, setMore] = useState<E[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<ApiErrorBody | undefined>(undefined);

  // A new path is a new list. Following pages belong to the query that produced
  // their cursors, so changing the period (or the entity) drops them; keeping
  // them would staple June's rows under a filter that now says July.
  useEffect(() => {
    setMore([]);
    setMoreError(undefined);
  }, [path]);

  // The same guard `useLedger` keeps, for the same reason: a slow page that
  // lands after the reader has changed the filter must not append itself.
  const latest = useRef<string | null>(null);
  useEffect(() => {
    latest.current = path;
  }, [path]);

  const last: E | undefined = more.length ? more[more.length - 1] : base.data;
  const hasMore = last?.page.has_more ?? false;

  const loadMore = useCallback(() => {
    const cursor = last?.page.next_cursor;
    if (!path || !transport || !cursor || loadingMore) return;
    setLoadingMore(true);
    setMoreError(undefined);
    void (async () => {
      const at = path;
      try {
        const response = await transport.request(withCursor(path, cursor));
        if (latest.current !== at) return;
        if (response.status >= 200 && response.status < 300) {
          setMore((pages) => [...pages, response.body as E]);
        } else {
          const body = response.body as { error?: ApiErrorBody } | null;
          setMoreError(
            body?.error ?? {
              code: "unexpected",
              message: `The ledger answered HTTP ${response.status}.`,
            },
          );
        }
      } catch (thrown) {
        if (latest.current !== at) return;
        setMoreError({
          code: "unavailable",
          message: errorMessage(thrown, "Couldn't reach the ledger."),
        });
      } finally {
        if (latest.current === at) setLoadingMore(false);
      }
    })();
  }, [path, transport, last, loadingMore]);

  const rows = useMemo(
    () => [...(base.data?.data ?? []), ...more.flatMap((page) => page.data)],
    [base.data, more],
  );

  return {
    first: base.data,
    rows,
    // A failed "show more" is reported through the same banner as a failed
    // first page, over the rows that did load — same bargain as everywhere else.
    error: base.error ?? moreError,
    loading: base.loading,
    loadingMore,
    hasMore,
    loadMore,
    reload: base.reload,
  };
}

/** Add a cursor to a path that may or may not already carry a query string.
 *  `qs` emits a leading `?` only when it has parameters, so the separator
 *  cannot be assumed either way. */
function withCursor(path: string, cursor: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}cursor=${encodeURIComponent(cursor)}`;
}

/**
 * Tell every screen reading a path that it has changed.
 *
 * The companion to `useLedgerWrite`: the writer knows what its call touched,
 * and the readers of that path are wherever they are. Paths are named exactly
 * as they were fetched — `api(entityId, "/overview")` — because that string is
 * the cache key, and a path invalidated with a different query string is a
 * different path that nobody is reading.
 */
export function useLedgerInvalidate(): (path: string) => void {
  const { organization } = useContext(Ctx);
  return useCallback(
    (path: string) => {
      if (!organization) return;
      const key = `${organization.id}${path}`;
      // NOT deleted, only re-fetched. Dropping the entry made every reader of
      // this path blank itself and show a skeleton until the new response
      // landed — see `reload` above for why that is the wrong trade. A stale
      // figure for 200ms is a smaller lie than an empty screen, and it is the
      // one this cache was built to tell.
      //
      // A path nobody is reading keeps its stale value rather than being
      // dropped; the next mount shows it and refreshes behind it, which is the
      // same bargain one screen further on.
      //
      // A copy, because a woken reader that unmounts would otherwise mutate
      // the set we are walking.
      for (const wake of [...(READERS.get(key) ?? [])]) wake();
    },
    [organization],
  );
}

// ---------------------------------------------------------------- the writes

/**
 * A write Ledger refused.
 *
 * It carries the API's own error BODY rather than a flattened string, so a
 * failed write renders through the same `ApiError` as a failed read and the
 * `hint` — the line Ledger writes as an instruction — survives. A thrown
 * `Error` would leave the caller with one sentence and none of the four fields.
 */
export class LedgerError extends Error {
  readonly body: ApiErrorBody;
  constructor(body: ApiErrorBody) {
    super(body.message);
    this.name = "LedgerError";
    this.body = body;
  }
}

/**
 * Write one Ledger path, and throw if it did not take.
 *
 * The counterpart to `useLedger`, and deliberately NOT a hook with state: a
 * write is an event, several of them run in sequence (upload three files, then
 * record the reply that names them), and the first failure has to stop the rest.
 * `await` and `try` express that; a `{ error, loading }` triple does not.
 *
 * Nothing is invalidated here. The caller knows which read its write moved and
 * calls that `LedgerResult`'s `reload()` — a blanket cache clear would blank
 * every list in the tab to re-fetch one.
 */
export function useLedgerWrite(): (
  path: string,
  method: string,
  body?: unknown,
) => Promise<unknown> {
  const { transport } = useContext(Ctx);

  return useCallback(
    async (path, method, body) => {
      if (!transport) {
        throw new LedgerError({
          code: "unavailable",
          message: "This app isn't connected to a ledger.",
        });
      }

      let response: LedgerResponse;
      try {
        response = await transport.request(path, method, body);
      } catch (thrown) {
        // ACCOUNTS mode refuses some writes BEFORE the fetch — a viewer's role,
        // an entity outside the membership's allowlist — and throws rather than
        // answering. Those never reached Ledger, so there is no body to carry.
        throw new LedgerError({
          code: "refused",
          message: errorMessage(thrown, "Couldn't reach the ledger."),
        });
      }

      if (response.status >= 200 && response.status < 300) return response.body;
      const failed = response.body as { error?: ApiErrorBody } | null;
      throw new LedgerError(
        failed?.error ?? {
          code: "unexpected",
          message: `The ledger answered HTTP ${response.status}.`,
        },
      );
    },
    [transport],
  );
}

/**
 * The entities this person may open, for the switcher and the landing redirect.
 *
 * Its own hook rather than `useLedger("/v1/entities")`, because in ACCOUNTS
 * mode the answer must be FILTERED by the membership's allowlist and that
 * filtering happens server side (`convex/ledger.ts:entities`). Going through
 * `useLedger` would return the whole organization to a member scoped to two of
 * eleven companies.
 */
export function useEntities(): {
  entities: EntitySummary[] | undefined;
  error: string | undefined;
} {
  const { organization, transport } = useContext(Ctx);
  const key = organization ? `entities:${organization.id}` : null;

  const [entities, setEntities] = useState<EntitySummary[] | undefined>(
    key ? (CACHE.get(key)?.value as EntitySummary[] | undefined) : undefined,
  );
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!key || !transport) {
      setEntities(undefined);
      return;
    }
    const hit = CACHE.get(key);
    if (hit) setEntities(hit.value as EntitySummary[]);

    let cancelled = false;
    void (async () => {
      try {
        const rows = await transport.listEntities();
        if (cancelled) return;
        CACHE.set(key, { value: rows, at: Date.now() });
        setEntities(rows);
        setError(undefined);
      } catch (thrown) {
        if (cancelled) return;
        setError(errorMessage(thrown, "Couldn't reach the ledger."));
        // `entities` is deliberately left as-is. The switcher losing its list
        // because one refresh failed would strand somebody mid-navigation.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [key, transport]);

  return { entities, error };
}

/**
 * Build a query string from values that may be absent.
 *
 * Empty and undefined values are DROPPED rather than sent blank, which is not
 * cosmetic: Ledger rejects a parameter it does not recognise and validates the
 * ones it does, so `?status=` is a 400 rather than "no filter". Filter UI
 * therefore represents "no filter" as `undefined` and lets this delete it.
 */
export function qs(params: Record<string, string | number | boolean | undefined>): string {
  const search = new URLSearchParams();
  for (const [k, value] of Object.entries(params)) {
    if (value === undefined || value === "") continue;
    search.set(k, String(value));
  }
  const rendered = search.toString();
  return rendered ? `?${rendered}` : "";
}
