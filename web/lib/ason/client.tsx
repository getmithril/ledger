"use client";

// Reading and writing the payroll engine, from a component.
//
// `useAson("/api/tenants/{tenant}/payrolls/{payroll}/payrunperiods")` and you
// have the periods. The braces are not a template this file fills in — they go
// to the server as they are written, and `app/api/ason` substitutes the tenant
// and payroll from the stored connection. A screen therefore never holds an
// Ason id, which is what keeps "which payroll are these books about" a fact
// about the CREDENTIAL rather than something twelve components pass around.
//
// The path is Ason's own, spelt as their reference spells it. That is a
// deliberate difference from `useLedger`, which speaks this product's API: this
// hook is a window onto somebody else's, and dressing their endpoints up in our
// vocabulary would make the screens harder to check against their docs, not
// easier.
//
// THE SHAPE IS `LedgerResult`, so `<Loaded>` and `<ApiError>` work over Ason
// exactly as they do over the books — including the case that matters most
// here, which is a failed refresh over rows that are still on screen. And the
// errors really are renderable: `lib/ason/server.ts` turns their problem
// details into `code`, `message`, `hint` on the way through.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  LedgerError,
  useEntityId,
  useLedger,
  useOrganization,
  type LedgerResult,
} from "@/lib/ledger/client";
import { api } from "@/lib/ledger/paths";
import type { ApiErrorBody } from "@/lib/ledger/types";
import type { AsonCredentialRow } from "./types";

export type AsonQuery = Record<string, string | number | boolean | string[] | undefined>;

/**
 * Is payroll connected, and to what?
 *
 * Read from Ledger's credential list, which any reader may see — the row says a
 * token exists and what it is for, never what it is. So a screen can draw
 * "Muster AG · Payroll 2026" for everybody, and only an act that needs the
 * token itself runs into the permission that guards it.
 *
 * `connected` is deliberately three-valued through `undefined`: the answer is
 * not known while the credential list is still in flight, and a screen that
 * treated "not yet" as "not connected" would flash a Connect Ason banner at
 * somebody whose payroll is perfectly well connected.
 */
export function useAsonConnection(): {
  connected: boolean | undefined;
  credential: AsonCredentialRow | undefined;
  tenantName: string | undefined;
  payrollName: string | undefined;
  /** True when a token is held but no payroll has been chosen on it — the
   *  half-finished state, which reads to the engine as "not connected" and to
   *  a person as "connected", and must not be shown as either. */
  incomplete: boolean;
  loading: boolean;
  reload: () => void;
} {
  const entityId = useEntityId();
  const result = useLedger<{ data: AsonCredentialRow[] }>(
    entityId ? api(entityId, "/credentials?provider=ason") : null,
  );
  const credential = result.data?.data?.[0];
  const metadata = credential?.metadata;

  return {
    connected: result.data ? Boolean(credential) : undefined,
    credential,
    tenantName: metadata?.tenant_name,
    payrollName: metadata?.payroll_name,
    incomplete: Boolean(credential) && !metadata?.payroll_id,
    loading: result.loading,
    reload: result.reload,
  };
}

/** Module-level, and dropped when the tab closes. Same bargain as the ledger
 *  cache: coming back to the period list renders the rows you were just looking
 *  at and refreshes behind them, rather than blanking to a skeleton. Payroll
 *  figures move when somebody recalculates, so every read still refetches. */
const CACHE = new Map<string, unknown>();

