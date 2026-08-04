// Addresses, in one place.
//
// Every screen lives under `/l/<connectionId>/<entityId>/…`, and both ids are in
// the URL rather than in a cookie or a store on purpose: a bookkeeper works two
// companies at once in two tabs, and a "current entity" held anywhere but the
// address makes the second tab silently change what the first one is showing.
// It also makes every link in this app shareable and every page reloadable.
//
// `href()` is the only thing that knows the shape. A page that builds a path by
// template literal is a page that breaks the day the shape changes.

import type { Id } from "@/convex/_generated/dataModel";

export type Scope = { connectionId: Id<"connections"> | string; entityId: string };

/** An app address inside one entity's books. `to` is a leaf like "/invoices". */
export function href(scope: Scope, to = ""): string {
  return `/l/${scope.connectionId}/${scope.entityId}${to}`;
}

/** The API path for one entity's sub-resource. The mirror of `href`, for
 *  `useLedger` — so a page states its route once and derives both. */
export function api(entityId: string, to = ""): string {
  return `/v1/entities/${entityId}${to}`;
}

export const SIGN_IN = "/signin";
export const CONNECT = "/connect";
export const CHOOSE = "/choose";
export const joinHref = (code: string) => `/join/${code}`;
