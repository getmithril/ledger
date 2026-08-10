"use client";

/**
 * Open a set of books.
 *
 * THE ONLY SETUP SCREEN THERE IS. Signing in is an email and a password; this
 * is everything after it, and there is nothing between the two — no deployment
 * to choose, no API key to find, no organization to name. Whoever runs this app
 * runs the Ledger behind it (`convex/ledger.ts:provision`), so the first time
 * somebody arrives here their organization is opened for them, invisibly, and
 * the only question they are asked is the one they can answer: what is the
 * company called, and where is it.
 *
 * TWO STEPS, AND THE SECOND ONE IS OPTIONAL:
 *
 *   1. The company. For a Swiss company this is a REGISTER LOOKUP rather than a
 *      form — a name is enough to fetch the UID, the canton and the registered
 *      address from Zefix (`lib/ledger/zefix.ts`), which is three fields nobody
 *      has to transcribe and one of them (canton) most founders would guess
 *      wrong. Everything it fills stays editable.
 *   2. bexio, if they have it. The books being opened here are almost never the
 *      company's first: the history is in bexio, and an agent can read it — but
 *      only if the token is somewhere the agent can reach. It goes into
 *      Ledger's own credentials table, against this entity, where reading it
 *      needs an admin key and every read is audited.
 *
 * Step 2 comes AFTER the entity exists, deliberately. It is the step most
 * likely to fail — a mistyped token, bexio down — and failing it must not cost
 * somebody the books they just opened. Once step 1 is done the books are real;
 * everything after is recoverable in place, and skippable.
 *
 * The same screen adds a second company later, in both modes. That is why it
 * asks nothing about accounts: solo mode reaches Ledger through the route
 * handler that holds its key, accounts mode through `provision`, and everything
 * above those two functions is one component.
 *
 * WHAT IS SET HERE CANNOT BE UNSET. Jurisdiction, functional currency and
 * fiscal year end are fixed at creation — the chart of accounts and the tax
 * codes are seeded from the first, and every figure the books will ever report
 * is denominated in the second. `PATCH /v1/entities/{id}` will change a name, a
 * canton or an address; it will not change those three.
 */

import { Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import { api } from "@ledger/_generated/api";
import { LedgerMark } from "@/components/LedgerMark";
import { clearLedgerCache } from "@/lib/ledger/client";
import { errorMessage } from "@/lib/ledger/errors";
import { CHOOSE, href } from "@/lib/ledger/paths";
import { SOLO, SOLO_ORGANIZATION_ID } from "@/lib/ledger/mode";
import type { ZefixDetail, ZefixHit } from "@/lib/ledger/zefix";

type Jurisdiction = {
  code: string;
  name: string;
  default_currency: string;
  tax_label: string;
};

/** What the form collects. Blank optional fields are DROPPED rather than sent
 *  empty, so Ledger applies the jurisdiction's own default and this app never
 *  has to know what that is. */
type Draft = {
  name: string;
  jurisdiction: string;
  functionalCurrency?: string;
  fiscalYearEnd?: string;
  legalName?: string;
  subdivision?: string;
  taxId?: string;
  address?: { line1?: string; postalCode?: string; city?: string; country?: string };
};

type Opened = { organizationId: string; entityId: string };

/** The two backends, behind one shape — the same split as
 *  `lib/ledger/client.tsx`, which this page cannot use because it runs before
 *  there is an entity for `LedgerProvider` to be given. */
type Backend = {
  jurisdictions: Jurisdiction[] | undefined;
  open: (draft: Draft) => Promise<Opened>;
  storeCredential: (opened: Opened, body: unknown) => Promise<void>;
};

export default function NewBooksPage() {
  return (
    <Suspense fallback={<Frame>{null}</Frame>}>
      {SOLO ? <SoloNew /> : <AccountsNew />}
    </Suspense>
  );
}

// ---------------------------------------------------------------- solo mode

/** One key, no accounts: every call goes through the route handler that holds
 *  it (`app/api/ledger/route.ts`). There is no organization to open — the key
 *  already is one — so this creates the entity and nothing else. */
function SoloNew() {
  const [jurisdictions, setJurisdictions] = useState<Jurisdiction[] | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const response = await proxy(null, "/v1/jurisdictions").catch(() => ({ body: null }));
      const rows = ((response.body as { data?: Jurisdiction[] } | null)?.data ?? []) as Jurisdiction[];
      if (!cancelled) setJurisdictions(rows);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <Flow
      backend={{
        jurisdictions,
        async open(draft) {
          const body = (await proxy(null, "/v1/entities", "POST", entityBody(draft))).body as
            | { id?: string; error?: { message?: string; hint?: string } }
            | null;
          // `.id` at the top level, not `.entity.id` — the shape of that mistake
          // is an `entity_not_found` naming an id of "null" on the next screen.
          if (!body?.id) throw new Error(apiError(body, "The ledger didn't return an entity."));
          return { organizationId: SOLO_ORGANIZATION_ID, entityId: body.id };
        },
        async storeCredential(opened, credential) {
          const body = (
            await proxy(null, `/v1/entities/${opened.entityId}/credentials`, "POST", credential)
          ).body as { id?: string; error?: { message?: string; hint?: string } } | null;
          if (!body?.id) throw new Error(apiError(body, "The ledger didn't store the token."));
        },
      }}
    />
  );
}


