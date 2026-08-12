"use client";

// The month, while it is still being worked on.
//
// Everything else under Payroll is a record of what already happened. This is
// the screen where a month is finished: the figures Ason has computed so far,
// per person, with the four things anybody does to them —
//
//   RECALCULATE  after fixing what somebody was missing
//   CLOSE        seal the month in the engine, so its figures stop moving
//   PAY OUT      register the transfer, which is what produces their pain file
//   IMPORT       post the journal entry into these books
//
// The first three happen in ASON, over their own API, and this app is a client
// of it — no wage, no contribution and no rounding is computed here, because
// Swiss payroll is a Swissdec-certified act and an ounce of that arithmetic in
// this repo would make it responsible for all of it. The fourth is the only one
// that touches the books, and it runs the same connector a cron would.
//
// THE ORDER MATTERS AND THE SCREEN SAYS SO. Importing an open period is
// allowed — the figures are real and a draft month is worth seeing in a P&L —
// but an open period can still change, and a month imported twice is refused by
// its external id rather than doubled. Closing first is the ordinary sequence,
// so it is the one the buttons read in.

import { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowsClockwise, LockSimple, Money as MoneyIcon } from "@phosphor-icons/react";
import {
  LedgerError,
  useCan,
  useEntities,
  useEntityId,
  useLedger,
  useOrganization,
} from "@/lib/ledger/client";
import { api, href } from "@/lib/ledger/paths";
import { day, instant, money, today } from "@/lib/ledger/format";
import type { ApiErrorBody } from "@/lib/ledger/types";
import { Button, Chip, Empty, Field, Page, Stat, TextInput } from "@/components/shell/Page";
import { Modal } from "@/components/shell/Modal";
import { useConfirm } from "@/components/shell/Confirm";
import { SECTION_ICONS } from "@/components/shell/sections";
import { ApiError } from "@/components/ledger/ApiError";
import { Loaded } from "@/components/ledger/Loaded";
import { StatusChip } from "@/components/ledger/Status";
import { RowLink, Table, TableSkeleton, Td, Th, Tr } from "@/components/ledger/Table";
import { BackLink } from "@/components/ledger/DocumentDetail";
import { useAson, useAsonConnection, useAsonSync, useAsonWrite } from "@/lib/ason/client";
import { asonMoney, itemsOf } from "@/lib/ason/format";
import { nameOf, periodOf, type AsonPayrunPeriod } from "@/lib/ason/types";
import { NotConnected } from "@/components/payroll/NotConnected";
import { DocumentsButton } from "@/components/payroll/Documents";
import type { PayrollRunList } from "@/components/payroll/types";

const PERIODS = "/api/tenants/{tenant}/payrolls/{payroll}/payrunperiods";

/** Which period is open on screen lives in the ADDRESS, like every other piece
 *  of state in this app: `?period=…` is shareable, survives a reload, and the
 *  back button steps through the months somebody was comparing. The Suspense
 *  boundary is what `useSearchParams` asks for in return. */
export default function PayrollPeriodsPage() {
  return (
    <Suspense fallback={<TableSkeleton cols={6} />}>
      <Periods />
    </Suspense>
  );
}