function cacheKey(entityId: string, path: string, query?: AsonQuery): string {
  const rendered = query
    ? Object.entries(query)
        .filter(([, v]) => v !== undefined && v !== "")
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}=${String(v)}`)
        .join("&")
    : "";
  return `${entityId}${path}${rendered ? `?${rendered}` : ""}`;
}

async function post(url: string, payload: unknown): Promise<{ status: number; body: unknown }> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { status: response.status, body };
}

function errorOf(status: number, body: unknown): ApiErrorBody {
  const found = (body as { error?: ApiErrorBody } | null)?.error;
  return found ?? { code: "unexpected", message: `The payroll engine answered HTTP ${status}.` };
}

/**
 * Read one Ason path.
 *
 * `null` fetches nothing — the supported way for a screen to say "not yet",
 * used while the entity is resolving and while payroll is unconnected.
 */
export function useAson<T>(path: string | null, query?: AsonQuery): LedgerResult<T> {
  const organization = useOrganization();
  const entityId = useEntityId();

  // Serialized, so an object literal written inline in a component does not
  // re-run the effect on every render.
  const rendered = query ? JSON.stringify(query) : "";
  const key = entityId && path ? cacheKey(entityId, path, query) : null;
  const cached = key ? (CACHE.get(key) as T | undefined) : undefined;

  const [data, setData] = useState<T | undefined>(cached);
  const [error, setError] = useState<ApiErrorBody | undefined>(undefined);
  const [loading, setLoading] = useState(!cached && Boolean(key));
  const [nonce, setNonce] = useState(0);
  const latest = useRef<string | null>(null);

  useEffect(() => {
    if (!key || !path || !entityId) {
      setData(undefined);
      setError(undefined);
      setLoading(false);
      return;
    }

    latest.current = key;
    const hit = CACHE.get(key) as T | undefined;
    if (hit !== undefined) {
      setData(hit);
      setError(undefined);
      setLoading(false);
    } else {
      setData(undefined);
      setError(undefined);
      setLoading(true);
    }

    let cancelled = false;
    void (async () => {
      const { status, body } = await post("/api/ason", {
        organizationId: organization?.id,
        entityId,
        path,
        method: "GET",
        query: rendered ? (JSON.parse(rendered) as AsonQuery) : undefined,
      }).catch(() => ({ status: 0, body: null }));

      if (cancelled || latest.current !== key) return;

      if (status >= 200 && status < 300) {
        CACHE.set(key, body);
        setData(body as T);
        setError(undefined);
      } else if (status === 0) {
        setError({ code: "unavailable", message: "Couldn't reach this app's server." });
      } else {
        // The stale rows stay on screen underneath, as they do everywhere else.
        setError(errorOf(status, body));
      }
      setLoading(false);
    })();

    return () => {
      cancelled = true;
    };
  }, [key, path, entityId, organization?.id, rendered, nonce]);

  // The cached value is deliberately NOT dropped. Reload is what runs after a
  // write — close a period, submit a case — and dropping it would blank the
  // table the person is looking at back to a skeleton to fetch figures that are
  // mostly the same. It refetches over what is there instead.
  const reload = useCallback(() => setNonce((n) => n + 1), []);

  return { data, error, loading, reload };
}

/**
 * Write one Ason path, and throw if it did not take.
 *
 * The counterpart to `useAson`, and the counterpart to `useLedgerWrite` — it
 * throws the SAME `LedgerError`, so a screen that writes to both the books and
 * the payroll engine has one catch and one error banner rather than two.
 *
 * Nothing is invalidated here. The caller knows which read its write moved:
 * closing a period reloads the periods, a case change reloads that person.
 */
export function useAsonWrite(): (
  path: string,
  method: string,
  body?: unknown,
  query?: AsonQuery,
) => Promise<unknown> {
  const organization = useOrganization();
  const entityId = useEntityId();

  return useCallback(
    async (path, method, body, query) => {
      if (!entityId) {
        throw new LedgerError({ code: "unavailable", message: "No books are open." });
      }
      const { status, body: answer } = await post("/api/ason", {
        organizationId: organization?.id,
        entityId,
        path,
        method,
        body,
        query,
      }).catch(() => ({ status: 0, body: null }));

      if (status >= 200 && status < 300) {
        // Their write endpoints answer with the record they changed, and every
        // caller wants it — a case change carries the validation issues, a
        // payout carries the pain file.
        return answer;
      }
      if (status === 0) {
        throw new LedgerError({ code: "unavailable", message: "Couldn't reach this app's server." });
      }
      throw new LedgerError(errorOf(status, answer));
    },
    [entityId, organization?.id],
  );
}

/**
 * Read one Ason path, when the reading is an ACT rather than a render.
 *
 * `useAson` covers the ordinary case — a screen shows what a path says. This is
 * for the ones where fetching is the thing the button does: downloading a
 * payslip pulls a document nobody wants held in memory until they ask for it,
 * and a hook cannot be called from an onClick.
 */
export function useAsonFetch(): (path: string, query?: AsonQuery) => Promise<unknown> {
  const write = useAsonWrite();
  return useCallback((path, query) => write(path, "GET", undefined, query), [write]);
}

/** What one sync did. The connector's own report, as `connectors/ason/sync.mjs`
 *  builds it — the screens show it verbatim rather than summarising it, because
 *  "3 posted, 1 refused because a wage type is unmapped" is the answer. */
export type SyncReport = {
  tenant: { id: string; identifier?: string } | null;
  payroll: { id: string; name?: string } | null;
  employees: { seen: number; blocked: number };
  wageTypes: { mapped: number; unmapped: { code: string; name?: string }[] };
  periods: string[];
  posted: { period: string; run: string; gross: number; net: number; total_cost: number; headcount: number }[];
  skipped: { period: string; reason: string }[];
  failed: { period: string; error: string }[];
  log: string[];
};

/**
 * Run the connector: refresh the people, or import one month.
 *
 * Both go through `app/api/ason/sync`, which is the only place in this app that
 * writes to the books on payroll's behalf — and it does it by running the same
 * connector a cron would, so a month imported from a screen and a month
 * imported at 3am are the same record.
 */
export function useAsonSync(): (options?: {
  period?: string;
  employeesOnly?: boolean;
  dryRun?: boolean;
}) => Promise<SyncReport> {
  const organization = useOrganization();
  const entityId = useEntityId();

  return useCallback(
    async (options = {}) => {
      if (!entityId) {
        throw new LedgerError({ code: "unavailable", message: "No books are open." });
      }
      const { status, body } = await post("/api/ason/sync", {
        organizationId: organization?.id,
        entityId,
        ...options,
      }).catch(() => ({ status: 0, body: null }));

      if (status >= 200 && status < 300) return body as SyncReport;
      if (status === 0) {
        throw new LedgerError({ code: "unavailable", message: "Couldn't reach this app's server." });
      }
      throw new LedgerError(errorOf(status, body));
    },
    [entityId, organization?.id],
  );
}

/**
 * Check a token that has not been stored yet, and read what it can see.
 *
 * Only the connect screen uses this, and it is the one place a payroll token
 * exists in the browser at all — for the few seconds between being pasted and
 * being posted to Ledger's credentials table.
 */
export function useAsonProbe(): (
  token: string,
  options?: { baseUrl?: string; path?: string },
) => Promise<{ ok: boolean; items?: unknown[]; error?: string }> {
  return useCallback(async (token, options = {}) => {
    const response = await post("/api/ason/connect", {
      token,
      baseUrl: options.baseUrl,
      path: options.path,
    }).catch(() => ({ status: 0, body: null }));

    if (response.status === 0) return { ok: false, error: "Couldn't reach this app's server." };
    const body = response.body as { ok?: boolean; items?: unknown[]; error?: string } | null;
    if (!body) return { ok: false, error: "That answer wasn't JSON." };
    return { ok: Boolean(body.ok), items: body.items, error: body.error };
  }, []);
}

export type { AsonCredentialRow };
