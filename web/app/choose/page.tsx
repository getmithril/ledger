"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useAction, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { EntityAvatar, LedgerMark } from "@/components/LedgerMark";
import { SoloExposureBanner } from "@/components/SoloExposureBanner";
import { CONNECT, href } from "@/lib/ledger/paths";
import { errorMessage } from "@/lib/ledger/errors";
import { SOLO, SOLO_CONNECTION_ID } from "@/lib/ledger/mode";

type EntityRow = { id: string; name: string; jurisdiction: string; functional_currency: string };

/**
 * Which set of books.
 *
 * Shown when there is a real choice to make and skipped when there is not — one
 * entity redirects straight through, because a list of one is a click that
 * teaches nothing. That is also why the entities are fetched here rather than
 * on a later screen: you cannot know whether there is a choice without asking.
 */
export default function ChoosePage() {
  return (
    <Suspense fallback={<Frame>{null}</Frame>}>
      {SOLO ? <SoloChooser /> : <AccountsChooser />}
    </Suspense>
  );
}

// ---------------------------------------------------------------- solo mode

function SoloChooser() {
  const router = useRouter();
  const [rows, setRows] = useState<EntityRow[] | undefined>(undefined);
  const [failure, setFailure] = useState<string | null>(null);

  // Fetched straight from the route handler rather than through
  // `useEntities()`, because this screen sits OUTSIDE `LedgerProvider` — it is
  // what decides which entity the provider will be given.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/ledger", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: "/v1/entities?limit=500" }),
        });
        const body = (await response.json().catch(() => null)) as
          | { data?: EntityRow[]; error?: { message?: string; hint?: string } }
          | null;
        if (cancelled) return;
        if (!response.ok) {
          setFailure(
            [body?.error?.message, body?.error?.hint].filter(Boolean).join(" ") ||
              `The ledger answered HTTP ${response.status}.`,
          );
          setRows([]);
          return;
        }
        setRows(body?.data ?? []);
      } catch (thrown) {
        if (cancelled) return;
        setFailure(errorMessage(thrown, "Couldn't reach the ledger."));
        setRows([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (rows?.length === 1) {
      router.replace(href({ connectionId: SOLO_CONNECTION_ID, entityId: rows[0].id }));
    }
  }, [rows, router]);

  if (rows === undefined) return <Frame>{null}</Frame>;

  return (
    <Frame title="Choose a company" blurb="Everything after this is about one set of books.">
      <SoloExposureBanner />
      {failure ? (
        <p className="surface px-4 py-3.5 m-0 text-[13px] text-[var(--red)]">{failure}</p>
      ) : rows.length === 0 ? (
        <EmptyOrganization />
      ) : (
        <EntityList connectionId={SOLO_CONNECTION_ID} rows={rows} />
      )}
    </Frame>
  );
}

// ------------------------------------------------------------ accounts mode