function Periods() {
  const entityId = useEntityId();
  const organization = useOrganization();
  const can = useCan();
  const connection = useAsonConnection();
  const { entities } = useEntities();
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;

  const currency =
    entities?.find((entity) => entity.id === entityId)?.functional_currency ?? "CHF";

  // `loadRelated` is what brings the per-employee entries down with the period
  // — without it every row would need a second request to say anything more
  // than a date, and a payroll screen that cannot show who is in the month is
  // not showing the month.
  const periods = useAson<unknown>(connection.connected && !connection.incomplete ? PERIODS : null, {
    loadRelated: true,
    orderBy: "periodStart desc",
    top: 24,
  });

  // What is already in the books, so a period can say whether it has been
  // imported without anybody comparing totals by eye.
  const runs = useLedger<PayrollRunList>(
    entityId ? api(entityId, "/payroll/runs?limit=100") : null,
  );
  const postedByPeriod = new Map(
    (runs.data?.data ?? []).filter((run) => run.status === "posted").map((run) => [run.period, run]),
  );

  const selected = useSearchParams().get("period");
  const [failure, setFailure] = useState<ApiErrorBody | undefined>();
  const [note, setNote] = useState<string | null>(null);

  const rows = itemsOf<AsonPayrunPeriod>(periods.data);
  // The open month first, because it is the one being worked on; the newest
  // otherwise, because that is what somebody arriving at a closed payroll came
  // to look at.
  const chosen =
    rows.find((row) => row.id === selected) ??
    rows.find((row) => row.periodStatus === "Open") ??
    rows[0];
  const open = rows.find((row) => row.periodStatus === "Open");
  const periodsHref = scope ? href(scope, "/payroll/periods") : null;

  return (
    <Page
      title="Payroll periods"
      icon={SECTION_ICONS.payroll}
      width="full"
      description={
        connection.payrollName
          ? `Live from Ason · ${connection.payrollName}`
          : "The months as the payroll engine has them."
      }
      actions={
        scope && (
          <Link
            href={href(scope, "/payroll/employees")}
            className="btn-ghost inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-[13px] font-medium no-underline text-[var(--ink)]"
          >
            Employees
          </Link>
        )
      }
    >
      {scope && <BackLink href={href(scope, "/payroll")}>All payroll runs</BackLink>}

      {connection.connected === false || connection.incomplete ? (
        <NotConnected incomplete={connection.incomplete} />
      ) : (
        <>
          {failure && (
            <div className="mb-4">
              <ApiError error={failure} />
            </div>
          )}
          {note && <p className="subtle mt-0 mb-4">{note}</p>}

          <Loaded result={periods} skeleton={<TableSkeleton cols={6} />}>
            {() =>
              rows.length === 0 ? (
                <Empty
                  title="No periods yet"
                  hint="Ason has computed nothing on this payroll. A period appears here once the engine has run one."
                />
              ) : (
                <div className="flex flex-col gap-7">
                  {open && (
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                      <Stat
                        label={`Open period · ${periodOf(open) ?? "—"}`}
                        value={asonMoney(sum(open, "employerCost") + sum(open, "grossWage"), currency)}
                        sub="Total cost so far, gross plus the employer's share"
                      />
                      <Stat label="Gross" value={asonMoney(sum(open, "grossWage"), currency)} />
                      <Stat
                        label="Net"
                        value={asonMoney(sum(open, "netWage"), currency)}
                        sub={`${(open.entries ?? []).length} employee(s)`}
                      />
                      <Stat
                        label="Still to pay out"
                        value={asonMoney(sum(open, "openPayout"), currency)}
                        tone={sum(open, "openPayout") > 0 ? "warn" : "default"}
                        sub={
                          postedByPeriod.has(periodOf(open) ?? "")
                            ? "Already in the books"
                            : "Not yet imported into the books"
                        }
                      />
                    </div>
                  )}

                  <Table
                    head={
                      <>
                        <Th width={110}>Period</Th>
                        <Th width={110}>Status</Th>
                        <Th num width={70}>
                          Staff
                        </Th>
                        <Th num width={130}>
                          Gross
                        </Th>
                        <Th num width={130}>
                          Net
                        </Th>
                        <Th num width={140}>
                          Employer cost
                        </Th>
                        <Th num width={130}>
                          To pay out
                        </Th>
                        <Th width={170}>In the books</Th>
                      </>
                    }
                  >
                    {rows.map((period, i) => {
                      const name = periodOf(period);
                      const run = name ? postedByPeriod.get(name) : undefined;
                      return (
                        <Tr
                          key={period.id}
                          index={i}
                          href={periodsHref ? `${periodsHref}?period=${period.id}` : undefined}
                        >
                          <Td>
                            {periodsHref ? (
                              <RowLink href={`${periodsHref}?period=${period.id}`}>
                                {name ?? day(period.periodStart)}
                              </RowLink>
                            ) : (
                              (name ?? day(period.periodStart))
                            )}
                          </Td>
                          <Td>
                            <StatusChip status={period.periodStatus?.toLowerCase()} />
                          </Td>
                          <Td num>{(period.entries ?? []).length || "—"}</Td>
                          <Td num>{asonMoney(sum(period, "grossWage"), currency)}</Td>
                          <Td num>{asonMoney(sum(period, "netWage"), currency)}</Td>
                          <Td num>{asonMoney(sum(period, "employerCost"), currency)}</Td>
                          <Td num>{asonMoney(sum(period, "openPayout"), currency)}</Td>
                          <Td>
                            {run && scope ? (
                              <Link href={href(scope, `/payroll/${run.id}`)} className="link">
                                {money(run.total_cost, run.currency)} posted
                              </Link>
                            ) : (
                              <span style={{ color: "var(--steel)" }}>not imported</span>
                            )}
                          </Td>
                        </Tr>
                      );
                    })}
                  </Table>

                  {chosen && (
                    <PeriodDetail
                      period={chosen}
                      currency={currency}
                      // Two different permissions, because they are two
                      // different acts: recalculating or closing a month is a
                      // write to ASON and needs its token, while importing one
                      // posts a journal entry into these books.
                      canOperate={can("credentials.manage")}
                      canPost={can("books.write")}
                      importedRunId={
                        (periodOf(chosen) && postedByPeriod.get(periodOf(chosen)!)?.id) || undefined
                      }
                      onFailure={setFailure}
                      onNote={setNote}
                      onChanged={() => {
                        periods.reload();
                        runs.reload();
                      }}
                    />
                  )}
                </div>
              )
            }
          </Loaded>
        </>
      )}
    </Page>
  );
}

