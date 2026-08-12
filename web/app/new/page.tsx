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
 *      wrong. Everything it fills stays editable. It also asks the one date
 *      that shapes everything after it: WHEN THE MANDATE STARTS. Before that
 *      day the figures are somebody else's, and what crosses the line is an
 *      opening balance rather than something to post — which is the first thing
 *      an agent has to know and the last thing anybody thinks to write down.
 *   2. The handover. The books being opened here are almost never the company's
 *      first, so this step is one question in two shapes: where are the numbers
 *      today? For a bexio company it is a token, which goes into Ledger's own
 *      credentials table against this entity, where reading it needs an admin
 *      key and every read is audited. For everybody else it is FILES — the
 *      accounts, the statements, the open items — uploaded into the books as
 *      evidence, under a list of what we actually need.
 *
 * Step 2 comes AFTER the entity exists, deliberately. It is the step most
 * likely to fail — a mistyped token, bexio down, a 40MB scan — and failing it
 * must not cost somebody the books they just opened. Once step 1 is done the
 * books are real; everything after is recoverable in place, and skippable.
 *
 * AND THEN IT ASKS. The last thing this screen does is open an agent session
 * saying "onboard this company", carrying the files that were just uploaded and
 * naming the bexio connection that was just made. That is the whole reason the
 * two steps collect what they collect: everything on them is an answer the
 * agent would otherwise have to ask for. Recording the question is also what
 * starts it — the deployment schedules delivery (`convex/dispatch.ts` →
 * `convex/agent.ts`), so the work is under way before the first screen of the
 * books has finished rendering, and it keeps going if this tab closes.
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
import {
  AttachButtons,
  DropZone,
  FileChips,
  uploadTray,
  useFileTrays,
  type Attached,
} from "@/components/ledger/Upload";
import { clearLedgerCache } from "@/lib/ledger/client";
import { errorMessage } from "@/lib/ledger/errors";
import { CHOOSE, SESSIONS_RESOURCE, href } from "@/lib/ledger/paths";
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
  mandateStartDate?: string;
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
  /** Any `/v1` write against the books that were just opened: the credential,
   *  the uploads, the session. ONE function rather than one per call, because
   *  the only thing the two modes disagree about is which key the request is
   *  signed with — and step 2 grew from one call to four. */
  write: (opened: Opened, path: string, body: unknown) => Promise<unknown>;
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
        async write(_opened, path, body) {
          const response = await proxy(null, path, "POST", body);
          if (response.status < 200 || response.status >= 300) {
            throw new Error(apiError(response.body, "The ledger refused that."));
          }
          return response.body;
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
        async write(opened, path, body) {
          const response = await proxy(opened.organizationId, path, "POST", body);
          if (response.status < 200 || response.status >= 300) {
            throw new Error(apiError(response.body, "The ledger refused that."));
          }
          return response.body;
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
    ...(draft.mandateStartDate ? { mandate_start_date: draft.mandateStartDate } : {}),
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

  // The books, once they exist — and the draft they were opened from, which the
  // handover step reads to write the agent's first question. Held together so
  // they cannot disagree about which company is being onboarded.
  const [opened, setOpened] = useState<{ target: Opened; draft: Draft } | null>(null);
  const [jurisdiction, setJurisdiction] = useState("");

  const enterBooks = useCallback(
    (target: Opened, sessionId?: string | null) => {
      // The entity list is cached per organization and the switcher reads it on
      // the very next render. Without this the new company is missing from its
      // own books until something else invalidates it.
      clearLedgerCache();
      // Onto the session when one was started, because it is the only screen
      // with anything on it: the books behind it are empty by definition, and
      // the agent is already working. `next` still wins — somebody sent here
      // mid-consent is owed the screen they came from, session or not.
      router.replace(next ?? href(target, sessionId ? `/sessions/${sessionId}` : ""));
    },
    [router, next],
  );

  if (opened) {
    return (
      <Frame title="One more thing" blurb="Where the numbers are today.">
        <HandoverStep
          opened={opened.target}
          draft={opened.draft}
          write={(path, body) => backend.write(opened.target, path, body)}
          onDone={(sessionId) => enterBooks(opened.target, sessionId)}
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
          // EVERYBODY, now. Step 2 used to be Swiss-only because it was only
          // ever a bexio token; it is "where are the numbers today" now, and a
          // company with a shoebox of PDFs has an answer to that wherever it is
          // registered.
          setOpened({ target: await backend.open(draft), draft });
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
  const [mandateStartDate, setMandateStartDate] = useState("");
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
        ...(mandateStartDate ? { mandateStartDate } : {}),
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

      {/* The one date that changes what everything after it MEANS. A figure
          dated before it is the previous bookkeeper's and belongs in an opening
          balance; a figure after it is ours to post. Asked here, on the form
          everybody fills in, rather than on the handover step — the handover
          step is skippable, and this is the answer the agent needs even from a
          company that hands over nothing at all.

          Blank is a real answer and the field says so: a company incorporated
          last week has no handover, and a date invented to satisfy a required
          field is worse than the question being asked again later. */}
      <label className="block">
        <span className="flex items-baseline justify-between gap-3">
          <span className="eyebrow">Mandate starts</span>
          <button
            type="button"
            onClick={() => setMandateStartDate(`${new Date().getFullYear()}-01-01`)}
            className="link bg-transparent border-none p-0 cursor-pointer text-[11.5px] font-medium underline underline-offset-2"
          >
            1 Jan {new Date().getFullYear()}
          </button>
        </span>
        <span className="block subtle text-xs mt-0.5 mb-1.5">
          The day these books become yours. Before it the figures are whoever kept them before, and
          what crosses the line is an opening balance. Leave it blank and the agent will ask.
        </span>
        <div className="field">
          <input
            type="date"
            value={mandateStartDate}
            onChange={(e) => setMandateStartDate(e.target.value)}
          />
        </div>
      </label>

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

// ----------------------------------------------------------- step 2: handover

/**
 * What the company is handing over, and what the agent gets asked afterwards.
 *
 * ONE QUESTION IN TWO SHAPES. "Where are the numbers today" is answered by a
 * bexio token or by a pile of files, and which one it is says nothing about the
 * company beyond which software it bought. So both are on this screen at once
 * rather than behind a chooser: a company with bexio AND three years of PDFs
 * should not have to pick one, and the commonest answer — files — used to be
 * unreachable here entirely.
 *
 * THE TOKEN IS VERIFIED before it is stored (`app/api/bexio`), so a wrong one
 * fails here, on a form, in front of the person who can fix it, rather than
 * inside an agent run weeks later. What comes back is the company name on the
 * instance, which is the one thing either side can check.
 *
 * THE FILES GO INTO THE BOOKS, not into this form's memory: each one is
 * uploaded as evidence (`POST /documents/upload`) and the ids ride along on the
 * session, which is what makes `convex/agent.ts` hand the actual bytes to the
 * agent host. Uploading them first is also why a failure here is cheap — the
 * documents are in the books whether or not the session is ever opened.
 *
 * A LIST OF WHAT WE NEED, because "upload your files" produces a logo and a
 * business plan. The list is the difference between one round trip and four.
 *
 * SKIPPING IS STILL A REAL ANSWER, and it is offered only while there is
 * nothing to lose by taking it — a skip button beside a typed token is a way to
 * throw the token away by accident.
 */
function HandoverStep({
  opened,
  draft,
  write,
  onDone,
}: {
  opened: Opened;
  draft: Draft;
  write: (path: string, body: unknown) => Promise<unknown>;
  onDone: (sessionId: string | null) => void;
}) {
  // bexio is a Swiss product; the question only makes sense to a company that
  // might have one. Files are asked of everybody.
  const bexio = draft.jurisdiction === "CH";

  const { tray } = useFileTrays();
  const files = tray("handover");
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  // The label on the button, which doubles as the progress report: this runs
  // three things in a row and the slow one is the uploads.
  const [busy, setBusy] = useState<string | null>(null);

  const entered = Boolean(token.trim()) || files.items.length > 0;

  /**
   * What already landed, so that pressing the button again RESUMES.
   *
   * This is three writes in a row against a network, and the last one is the
   * one somebody will retry. Without this, a session that failed to open after
   * the files went up costs a second copy of every file on the retry, and a
   * second bexio credential row beside the first — neither of which the person
   * pressing the button can see, and both of which an agent then has to reason
   * about. Kept in a ref rather than in state because nothing on screen depends
   * on it and re-rendering mid-submit would only interrupt the run.
   *
   * It covers a WHOLE step, not a partial one: a tray that failed on its fourth
   * file is retried from the first, because `uploadTray` gives back its ids
   * only when every file in it landed. Three of the seven documents therefore
   * exist twice. That is the lesser of the two, and the honest fix lives in the
   * helper rather than here.
   */
  const landed = useRef<{ connected?: string | null; attached?: Attached[] }>({});

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      // bexio first, because it is the one that can be REFUSED. Failing before
      // anything has been uploaded leaves the least to explain.
      let connected: string | null = landed.current.connected ?? null;
      if (token.trim() && landed.current.connected === undefined) {
        setBusy("Checking with bexio…");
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
          setBusy(null);
          return;
        }
        await write(`/v1/entities/${opened.entityId}/credentials`, {
          provider: "bexio",
          secret: token.trim(),
          name: verdict.company ? `bexio — ${verdict.company}` : "bexio",
          metadata: {
            ...(verdict.company ? { company: verdict.company } : {}),
            ...(verdict.companyId ? { company_id: verdict.companyId } : {}),
            verified_at: new Date().toISOString().slice(0, 10),
          },
        });
        connected = verdict.company ?? "bexio";
        landed.current.connected = connected;
      }

      const sending = files.sendable.length;
      let attached: Attached[] = landed.current.attached ?? [];
      if (sending > 0 && !landed.current.attached) {
        setBusy(sending === 1 ? "Uploading 1 file…" : `Uploading ${sending} files…`);
        // The same helper the composer uses, so a file handed over at onboarding
        // lands exactly like a file attached to any other question.
        attached = await uploadTray(
          (path, _method, body) => write(path, body),
          opened.entityId,
          files,
          "Handed over when the books were opened",
        );
        landed.current.attached = attached;
      }

      setBusy("Starting…");
      // And this is the whole point of the two steps. Recording the question is
      // also what starts it — see the header.
      const session = (await write(`/v1/entities/${opened.entityId}${SESSIONS_RESOURCE}`, {
        prompt: onboardingPrompt({ draft, connected, attached }),
        title: `Onboard ${draft.name}`,
        ...(attached.length ? { documents: attached.map((a) => a.id) } : {}),
      })) as { id?: string } | null;

      onDone(session?.id ?? null);
      // No `setBusy(null)`: the next screen is already being routed to, and a
      // re-enabled button here is a second onboarding session.
    } catch (thrown) {
      setError(errorMessage(thrown, "Couldn't finish that."));
      setBusy(null);
    }
  }

  return (
    <form onSubmit={submit} className="card p-5 flex flex-col gap-4">
      {bexio && (
        <>
          <label className="block">
            <span className="eyebrow">bexio API token</span>
            <span className="block subtle text-xs mt-0.5 mb-1.5">
              If the company keeps its books in bexio, this is what lets an agent read what is
              already there — the chart of accounts, the open invoices, last year&rsquo;s figures —
              instead of asking for all of it again. In bexio: <strong>Settings → API</strong>.
            </span>
            <div className="field">
              <input
                value={token}
                onChange={(e) => setToken(e.target.value)}
                type="password"
                placeholder="eyJ0eXAi…"
                spellCheck={false}
                autoCapitalize="off"
                autoComplete="off"
              />
            </div>
            <span className="block subtle text-xs mt-1.5">
              Checked against bexio before it is kept, and stored on your ledger against this
              company — where reading it needs an admin key and every read is written to the audit
              log.
            </span>
          </label>

          <div className="flex items-center gap-3">
            <span className="h-px flex-1 bg-[var(--rule)]" />
            <span className="subtle text-[11.5px]">and / or</span>
            <span className="h-px flex-1 bg-[var(--rule)]" />
          </div>
        </>
      )}

      <div className="block">
        <span className="eyebrow">The paperwork</span>
        <span className="block subtle text-xs mt-0.5 mb-2">
          Whatever is already to hand. Every one of these is something the agent would otherwise
          have to ask for; the ones that do not exist are fine to leave out.
        </span>

        {/* Named as the thing to go and find, not as a document type. "The last
            closed accounts" is a file on somebody's desktop; "financial
            statements" is a category they will think they have none of. */}
        <ul className="subtle m-0 mb-2.5 pl-4 text-[12.5px] leading-[1.7]">
          <li>The last accounts that were closed — balance sheet and P&amp;L</li>
          <li>A trial balance at the handover date, if the old system can print one</li>
          <li>Bank statements from that date onwards. CAMT.053 or CSV beats a PDF</li>
          <li>What was still open on that date: unpaid customer invoices and supplier bills</li>
          <li>The last {draft.jurisdiction === "CH" ? "VAT" : "sales tax"} return that was filed</li>
          <li>Payroll, if there are employees: the last payslips or the annual statement</li>
          <li>Anything signed: loans, leases, rental and shareholder agreements</li>
        </ul>

        <DropZone
          onDrop={files.addDrop}
          disabled={Boolean(busy)}
          className="surface flex flex-col items-start gap-2 p-3 transition-[background,border-color] duration-200"
        >
          <div className="flex items-center gap-1.5">
            <AttachButtons onFiles={files.addFiles} disabled={Boolean(busy)} />
            <span className="subtle text-[11.5px]">or drop them here — folders keep their shape</span>
          </div>
          <FileChips tray={files} disabled={Boolean(busy)} />
        </DropZone>
      </div>

      {error && (
        <p role="alert" className="m-0 text-[13px] text-[var(--red)]">
          {error}
        </p>
      )}

      <div className="flex flex-col gap-2">
        <button
          type="submit"
          disabled={Boolean(busy)}
          className="btn-primary h-9 rounded-lg text-[13.5px] font-medium border-none cursor-pointer disabled:opacity-50"
        >
          {busy ?? "Hand over and start"}
        </button>
        {/* Only while there is nothing typed to throw away. */}
        {!entered && !busy && (
          <button
            type="button"
            onClick={() => onDone(null)}
            className="btn-ghost h-9 rounded-lg text-[13.5px] font-medium cursor-pointer"
          >
            Nothing to hand over — just open the books
          </button>
        )}
      </div>
      <p className="subtle m-0 text-center text-[12px]">
        Starting hands the books to an agent, which reads what is here and comes back with what it
        still needs. It runs on the ledger, so this tab can close.
      </p>
    </form>
  );
}

/**
 * The first question, written from what the two steps collected.
 *
 * ONE PROMPT AND NOT A TEMPLATE WITH HOLES IN IT. Every branch below is a fact
 * that changes what the agent should do first — a bexio company is read, a
 * shoebox company is opened, a company that handed over nothing is asked — and
 * a sentence that says "the files, if any" makes the agent handle a case that
 * cannot occur.
 *
 * THE FILES ARE NOT NAMED WITH IDS. They travel in the session's `documents`
 * field, and `convex/agent.ts` puts them in the run's workspace under exactly
 * these names — the same reasoning as `promptWith` in the composer, which is
 * where the mistake was made first.
 */
function onboardingPrompt({
  draft,
  connected,
  attached,
}: {
  draft: Draft;
  connected: string | null;
  attached: Attached[];
}): string {
  const lines: string[] = [
    `Onboard ${draft.name}.`,
    "",
    "These books were opened a few seconds ago and nothing has been posted to them yet.",
  ];

  lines.push(
    draft.mandateStartDate
      ? `The mandate starts on ${draft.mandateStartDate}. Before that date the figures are the previous bookkeeper's: what crosses the line is an opening balance, not something to post.`
      : "No mandate start date was agreed. Ask for one before treating anything as an opening balance — it decides what is ours to post and what is somebody else's.",
  );

  lines.push("");
  if (connected) {
    lines.push(
      // The name bexio has for the company, when it is not the name on these
      // books. Two companies with similar names is the ordinary way to connect
      // the wrong instance, and this is the sentence that makes it visible.
      `bexio is connected${
        connected === "bexio" || connected === draft.name
          ? ""
          : ` — the instance calls this company "${connected}"`
      }. Its API token is on this entity's credentials: read the chart of accounts, the open items and last year's figures from there rather than asking for them again.${
        attached.length > 0 ? " They also gave us the files attached to this question." : ""
      }`,
    );
  } else if (attached.length > 0) {
    lines.push(
      "They do not use bexio. What they handed over is attached to this question — that is everything we have.",
    );
  } else {
    lines.push(
      "They handed over nothing yet: no bexio, no files. Everything you need has to be asked for.",
    );
  }

  lines.push(
    "",
    "Work out where the company stands, write down what you learn in the entity doc, and open ONE thread with everything you still need from them rather than a thread per question. Ask me here if something needs a decision rather than a document.",
  );

  if (attached.length > 0) {
    lines.push("", `Attached: ${attached.map((a) => a.name).join(", ")}`);
  }

  return lines.join("\n");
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
