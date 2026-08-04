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
import { useAction, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ApiErrorBody } from "./types";
import { errorMessage } from "./errors";
import { SOLO, SOLO_CONNECTION_ID } from "./mode";

// ---------------------------------------------------------------- the cache

type CacheEntry = { value: unknown; at: number };

/** Module-level, deliberately. It must outlive the component tree so that
 *  navigating away from a list and back does not re-blank it, and it must NOT
 *  outlive the tab — a cache in `localStorage` would serve one person's trial
 *  balance to the next person to sign in on a shared machine. */
const CACHE = new Map<string, CacheEntry>();

/** Drop everything. Called when the connection changes, because a cache keyed
 *  only by path would otherwise show one organization's rows under another's
 *  name for the moment before the refetch lands. */
export function clearLedgerCache() {
  CACHE.clear();
}

// ------------------------------------------------------------- the transport

export type LedgerResponse = { status: number; body: unknown };

export type EntitySummary = {
  id: string;
  name: string;
  jurisdiction: string;
  functional_currency: string;
};

/** The two backends, behind one shape. */
type Transport = {
  request: (path: string, method?: string, body?: unknown) => Promise<LedgerResponse>;
  /** Separate from `request` because in ACCOUNTS mode the entity list must be
   *  FILTERED by the membership's allowlist, and that filtering happens server
   *  side. In SOLO there is nobody to filter for, so it is a plain call. */
  listEntities: () => Promise<EntitySummary[]>;
};

// ------------------------------------------------------------- the provider

export type ConnectionInfo = {
  _id: Id<"connections">;
  name: string;
  baseUrl: string;
  role: "admin" | "member" | "viewer";
  entityIds: string[] | null;
};

type LedgerContext = {
  connection: ConnectionInfo | null;
  /** Every connection this person belongs to; `undefined` while it is in
   *  flight. The distinction matters — "we haven't asked yet" and "you belong
   *  to none" send the visitor to two different screens. */
  connections: ConnectionInfo[] | undefined;
  entityId: string | null;
  transport: Transport | null;
};

const Ctx = createContext<LedgerContext>({
  connection: null,
  connections: undefined,
  entityId: null,
  transport: null,
});

export function useConnection() {
  return useContext(Ctx).connection;
}

export function useConnections() {
  return useContext(Ctx).connections;
}

/** The entity whose books are on screen. Null on the screens that have none —
 *  connecting, joining, picking. */
export function useEntityId() {
  return useContext(Ctx).entityId;
}

export function useCan(): (action: "write" | "administer") => boolean {
  const connection = useConnection();
  return useCallback(
    (action) => {
      if (!connection) return false;
      if (action === "administer") return connection.role === "admin";
      return connection.role === "admin" || connection.role === "member";
    },
    [connection],
  );
}

/**
 * The frame every screen renders inside.
 *
 * Two implementations, chosen by a MODULE CONSTANT. That is what makes the
 * branch safe: `SOLO` is fixed for the lifetime of the bundle, so the two
 * components below never swap at runtime and neither one calls a hook
 * conditionally. Branching inside a single component would call `useAction` in
 * a tree that has no Convex client under it, which throws.
 */
export function LedgerProvider(props: {
  connectionId: Id<"connections"> | null;
  entityId: string | null;
  children: ReactNode;
}) {
  return SOLO ? <SoloProvider {...props} /> : <AccountsProvider {...props} />;
}

/** One person, one ledger, no accounts. There is exactly one connection and it
 *  is synthetic — nothing is stored, so nothing is fetched to describe it. */
function SoloProvider({
  entityId,
  children,
}: {
  connectionId: Id<"connections"> | null;
  entityId: string | null;
  children: ReactNode;
}) {
  const value = useMemo<LedgerContext>(() => {
    const transport: Transport = {
      async request(path, method, body) {
        const response = await fetch("/api/ledger", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path, method, body }),
        });
        return { status: response.status, body: await response.json().catch(() => null) };
      },
      async listEntities() {
        const response = await this.request("/v1/entities?limit=500");
        if (response.status !== 200) return [];
        return ((response.body as { data?: EntitySummary[] } | null)?.data ?? []) as EntitySummary[];
      },
    };
    return {
      // `role: "admin"` because the only limit that exists in this mode is what
      // Ledger will accept from the configured key. Claiming anything narrower
      // here would hide controls that would in fact work.
      connection: {
        _id: SOLO_CONNECTION_ID as unknown as Id<"connections">,
        name: "Ledger",
        baseUrl: "",
        role: "admin",
        entityIds: null,
      },
      connections: undefined,
      entityId,
      transport,
    };
  }, [entityId]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Many people, many ledgers. */
function AccountsProvider({
  connectionId,
  entityId,
  children,
}: {
  connectionId: Id<"connections"> | null;
  entityId: string | null;
  children: ReactNode;
}) {
  const connections = useQuery(api.connections.mine, {});
  const requestAction = useAction(api.ledger.request);
  const entitiesAction = useAction(api.ledger.entities);
  const previous = useRef<Id<"connections"> | null>(null);

  useEffect(() => {
    if (previous.current && previous.current !== connectionId) clearLedgerCache();
    previous.current = connectionId;
  }, [connectionId]);

  const value = useMemo<LedgerContext>(() => {
    const list = connections as ConnectionInfo[] | undefined;
    const connection = list?.find((c) => c._id === connectionId) ?? null;
    const transport: Transport | null = connection
      ? {
          request: (path, method, body) =>
            requestAction({ connectionId: connection._id, path, method, body }),
          listEntities: () => entitiesAction({ connectionId: connection._id }),
        }
      : null;
    return { connections: list, connection, entityId, transport };
  }, [connections, connectionId, entityId, requestAction, entitiesAction]);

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
  const { connection, transport } = useContext(Ctx);

  const key = connection && path ? `${connection._id}${path}` : null;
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

  const reload = useCallback(() => {
    if (key) CACHE.delete(key);
    setNonce((n) => n + 1);
  }, [key]);

  return { data, error, loading, reload };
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
  const { connection, transport } = useContext(Ctx);
  const key = connection ? `entities:${connection._id}` : null;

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