function apiError(body: unknown, fallback: string): string {
  const error = (body as { error?: { message?: string; hint?: string } } | null)?.error;
  return [error?.message, error?.hint].filter(Boolean).join(" ") || fallback;
}

// ------------------------------------------------------------ accounts mode

/** Two steps rather than one: the organization through a session-authenticated
 *  mutation, then the books over `/v1` with a key minted for the person who
 *  just became its owner. It used to be a single Convex action because that
 *  action held an admin key and did both on the caller's behalf; there is no
 *  such key any more, and a member who owns the organization can open its books
 *  themselves. The credential goes the same way afterwards — storing one needs
 *  `credentials.manage`, which an owner holds. */
function AccountsNew() {
  const provision = useMutation(api.organizations.provision);
  const organizations = useQuery(api.organizations.mine, {});
  const [jurisdictions, setJurisdictions] = useState<Jurisdiction[] | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      // No organization named: the proxy sends this with no key at all, which
      // is right — the jurisdiction packs are public, and this form runs before
      // there is an organization to belong to.
      const response = await proxy(null, "/v1/jurisdictions");
      const rows = ((response.body as { data?: Jurisdiction[] } | null)?.data ?? []) as Jurisdiction[];
      if (!cancelled) setJurisdictions(rows);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <Flow
      canGoBack={(organizations?.length ?? 0) > 0}
      backend={{
        jurisdictions,
        async open(draft) {
          const organization = await provision({ name: draft.name });
          const response = await proxy(organization.id, "/v1/entities", "POST", entityBody(draft));
          if (response.status < 200 || response.status >= 300) {
            throw new Error(apiError(response.body, "The ledger didn't open those books."));
          }
          const entity = response.body as { id?: string } | null;
          if (!entity?.id) throw new Error("The ledger opened the books but returned no id.");
          return { organizationId: organization.id, entityId: entity.id };
        },
        async storeCredential(opened, credential) {
          const response = await proxy(
            opened.organizationId,
            `/v1/entities/${opened.entityId}/credentials`,
            "POST",
            credential,
          );
          if (response.status < 200 || response.status >= 300) {
            throw new Error(apiError(response.body, "The ledger didn't store the token."));
          }
        },
      }}
    />
  );
}

/** The same handler `lib/ledger/client.tsx` posts to, called directly because
 *  this page runs before there is an entity for `LedgerProvider` to be given. */
async function proxy(organizationId: string | null, path: string, method?: string, body?: unknown) {
  const response = await fetch("/api/ledger", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ organizationId, path, method, body }),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

/** Draft → the `POST /v1/entities` body. One function, so the two modes cannot
 *  send different shapes for the same form. */
function entityBody(draft: Draft) {
  return {
    name: draft.name,
    jurisdiction: draft.jurisdiction,
    ...(draft.functionalCurrency ? { functional_currency: draft.functionalCurrency } : {}),
    ...(draft.fiscalYearEnd ? { fiscal_year_end: draft.fiscalYearEnd } : {}),
    ...(draft.legalName ? { legal_name: draft.legalName } : {}),
    ...(draft.subdivision ? { subdivision: draft.subdivision } : {}),
    ...(draft.taxId ? { tax_id: draft.taxId } : {}),
    ...(draft.address ? { address: draft.address } : {}),
  };
}