function AccountsChooser() {
  const router = useRouter();
  const preselected = useSearchParams().get("c");
  const connections = useQuery(api.connections.mine, {});
  const fetchEntities = useAction(api.ledger.entities);

  const [entitiesBy, setEntitiesBy] = useState<Record<string, EntityRow[]>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [asked, setAsked] = useState(false);

  // Ask every connection at once rather than one at a time. A firm with a
  // production and a staging deployment waits for the slower of the two, not
  // for the sum — and the whole page is a single decision, so a half-populated
  // list would be a worse thing to show than a moment of nothing.
  useEffect(() => {
    if (!connections || connections.length === 0) return;
    let cancelled = false;
    void (async () => {
      const results = await Promise.all(
        connections.map(async (c) => {
          try {
            return [c._id, await fetchEntities({ connectionId: c._id }), null] as const;
          } catch (thrown) {
            return [c._id, [] as EntityRow[], errorMessage(thrown, "Couldn't reach this ledger.")] as const;
          }
        }),
      );
      if (cancelled) return;
      setEntitiesBy(Object.fromEntries(results.map(([id, rows]) => [id, rows])));
      setErrors(
        Object.fromEntries(results.filter(([, , e]) => e).map(([id, , e]) => [id, e as string])),
      );
      setAsked(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [connections, fetchEntities]);

  // Exactly one place to go ⇒ go there. Checked only once everything has been
  // asked for, so a fast first connection cannot trigger the redirect while a
  // second is still answering.
  useEffect(() => {
    if (!asked || !connections) return;
    const all = connections.flatMap((c) =>
      (entitiesBy[c._id] ?? []).map((e) => ({ connectionId: c._id, entityId: e.id })),
    );
    if (all.length === 1) router.replace(href(all[0]));
  }, [asked, connections, entitiesBy, router]);

  if (connections === undefined) return <Frame>{null}</Frame>;

  if (connections.length === 0) {
    // Belt and braces: `/` sends people here only when they have one, but a
    // bookmark or a removed membership can land somebody on this page with
    // nothing to choose from, and a blank screen is not an answer.
    return (
      <Frame title="No ledger yet" blurb="Connect one to get started.">
        <Link
          href={CONNECT}
          className="btn-primary inline-flex items-center h-9 px-4 rounded-lg text-[13.5px] font-medium no-underline"
        >
          Connect a ledger
        </Link>
      </Frame>
    );
  }

  const ordered = preselected
    ? [...connections].sort((a, b) => (a._id === preselected ? -1 : b._id === preselected ? 1 : 0))
    : connections;

  return (
    <Frame title="Choose a company" blurb="Everything after this is about one set of books.">
      <div className="flex flex-col gap-5">
        {ordered.map((connection) => {
          const rows = entitiesBy[connection._id];
          const failure = errors[connection._id];
          return (
            <section key={connection._id}>
              <div className="flex items-baseline justify-between gap-3 mb-2">
                <span className="eyebrow">{connection.name}</span>
                <span className="text-[11px] text-[var(--steel)] truncate">
                  {connection.baseUrl.replace(/^https?:\/\//, "")}
                </span>
              </div>

              {failure ? (
                <p className="surface px-4 py-3 m-0 text-[13px] text-[var(--red)]">{failure}</p>
              ) : rows === undefined ? (
                <div className="surface px-4 py-3.5" aria-hidden>
                  <span className="block h-[10px] w-[160px] rounded-full bg-[rgba(var(--ink-rgb),0.08)] animate-pulse" />
                </div>
              ) : rows.length === 0 ? (
                <EmptyOrganization />
              ) : (
                <EntityList connectionId={connection._id} rows={rows} />
              )}
            </section>
          );
        })}

        <Link
          href={CONNECT}
          className="link text-[13px] font-medium underline underline-offset-2 self-start"
        >
          Connect another ledger
        </Link>
      </div>
    </Frame>
  );
}

// ----------------------------------------------------------------- shared

function EntityList({ connectionId, rows }: { connectionId: string; rows: EntityRow[] }) {
  return (
    <div className="surface overflow-hidden">
      {rows.map((entity, i) => (
        <Link
          key={entity.id}
          href={href({ connectionId, entityId: entity.id })}
          className="list-row-enter flex items-center gap-3 px-4 py-3 no-underline text-[var(--ink)] border-t border-[var(--rule)] first:border-t-0 transition-colors duration-150 hover:bg-[rgba(var(--ink-rgb),0.025)]"
          style={{ ["--row-i" as string]: i }}
        >
          <EntityAvatar name={entity.name} id={entity.id} size={30} />
          <span className="min-w-0 flex-1">
            <span className="block text-[14px] font-medium truncate">{entity.name}</span>
            <span className="block subtle truncate">
              {entity.jurisdiction} · {entity.functional_currency}
            </span>
          </span>
        </Link>
      ))}
    </div>
  );
}

/**
 * An organization with no books in it.
 *
 * Says WHY rather than only what, because the commonest way to land here is
 * having opened a fresh organization on a deployment that is full of other
 * people's — an organization is Ledger's tenant boundary, and nothing on screen
 * would otherwise suggest that the entities you know exist are simply somewhere
 * this key cannot see.
 */
function EmptyOrganization() {
  return (
    <div className="surface px-4 py-3.5">
      <p className="m-0 text-[13.5px]">No entities in this organization yet.</p>
      <p className="subtle m-0 mt-1">
        Open a set of books with <code className="text-[12px]">POST /v1/entities</code>, or point an
        agent at it. If you expected to see books that already exist on this deployment, they
        belong to a different organization — you need that organization&rsquo;s API key, not a
        newly created one.
      </p>
    </div>
  );
}

function Frame({
  title,
  blurb,
  children,
}: {
  title?: string;
  blurb?: string;
  children: React.ReactNode;
}) {
  return (
    <main className="ledger-ground min-h-screen px-6 py-14">
      <div className="mx-auto w-full max-w-[520px]">
        <div className="flex flex-col items-center text-center mb-8">
          <LedgerMark size={40} />
          {title && (
            <h1 className="text-[22px] font-semibold tracking-[-0.02em] mt-3 mb-1">{title}</h1>
          )}
          {blurb && <p className="subtle m-0">{blurb}</p>}
        </div>
        {children}
      </div>
    </main>
  );
}