/** One column of a period's entries, added up. Ason reports per employee and
 *  never a period total, which is correct — a total is a question about the
 *  month and their record is about a person. */
function sum(period: AsonPayrunPeriod, field: "grossWage" | "netWage" | "employerCost" | "openPayout") {
  return (period.entries ?? []).reduce((total, entry) => total + (entry[field] ?? 0), 0);
}

// ------------------------------------------------------------------- detail

function PeriodDetail({
  period,
  currency,
  canOperate,
  canPost,
  importedRunId,
  onFailure,
  onNote,
  onChanged,
}: {
  period: AsonPayrunPeriod;
  currency: string;
  canOperate: boolean;
  canPost: boolean;
  importedRunId?: string;
  onFailure: (error: ApiErrorBody | undefined) => void;
  onNote: (note: string | null) => void;
  onChanged: () => void;
}) {
  const write = useAsonWrite();
  const runSync = useAsonSync();
  const confirm = useConfirm();
  const organization = useOrganization();
  const entityId = useEntityId();
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;

  const [busy, setBusy] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);

  const name = periodOf(period) ?? "this period";
  const isOpen = period.periodStatus === "Open";
  const entries = [...(period.entries ?? [])].sort((a, b) =>
    nameOf(a).localeCompare(nameOf(b)),
  );
  const base = `/api/tenants/{tenant}/payrolls/{payroll}/payrunperiods/${encodeURIComponent(period.id)}`;

  async function act(what: string, run: () => Promise<string>) {
    setBusy(what);
    onFailure(undefined);
    onNote(null);
    try {
      onNote(await run());
      onChanged();
    } catch (thrown) {
      onFailure(
        thrown instanceof LedgerError
          ? thrown.body
          : { code: "unexpected", message: "That didn't go through." },
      );
    }
    setBusy(null);
  }

  return (
    <section>
      <div className="flex items-center gap-2 mb-2">
        <h2 className="eyebrow m-0">{name} · per employee</h2>
        <StatusChip status={period.periodStatus?.toLowerCase()} />
        {period.closedAt && <Chip>closed {instant(period.closedAt)}</Chip>}
        {period.processingStatus === "Processing" && <Chip tone="warn">recalculating</Chip>}
      </div>

      <Table
        head={
          <>
            <Th>Employee</Th>
            <Th width={120}>Staff number</Th>
            <Th num width={130}>
              Gross
            </Th>
            <Th num width={130}>
              Net
            </Th>
            <Th num width={140}>
              Employer cost
            </Th>
            <Th num width={130}>
              To pay out
            </Th>
            <Th num width={120}>
              Paid out
            </Th>
            <Th width={120} />
          </>
        }
      >
        {entries.map((entry, i) => (
          <Tr key={entry.id} index={i}>
            <Td>
              {nameOf(entry)}
              {entry.isEmployed === false && (
                <span className="ml-2">
                  <Chip>left</Chip>
                </span>
              )}
              {entry.hasWage === false && (
                <span className="ml-2">
                  <Chip tone="warn">no wage</Chip>
                </span>
              )}
            </Td>
            <Td muted>{entry.identifier ?? "—"}</Td>
            <Td num>{asonMoney(entry.grossWage, currency)}</Td>
            <Td num>{asonMoney(entry.netWage, currency)}</Td>
            <Td num>{asonMoney(entry.employerCost, currency)}</Td>
            <Td num>{asonMoney(entry.openPayout, currency)}</Td>
            <Td num muted>
              {asonMoney(entry.paidOut, currency)}
            </Td>
            <Td>
              <span className="flex justify-end">
                <DocumentsButton
                  path={`${base}/entries/${encodeURIComponent(entry.id)}/documents`}
                  label="Payslip"
                  onFailure={(message) => onFailure({ code: "no_document", message })}
                />
              </span>
            </Td>
          </Tr>
        ))}
        <Tr total>
          <Td>{entries.length === 1 ? "1 person" : `${entries.length} people`}</Td>
          <Td />
          <Td num>{asonMoney(sum(period, "grossWage"), currency)}</Td>
          <Td num>{asonMoney(sum(period, "netWage"), currency)}</Td>
          <Td num>{asonMoney(sum(period, "employerCost"), currency)}</Td>
          <Td num>{asonMoney(sum(period, "openPayout"), currency)}</Td>
          <Td />
          <Td />
        </Tr>
      </Table>

      {canOperate ? (
        <div className="flex flex-wrap gap-2 mt-4">
          <Button
            onClick={() =>
              void act("recalculate", async () => {
                await write(`${base}:recalculate`, "POST");
                return `Ason is recalculating ${name}. The figures above refresh as it finishes.`;
              })
            }
            disabled={busy !== null || !isOpen}
          >
            <ArrowsClockwise weight="bold" className="w-3.5 h-3.5" />
            {busy === "recalculate" ? "Recalculating…" : "Recalculate"}
          </Button>

          <Button onClick={() => setPaying(true)} disabled={busy !== null || !isOpen}>
            <MoneyIcon weight="bold" className="w-3.5 h-3.5" />
            Register payout
          </Button>

          {/* The period's own paperwork — the payroll journal, the accounting
              report, the ELM declaration — as opposed to the payslip on each
              row. Ason generates them when it closes a period, which is why
              this says nothing until `documentsGeneratedAt` is set. */}
          {period.documentsGeneratedAt && (
            <DocumentsButton
              path={`${base}/documents`}
              label="Period documents"
              onFailure={(message) => onFailure({ code: "no_document", message })}
            />
          )}

          <Button
            variant="primary"
            onClick={() =>
              void act("import", async () => {
                const report = await runSync({ period: periodOf(period) ?? undefined });
                const posted = report.posted[0];
                if (posted) {
                  return `Posted ${name}: ${posted.headcount} employee(s), total cost ${money(posted.total_cost, currency)}.`;
                }
                const refused = report.failed[0];
                if (refused) throw new LedgerError({ code: "refused", message: refused.error });
                const skipped = report.skipped.find((s) => s.period === periodOf(period));
                return skipped
                  ? `${name} was not posted: ${skipped.reason}.`
                  : `Nothing to post for ${name}.`;
              })
            }
            disabled={busy !== null || Boolean(importedRunId) || !canPost}
          >
            {busy === "import"
              ? "Importing…"
              : importedRunId
                ? "Already in the books"
                : "Import into the books"}
          </Button>

          {importedRunId && scope && (
            <Link
              href={href(scope, `/payroll/${importedRunId}`)}
              className="btn-ghost inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-[13px] font-medium no-underline text-[var(--ink)]"
            >
              Open the run
            </Link>
          )}

          <span className="flex-1" />

          <Button
            variant="danger"
            onClick={() => {
              // The one action on this screen with no undo in Ason. Everything
              // else recomputes; a closed period is closed, and the reversing
              // move — if their regulation allows one at all — is not a button
              // this app can offer.
              void (async () => {
                const sure = await confirm({
                  title: `Close ${name} in Ason?`,
                  body: (
                    <>
                      The engine seals the period and its figures stop moving. This app cannot
                      reopen it.
                      {importedRunId
                        ? " The month is already in these books; closing changes nothing there."
                        : " The month is not yet in these books — import it first if you want the entry to match what was closed."}
                    </>
                  ),
                  confirmLabel: "Close the period",
                  danger: true,
                });
                if (!sure) return;
                await act("close", async () => {
                  await write(`${base}/close`, "POST");
                  return `${name} is closed in Ason. Its figures no longer move.`;
                });
              })();
            }}
            disabled={busy !== null || !isOpen}
          >
            <LockSimple weight="bold" className="w-3.5 h-3.5" />
            {busy === "close" ? "Closing…" : "Close period"}
          </Button>
        </div>
      ) : (
        <p className="subtle mt-4">
          Recalculating, closing and paying out are writes to the payroll engine, and this role
          keeps books rather than running payroll.
        </p>
      )}

      <p className="subtle mt-3">
        {isOpen
          ? "An open period can still change. Importing one is allowed and useful — a draft month belongs in a P&L — and a second import of the same month is refused by its id rather than posted twice."
          : "This period is closed in Ason. Importing it posts the journal entry; nothing recomputes on the way through, and the run is refused if the components disagree with Ason's own totals by a rappen."}
      </p>

      {paying && (
        <RegisterPayout
          period={period}
          currency={currency}
          onClose={() => setPaying(false)}
          onDone={(message) => {
            setPaying(false);
            onNote(message);
            onChanged();
          }}
          onFailure={onFailure}
        />
      )}
    </section>
  );
}