// -------------------------------------------------------------------- flow

function Flow({ backend, canGoBack = false }: { backend: Backend; canGoBack?: boolean }) {
  const router = useRouter();
  // `?first=1` is set by the two screens that send somebody here with nothing:
  // the landing redirect and an empty organization. It changes the words and
  // nothing else — a fetch to find out whether this is somebody's first company
  // would delay the whole form to pick a heading.
  const params = useSearchParams();
  const first = params.get("first") === "1";

  // Where to go instead of the books, for somebody who was sent here MIDWAY
  // THROUGH something else — today that is the OAuth consent screen, which
  // cannot offer an organization to a person who has none. Without this they
  // open their books, land in them, and have to start the connection again from
  // the client that sent them; the request is gone by then.
  //
  // A same-site PATH only. An absolute URL here would turn this page into an
  // open redirect that somebody arrives at holding a session.
  const nextParam = params.get("next");
  const next = nextParam?.startsWith("/") && !nextParam.startsWith("//") ? nextParam : null;

  const [opened, setOpened] = useState<Opened | null>(null);
  const [jurisdiction, setJurisdiction] = useState("");

  const enterBooks = useCallback(
    (target: Opened) => {
      // The entity list is cached per organization and the switcher reads it on
      // the very next render. Without this the new company is missing from its
      // own books until something else invalidates it.
      clearLedgerCache();
      router.replace(next ?? href(target));
    },
    [router, next],
  );

  if (opened) {
    return (
      <Frame title="One more thing" blurb="Where the numbers are today.">
        <BexioStep
          onStore={(credential) => backend.storeCredential(opened, credential)}
          onDone={() => enterBooks(opened)}
        />
      </Frame>
    );
  }

  return (
    <Frame
      title={first ? "Open your books" : "Add a company"}
      blurb={
        first
          ? "One set of books: one country, one currency, one chart of accounts."
          : "A second set of books, separate from the first in every report."
      }
    >
      <CompanyStep
        jurisdictions={backend.jurisdictions}
        jurisdiction={jurisdiction}
        onJurisdiction={setJurisdiction}
        onOpen={async (draft) => {
          const target = await backend.open(draft);
          // bexio is a Swiss product and the question only makes sense to a
          // company that might have one. Everybody else goes straight in.
          if (draft.jurisdiction === "CH") setOpened(target);
          else enterBooks(target);
        }}
      />
      {canGoBack && (
        <p className="text-center mt-4">
          <Link href={CHOOSE} className="link text-[13px] font-medium underline underline-offset-2">
            Back to your companies
          </Link>
        </p>
      )}
    </Frame>
  );
}

// ------------------------------------------------------------ step 1: company

