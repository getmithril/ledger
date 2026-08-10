"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useAction, useQuery } from "convex/react";
import { api } from "@ledger/_generated/api";
import { EntityAvatar, LedgerMark } from "@/components/LedgerMark";
import { SoloExposureBanner } from "@/components/SoloExposureBanner";
import { NEW, href } from "@/lib/ledger/paths";
import { errorMessage } from "@/lib/ledger/errors";
import { SOLO, SOLO_ORGANIZATION_ID } from "@/lib/ledger/mode";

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
      router.replace(href({ organizationId: SOLO_ORGANIZATION_ID, entityId: rows[0].id }));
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
        <EntityList organizationId={SOLO_ORGANIZATION_ID} rows={rows} />
      )}
    </Frame>
  );
}

// ------------------------------------------------------------ accounts mode

function AccountsChooser() {
  const router = useRouter();
  const preselected = useSearchParams().get("c");
  const organizations = useQuery(api.organizations.mine, {});

  const [entitiesBy, setEntitiesBy] = useState<Record<string, EntityRow[]>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [asked, setAsked] = useState(false);

  // Ask every organization at once rather than one at a time. Somebody who
  // keeps books for two firms waits for the slower of the two, not for the sum
  // — and the whole page is a single decision, so a half-populated list would
  // be a worse thing to show than a moment of nothing.
  useEffect(() => {
    if (!organizations || organizations.length === 0) return;
    let cancelled = false;
    void (async () => {
      const results = await Promise.all(
        organizations.map(async (o) => {
          try {
            const response = await fetch("/api/ledger", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ organizationId: o.id, path: "/v1/entities?limit=500" }),
            });
            const body = (await response.json().catch(() => null)) as
              | { data?: EntityRow[]; error?: { message?: string } }
              | null;
            if (!response.ok) {
              return [o.id, [] as EntityRow[], body?.error?.message ?? "Couldn't reach this ledger."] as const;
            }
            return [o.id, (body?.data ?? []) as EntityRow[], null] as const;
          } catch (thrown) {
            return [o.id, [] as EntityRow[], errorMessage(thrown, "Couldn't reach this ledger.")] as const;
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
  }, [organizations]);

  // Exactly one place to go ⇒ go there. Checked only once everything has been
  // asked for, so a fast first connection cannot trigger the redirect while a
  // second is still answering.
  useEffect(() => {
    if (!asked || !organizations) return;
    const all = organizations.flatMap((o) =>
      (entitiesBy[o.id] ?? []).map((e) => ({ organizationId: o.id, entityId: e.id })),
    );
    if (all.length === 1) router.replace(href(all[0]));
  }, [asked, organizations, entitiesBy, router]);

  if (organizations === undefined) return <Frame>{null}</Frame>;

  if (organizations.length === 0) {
    // Belt and braces: `/` sends people here only when they have one, but a
    // bookmark or a removed membership can land somebody on this page with
    // nothing to choose from, and a blank screen is not an answer.
    return (
      <Frame title="No books yet" blurb="One set of books is one company.">
        <Link
          href={`${NEW}?first=1`}
          className="btn-primary inline-flex items-center h-9 px-4 rounded-lg text-[13.5px] font-medium no-underline"
        >
          Open your books
        </Link>
      </Frame>
    );
  }

  const ordered = preselected
    ? [...organizations].sort((a, b) => (a.id === preselected ? -1 : b.id === preselected ? 1 : 0))
    : organizations;

  return (
    <Frame title="Choose a company" blurb="Everything after this is about one set of books.">
      <div className="flex flex-col gap-5">
        {ordered.map((organization) => {
          const rows = entitiesBy[organization.id];
          const failure = errors[organization.id];
          return (
            <section key={organization.id}>
              {/* The organization, named, ONLY when there is more than one to
                  tell apart — which happens when somebody has been invited into
                  a second one, and not otherwise. Everyone has an organization;
                  almost nobody needs to think about theirs, and a heading over
                  a list of one is a concept introduced for no reason. The
                  deployment behind it is never shown at all: there is one, this
                  app knows where it is, and the address was only ever a fact
                  about the old connect screen. */}
              {ordered.length > 1 && (
                <div className="mb-2">
                  <span className="eyebrow">{organization.name}</span>
                </div>
              )}

              {failure ? (
                <p className="surface px-4 py-3 m-0 text-[13px] text-[var(--red)]">{failure}</p>
              ) : rows === undefined ? (
                <div className="surface px-4 py-3.5" aria-hidden>
                  <span className="block h-[10px] w-[160px] rounded-full bg-[rgba(var(--ink-rgb),0.08)] animate-pulse" />
                </div>
              ) : rows.length === 0 ? (
                <EmptyOrganization />
              ) : (
                <EntityList organizationId={organization.id} rows={rows} />
              )}
            </section>
          );
        })}

        <Link
          href={NEW}
          className="link text-[13px] font-medium underline underline-offset-2 self-start"
        >
          Add a company
        </Link>
      </div>
    </Frame>
  );
}

// ----------------------------------------------------------------- shared

function EntityList({ organizationId, rows }: { organizationId: string; rows: EntityRow[] }) {
  return (
    <div className="surface overflow-hidden">
      {rows.map((entity, i) => (
        <Link
          key={entity.id}
          href={href({ organizationId, entityId: entity.id })}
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
 * No books yet.
 *
 * An offer rather than an instruction. An earlier cut of this named the API
 * call to make — true, and useless to the person it was shown to, who had just
 * signed up and had no terminal open. The API is still there for the agent;
 * this is the screen a person is on.
 */
function EmptyOrganization() {
  return (
    <div className="surface px-4 py-3.5">
      <p className="m-0 text-[13.5px]">No books here yet.</p>
      <p className="subtle m-0 mt-1 mb-3">
        A set of books is one company: one country, one currency, one chart of accounts. An agent
        can open one with <code className="text-[12px]">POST /v1/entities</code>; so can you.
      </p>
      <Link
        href={`${NEW}?first=1`}
        className="btn-primary inline-flex items-center h-8 px-3.5 rounded-lg text-[13px] font-medium no-underline"
      >
        Open a set of books
      </Link>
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