// ------------------------------------------------------------------ payout
//
// The transfer, registered in the engine rather than made by it. Ason produces
// the pain.001 file the bank actually executes; what this form does is tell it
// who is being paid, from which account, on what date.
//
// IT MOVES NO MONEY, and the copy says so, because a button called "Pay out"
// in a payroll product has to be unambiguous about which side of the bank it is
// on. The bank line that eventually clears this is matched against the journal
// entry on the banking screen, the same as every other payment.

function RegisterPayout({
  period,
  currency,
  onClose,
  onDone,
  onFailure,
}: {
  period: AsonPayrunPeriod;
  currency: string;
  onClose: () => void;
  onDone: (message: string) => void;
  onFailure: (error: ApiErrorBody | undefined) => void;
}) {
  const write = useAsonWrite();
  const [iban, setIban] = useState("");
  const [valueDate, setValueDate] = useState(today());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const payable = (period.entries ?? []).filter((entry) => (entry.openPayout ?? 0) > 0);
  const total = payable.reduce((sum, entry) => sum + (entry.openPayout ?? 0), 0);

  async function submit() {
    setBusy(true);
    setError(null);
    onFailure(undefined);
    try {
      await write(
        `/api/tenants/{tenant}/payrolls/{payroll}/payrunperiods/${encodeURIComponent(period.id)}/payouts`,
        "POST",
        {
          valueDate,
          accountIban: iban.trim().replace(/\s+/g, ""),
          payouts: payable.map((entry) => ({
            employeeId: entry.employeeId,
            amount: entry.openPayout,
          })),
        },
      );
      onDone(
        `Payout registered in Ason for ${payable.length} employee(s), ${asonMoney(total, currency)} on ${day(valueDate)}.`,
      );
    } catch (thrown) {
      setError(
        thrown instanceof LedgerError ? thrown.body.message : "Ason didn't accept that payout.",
      );
      setBusy(false);
    }
  }

  return (
    <Modal
      title={`Register payout · ${periodOf(period) ?? ""}`}
      onClose={onClose}
      width={520}
      footer={
        <>
          <span className="flex-1" />
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => void submit()}
            disabled={busy || payable.length === 0 || iban.trim().length < 15}
          >
            {busy ? "Registering…" : `Register ${asonMoney(total, currency)}`}
          </Button>
        </>
      }
    >
      <p className="subtle mt-0">
        This records the transfer in Ason and is what produces their payment file. It moves no
        money and posts nothing to these books — the bank line that clears it is matched against
        the payroll entry on the banking screen.
      </p>

      {payable.length === 0 ? (
        <p className="m-0 text-[13px]">Nothing is outstanding in this period.</p>
      ) : (
        <>
          <Field label="From account (IBAN)">
            <TextInput
              value={iban}
              onChange={setIban}
              autoFocus
              placeholder="CH93 0076 2011 6238 5295 7"
            />
          </Field>
          <div className="mt-3">
            <Field label="Value date">
              <TextInput value={valueDate} onChange={setValueDate} placeholder="YYYY-MM-DD" />
            </Field>
          </div>
          <p className="subtle mt-3 mb-0">
            {payable.length} employee(s), {asonMoney(total, currency)} in total — each for what
            Ason still has outstanding against them.
          </p>
        </>
      )}

      {error && (
        <p className="m-0 mt-3 text-[13px]" style={{ color: "var(--red)" }}>
          {error}
        </p>
      )}
    </Modal>
  );
}