function CompanyStep({
  jurisdictions,
  jurisdiction,
  onJurisdiction,
  onOpen,
}: {
  jurisdictions: Jurisdiction[] | undefined;
  jurisdiction: string;
  onJurisdiction: (code: string) => void;
  onOpen: (draft: Draft) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<ZefixDetail | null>(null);
  const [currency, setCurrency] = useState("");
  const [fiscalYearEnd, setFiscalYearEnd] = useState("");
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // First in the list, once the list arrives. A required select with nothing
  // chosen makes the commonest case a step, and the pack it lands on is stated
  // in the line underneath either way.
  useEffect(() => {
    if (!jurisdiction && jurisdictions?.length) onJurisdiction(jurisdictions[0].code);
  }, [jurisdiction, jurisdictions, onJurisdiction]);

  const pack = jurisdictions?.find((j) => j.code === jurisdiction);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await onOpen({
        name: name.trim(),
        jurisdiction,
        ...(currency.trim() ? { functionalCurrency: currency.trim().toUpperCase() } : {}),
        ...(fiscalYearEnd.trim() ? { fiscalYearEnd: fiscalYearEnd.trim() } : {}),
        // Only what the register said, and only while it is still on screen.
        ...(picked
          ? {
              legalName: picked.name,
              ...(picked.uid ? { taxId: picked.uid } : {}),
              ...(picked.canton ? { subdivision: picked.canton } : {}),
              ...(picked.address ? { address: picked.address } : {}),
            }
          : {}),
      });
      // No `setBusy(false)` on the way out: the next step is already rendering,
      // and re-enabling the button would invite a second company.
    } catch (thrown) {
      setError(errorMessage(thrown, "Couldn't open the books."));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="card p-5 flex flex-col gap-3.5">
      <label className="block">
        <span className="eyebrow">Country</span>
        <div className="mt-1.5">
          <select
            value={jurisdiction}
            onChange={(e) => {
              onJurisdiction(e.target.value);
              setPicked(null);
            }}
            required
            disabled={!jurisdictions?.length}
            className="w-full"
          >
            {jurisdictions === undefined ? (
              <option value="">Loading…</option>
            ) : jurisdictions.length === 0 ? (
              <option value="">Couldn&rsquo;t reach the ledger</option>
            ) : (
              jurisdictions.map((j) => (
                <option key={j.code} value={j.code}>
                  {j.name}
                </option>
              ))
            )}
          </select>
        </div>
        <span className="block subtle text-xs mt-1.5">
          {pack ? (
            <>
              {/* Phrased "… for {name}" rather than "{name}'s chart": half the
                  pack names end in an s, and "the Switzerland chart" reads like
                  a translation. The tax label is used as the register publishes
                  it — lowercasing turned "MWST / VAT" into "mwst / vat". */}
              Seeds the chart of accounts and {pack.tax_label} codes for {pack.name}, and keeps the
              books in {pack.default_currency}. Fixed once the books exist.
            </>
          ) : (
            <>Decides the chart of accounts, the tax codes and the currency. Fixed once the books exist.</>
          )}
        </span>
      </label>

      {jurisdiction === "CH" ? (
        <RegisterField
          name={name}
          onName={(value) => {
            setName(value);
            if (picked && value !== picked.name) setPicked(null);
          }}
          picked={picked}
          onPick={(detail) => {
            setPicked(detail);
            setName(detail.name);
          }}
          onClear={() => setPicked(null)}
        />
      ) : (
        <label className="block">
          <span className="eyebrow">Company name</span>
          <div className="field mt-1.5">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Acme Inc"
              required
              maxLength={200}
            />
          </div>
        </label>
      )}

      {more ? (
        <>
          <label className="block">
            <span className="eyebrow">Currency</span>
            <span className="block subtle text-xs mt-0.5 mb-1.5">
              Every report is denominated in it. Leave blank for{" "}
              {pack ? pack.default_currency : "the country's own"}.
            </span>
            <div className="field">
              <input
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                placeholder={pack?.default_currency ?? "CHF"}
                maxLength={3}
                spellCheck={false}
                autoCapitalize="characters"
                className="uppercase"
              />
            </div>
          </label>
          <label className="block">
            <span className="eyebrow">Fiscal year end</span>
            <span className="block subtle text-xs mt-0.5 mb-1.5">
              <code className="text-[11.5px]">MM-DD</code>. Leave blank for the country&rsquo;s
              usual — <code className="text-[11.5px]">12-31</code> in both.
            </span>
            <div className="field">
              <input
                value={fiscalYearEnd}
                onChange={(e) => setFiscalYearEnd(e.target.value)}
                placeholder="12-31"
                pattern="\d{2}-\d{2}"
                maxLength={5}
                spellCheck={false}
              />
            </div>
          </label>
        </>
      ) : (
        <button
          type="button"
          onClick={() => setMore(true)}
          className="link self-start bg-transparent border-none p-0 cursor-pointer text-[12.5px] font-medium underline underline-offset-2"
        >
          Currency or fiscal year end
        </button>
      )}

      {error && (
        <p role="alert" className="m-0 text-[13px] text-[var(--red)]">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={busy || !jurisdiction || !name.trim()}
        className="btn-primary h-9 rounded-lg text-[13.5px] font-medium border-none cursor-pointer disabled:opacity-50"
      >
        {busy ? "Opening…" : "Open the books"}
      </button>
    </form>
  );
}

// ------------------------------------------------------- the register lookup

/**
 * The company name field for a Swiss company, which is a search box.
 *
 * Typing is a register query; picking a hit fills the UID, the canton and the
 * registered address, none of which anybody should have to look up. Not picking
 * is fine and always available — a company founded last week is not in the
 * register yet, and the field is still just a name.
 */
function RegisterField({
  name,
  onName,
  picked,
  onPick,
  onClear,
}: {
  name: string;
  onName: (value: string) => void;
  picked: ZefixDetail | null;
  onPick: (detail: ZefixDetail) => void;
  onClear: () => void;
}) {
  const [hits, setHits] = useState<ZefixHit[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [open, setOpen] = useState(false);
  // Which query the rows on screen are FOR, so a slow answer to an earlier
  // keystroke cannot overwrite the current one.
  const latest = useRef("");

  useEffect(() => {
    const query = name.trim();
    latest.current = query;
    if (picked || query.length < 3) {
      setHits([]);
      setNote(null);
      return;
    }
    // Debounced: one request per pause, not per keystroke. The register is
    // somebody else's endpoint and this field is typed into by everyone who
    // signs up.
    setSearching(true);
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const response = await fetch(`/api/zefix?q=${encodeURIComponent(query)}`);
          const body = (await response.json()) as { hits?: ZefixHit[]; note?: string };
          if (latest.current !== query) return;
          setHits(body.hits ?? []);
          setNote(body.note ?? null);
          setOpen(true);
        } catch {
          if (latest.current === query) setNote("The commercial register couldn't be reached.");
        } finally {
          if (latest.current === query) setSearching(false);
        }
      })();
    }, 350);
    return () => {
      clearTimeout(timer);
      setSearching(false);
    };
  }, [name, picked]);

  async function pick(hit: ZefixHit) {
    setOpen(false);
    // The detail call is what carries the address and, for a few cantons, the
    // canton itself. If it fails, the hit alone is still worth keeping — a UID
    // and a name beat nothing.
    try {
      const response = await fetch(`/api/zefix?ehraid=${hit.ehraid}`);
      const body = (await response.json()) as { firm?: ZefixDetail | null };
      onPick(body.firm ?? { ...hit, address: null, purpose: null });
    } catch {
      onPick({ ...hit, address: null, purpose: null });
    }
  }

  return (
    <div className="block">
      <label className="block">
        <span className="eyebrow">Company name</span>
        <span className="block subtle text-xs mt-0.5 mb-1.5">
          Looked up in the commercial register — pick your entry and the UID, canton and address
          come with it. Not registered yet? Type the name and carry on.
        </span>
        <div className="field">
          <input
            value={name}
            onChange={(e) => onName(e.target.value)}
            onFocus={() => setOpen(true)}
            placeholder="Muster AG"
            required
            maxLength={200}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
      </label>

      {picked ? (
        <div className="surface px-3.5 py-3 mt-2">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="m-0 text-[13px] font-medium truncate">{picked.name}</p>
              <p className="subtle m-0 mt-0.5 text-[12px]">
                {[
                  picked.uid,
                  picked.canton,
                  picked.address
                    ? [picked.address.line1, [picked.address.postalCode, picked.address.city]
                        .filter(Boolean)
                        .join(" ")]
                        .filter(Boolean)
                        .join(", ")
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              {picked.legalFormLabel && (
                <p className="subtle m-0 mt-0.5 text-[11.5px]">{picked.legalFormLabel}</p>
              )}
            </div>
            {/* Clears the LINK to the register, not the name: somebody who
                picked the wrong Muster AG wants to keep typing, not start
                again. */}
            <button
              type="button"
              onClick={onClear}
              className="link shrink-0 bg-transparent border-none p-0 cursor-pointer text-[12px] font-medium underline underline-offset-2"
            >
              Not this one
            </button>
          </div>
        </div>
      ) : (
        open &&
        (hits.length > 0 || note) && (
          <div className="surface overflow-hidden mt-2">
            {note ? (
              <p className="subtle m-0 px-3.5 py-2.5 text-[12.5px]">
                {note} Carry on with the name as typed — the UID and canton can be added later.
              </p>
            ) : (
              hits.map((hit) => (
                <button
                  key={hit.ehraid}
                  type="button"
                  onClick={() => void pick(hit)}
                  className="w-full text-left bg-transparent border-none border-t border-[var(--rule)] first:border-t-0 px-3.5 py-2.5 cursor-pointer transition-colors duration-150 hover:bg-[rgba(var(--ink-rgb),0.03)]"
                >
                  <span className="block text-[13px] truncate">{hit.name}</span>
                  <span className="block subtle text-[11.5px] truncate">
                    {[hit.uid, hit.seat, hit.canton].filter(Boolean).join(" · ")}
                  </span>
                </button>
              ))
            )}
          </div>
        )
      )}
      {searching && !picked && (
        <p className="subtle m-0 mt-1.5 text-[11.5px]">Searching the register…</p>
      )}
    </div>
  );
}

// -------------------------------------------------------------- step 2: bexio

/**
 * Where the numbers are today.
 *
 * The token is verified against bexio before it is stored (`app/api/bexio`), so
 * a wrong one fails here — on a form, in front of the person who can fix it —
 * rather than inside an agent run weeks later. What comes back is the company
 * name on the instance, which is the one thing either side can check.
 *
 * SKIPPING IS A REAL ANSWER and the button says so. The books exist already;
 * this step is about making the first weeks easier for whatever agent picks
 * them up, and a company with no bexio has nothing to do here.
 */
function BexioStep({
  onStore,
  onDone,
}: {
  onStore: (credential: unknown) => Promise<void>;
  onDone: () => void;
}) {
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function connect(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const response = await fetch("/api/bexio", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: token.trim() }),
      });
      const verdict = (await response.json().catch(() => null)) as
        | { ok?: boolean; error?: string; company?: string | null; companyId?: string | null }
        | null;
      if (!verdict?.ok) {
        setError(verdict?.error ?? "Couldn't check that token with bexio.");
        setBusy(false);
        return;
      }

      await onStore({
        provider: "bexio",
        secret: token.trim(),
        name: verdict.company ? `bexio — ${verdict.company}` : "bexio",
        metadata: {
          ...(verdict.company ? { company: verdict.company } : {}),
          ...(verdict.companyId ? { company_id: verdict.companyId } : {}),
          verified_at: new Date().toISOString().slice(0, 10),
        },
      });
      onDone();
    } catch (thrown) {
      setError(errorMessage(thrown, "Couldn't store that token."));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={connect} className="card p-5 flex flex-col gap-3.5">
      <label className="block">
        <span className="eyebrow">bexio API token</span>
        <span className="block subtle text-xs mt-0.5 mb-1.5">
          If the company keeps its books in bexio, this is what lets an agent read what is already
          there — the chart of accounts, the open invoices, last year&rsquo;s figures — instead of
          asking for all of it again. In bexio: <strong>Settings → API</strong>.
        </span>
        <div className="field">
          <input
            value={token}
            onChange={(e) => setToken(e.target.value)}
            type="password"
            placeholder="eyJ0eXAi…"
            autoFocus
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
          />
        </div>
      </label>

      <p className="subtle m-0 -mt-1 text-[12px]">
        It is checked against bexio before it is kept, and stored on your ledger against this
        company — where reading it needs an admin key and every read is written to the audit log.
      </p>

      {error && (
        <p role="alert" className="m-0 text-[13px] text-[var(--red)]">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={busy || !token.trim()}
        className="btn-primary h-9 rounded-lg text-[13.5px] font-medium border-none cursor-pointer disabled:opacity-50"
      >
        {busy ? "Checking with bexio…" : "Connect bexio"}
      </button>
      <button
        type="button"
        onClick={onDone}
        disabled={busy}
        className="btn-ghost h-9 rounded-lg text-[13.5px] font-medium cursor-pointer disabled:opacity-50"
      >
        We don&rsquo;t use bexio
      </button>
    </form>
  );
}

// ------------------------------------------------------------------- frame

function Frame({
  title,
  blurb,
  children,
}: {
  title?: string;
  blurb?: string;
  children: ReactNode;
}) {
  return (
    <main className="ledger-ground min-h-screen px-6 py-14">
      <div className="mx-auto w-full max-w-[420px]">
        <div className="flex flex-col items-center text-center mb-7">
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
