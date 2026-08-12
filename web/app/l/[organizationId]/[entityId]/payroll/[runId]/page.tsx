"use client";

// One payroll run: what it cost, who it was for, and what it booked.
//
// Three tables, in the order the questions are asked.
//
// THE IDENTITY first, because it is the claim this whole module makes. Gross
// plus the employer's own share is what the company spent; deductions plus net
// pay plus that same employer share is where it went. They are equal, they are
// shown side by side, and the totals line says so — a payroll that balances is
// not a detail to be inferred from a journal entry three sections down.
//
// PER EMPLOYEE second. It is a grouping of the figures the engine sent, not a
// recomputation of them: every number here is a sum of components that arrived
// already computed by something Swissdec-certified. The payslip itself lives in
// the payroll engine and is not copied into these books.
//
// THE ENTRY last, in the same component the journal and every document detail
// screen use, so a run reads as one more thing that posted rather than as its
// own kind of record.

import { use, useState } from "react";
import { useRouter } from "next/navigation";
import {
  LedgerError,
  useCan,
  useEntityId,
  useLedger,
  useLedgerWrite,
  useOrganization,
} from "@/lib/ledger/client";
import { api, href } from "@/lib/ledger/paths";
import type { ApiErrorBody } from "@/lib/ledger/types";
import { day, instant, money } from "@/lib/ledger/format";
import { Button, Chip, Page, TextInput } from "@/components/shell/Page";
import { Modal } from "@/components/shell/Modal";
import { SECTION_ICONS } from "@/components/shell/sections";
import { ApiError } from "@/components/ledger/ApiError";
import { Loaded } from "@/components/ledger/Loaded";
import { StatusChip } from "@/components/ledger/Status";
import { Table, TableSkeleton, Td, Th, Tr } from "@/components/ledger/Table";
import { BackLink, Fact, Facts, PostedEntry } from "@/components/ledger/DocumentDetail";
import {
  KIND_LABELS,
  KIND_ORDER,
  type PayrollComponent,
  type PayrollRunDetail,
  type WageTypeKind,
} from "@/components/payroll/types";

const DEBIT_KINDS: WageTypeKind[] = ["earning", "employer_cost"];

export default function PayrollRunPage({ params }: { params: Promise<{ runId: string }> }) {
  const { runId } = use(params);
  const entityId = useEntityId();
  const organization = useOrganization();
  const can = useCan();
  const [voiding, setVoiding] = useState(false);

  const result = useLedger<PayrollRunDetail>(
    entityId ? api(entityId, `/payroll/runs/${runId}`) : null,
  );
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;
  const run = result.data;

  return (
    <Page
      width="wide"
      title={run ? `Payroll ${run.period}` : "…"}
      icon={SECTION_ICONS.payroll}
      description={
        run
          ? `${money(run.total_cost, run.currency)} total cost · paid ${day(run.pay_date)}`
          : undefined
      }
      actions={
        run && (
          <>
            <StatusChip status={run.status} />
            {run.status === "posted" && can("books.write") && (
              <Button variant="danger" onClick={() => setVoiding(true)}>
                Void run
              </Button>
            )}
          </>
        )
      }
    >
      {scope && <BackLink href={href(scope, "/payroll")}>All payroll runs</BackLink>}

      <Loaded result={result} skeleton={<TableSkeleton cols={5} />}>
        {(data) => (
          <div className="flex flex-col gap-7">
            <Facts>
              <Fact label="Period">{data.period}</Fact>
              <Fact label="Pay date">{day(data.pay_date)}</Fact>
              <Fact label="Employees">{data.headcount || "—"}</Fact>
              <Fact label="Currency">{data.currency}</Fact>
              {data.provider && (
                <Fact label="Computed by">
                  <span className="capitalize">{data.provider}</span>
                </Fact>
              )}
              {data.provider_reference && (
                <Fact label="Engine reference">
                  <code className="text-[12px]">{data.provider_reference}</code>
                </Fact>
              )}
              {data.memo && <Fact label="Memo">{data.memo}</Fact>}
              <Fact label="Recorded">{instant(data.created_at)}</Fact>
            </Facts>

            <section>
              <h2 className="eyebrow mb-2">What it cost, and where it went</h2>
              <Identity run={data} />
            </section>

            <section>
              <h2 className="eyebrow mb-2">Per employee</h2>
              <PerEmployee run={data} />
            </section>

            {data.journal_entry && (
              <section>
                <h2 className="eyebrow mb-2">Posted entry</h2>
                <PostedEntry
                  entry={data.journal_entry}
                  entryHref={scope ? href(scope, `/journal/${data.journal_entry.id}`) : undefined}
                />
              </section>
            )}
          </div>
        )}
      </Loaded>

      {voiding && run && scope && (
        <VoidRun
          runId={run.id}
          period={run.period}
          entityId={scope.entityId}
          onClose={() => setVoiding(false)}
          onDone={() => {
            setVoiding(false);
            result.reload();
          }}
        />
      )}
    </Page>
  );
}

/**
 * The two sides, side by side.
 *
 * Laid out as debits and credits rather than as a list of five figures, because
 * the reader who needs this table is checking that a month adds up and that is
 * a two-column question. The kinds that are zero are dropped — most companies
 * never use all five, and a row of dashes teaches nobody anything.
 */
function Identity({ run }: { run: PayrollRunDetail }) {
  // `ignore` carries no figure by construction — a wage type mapped to it is a
  // base, a total or a day count, and the run records it without booking it.
  const totals: Record<WageTypeKind, number> = {
    earning: run.gross,
    employer_cost: run.employer_cost,
    deduction: run.deductions,
    net_pay: run.net,
    ignore: 0,
  };
  const rows = KIND_ORDER.filter((kind) => totals[kind] !== 0);
  // An employer cost sits in BOTH columns: expensed and owed, from one figure.
  // Showing it once would make the two sides look unequal by exactly its size.
  const debits = run.gross + run.employer_cost + Math.max(run.rounding, 0);
  const credits = run.deductions + run.net + run.employer_cost - Math.min(run.rounding, 0);

  return (
    <Table
      cols={[undefined, 160, 160]}
      head={
        <>
          <Th>Component</Th>
          <Th num width={160}>
            Cost to company
          </Th>
          <Th num width={160}>
            Owed out
          </Th>
        </>
      }
    >
      {rows.map((kind, i) => (
        <Tr key={kind} index={i}>
          <Td>
            {KIND_LABELS[kind]}
            <span className="ml-2">
              <Chip tone={kind === "employer_cost" ? "warn" : DEBIT_KINDS.includes(kind) ? "accent" : "default"}>
                {kind === "employer_cost" ? "both sides" : DEBIT_KINDS.includes(kind) ? "debit" : "credit"}
              </Chip>
            </span>
            {kind === "employer_cost" && (
              <span className="subtle text-[12px] ml-2">expensed and owed, from one figure</span>
            )}
          </Td>
          <Td num>{DEBIT_KINDS.includes(kind) ? money(totals[kind], run.currency) : ""}</Td>
          <Td num>
            {kind === "employer_cost" || !DEBIT_KINDS.includes(kind)
              ? money(totals[kind], run.currency)
              : ""}
          </Td>
        </Tr>
      ))}
      {run.rounding !== 0 && (
        <Tr index={rows.length}>
          <Td>
            Rappenrundung
            <span className="subtle text-[12px] ml-2">
              the payout is rounded to five rappen, so the month misses by a
              little — booked to {run.rounding_account_code ?? "a rounding account"}
            </span>
          </Td>
          <Td num>{run.rounding > 0 ? money(run.rounding, run.currency) : ""}</Td>
          <Td num>{run.rounding < 0 ? money(-run.rounding, run.currency) : ""}</Td>
        </Tr>
      )}
      <Tr total>
        <Td>Total</Td>
        <Td num>{money(debits, run.currency)}</Td>
        <Td num>{money(credits, run.currency)}</Td>
      </Tr>
    </Table>
  );
}

/** One row per person, from the components as reported. */
function PerEmployee({ run }: { run: PayrollRunDetail }) {
  const people = new Map<string, { name: string; components: PayrollComponent[] }>();
  for (const component of run.components) {
    // Components with no employee are the company's own — an employer levy
    // charged on the payroll as a whole. They gather under one row rather than
    // being dropped, so the rows still sum to the run.
    const key = component.employee ?? "__company";
    const existing = people.get(key);
    if (existing) existing.components.push(component);
    else
      people.set(key, {
        name: component.employee_name ?? (component.employee ? component.employee : "Company-level"),
        components: [component],
      });
  }

  const sum = (components: PayrollComponent[], kind: WageTypeKind) =>
    components.filter((c) => c.kind === kind).reduce((total, c) => total + c.amount, 0);

  const rows = [...people.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name));

  return (
    <Table
      head={
        <>
          <Th>Employee</Th>
          <Th num width={130}>
            Gross
          </Th>
          <Th num width={140}>
            Employer cost
          </Th>
          <Th num width={140}>
            Deductions
          </Th>
          <Th num width={130}>
            Net
          </Th>
        </>
      }
    >
      {rows.map(([key, person], i) => (
        <Tr key={key} index={i}>
          <Td>{person.name}</Td>
          <Td num>{money(sum(person.components, "earning"), run.currency)}</Td>
          <Td num>{money(sum(person.components, "employer_cost"), run.currency)}</Td>
          <Td num>{money(sum(person.components, "deduction"), run.currency)}</Td>
          <Td num>{money(sum(person.components, "net_pay"), run.currency)}</Td>
        </Tr>
      ))}
      <Tr total>
        <Td>{rows.length === 1 ? "1 person" : `${rows.length} rows`}</Td>
        <Td num>{money(run.gross, run.currency)}</Td>
        <Td num>{money(run.employer_cost, run.currency)}</Td>
        <Td num>{money(run.deductions, run.currency)}</Td>
        <Td num>{money(run.net, run.currency)}</Td>
      </Tr>
    </Table>
  );
}

/**
 * Voiding a run, with the reason asked for rather than optional.
 *
 * The reversal is a real entry on a real date, and in three months the only
 * account of why a month of salary was reversed will be this sentence in the
 * audit log. The box is not required by the API; it is asked for here because
 * the moment somebody has the answer is now.
 */
function VoidRun({
  runId,
  period,
  entityId,
  onClose,
  onDone,
}: {
  runId: string;
  period: string;
  entityId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const write = useLedgerWrite();
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiErrorBody | undefined>();

  async function submit() {
    setBusy(true);
    setFailure(undefined);
    try {
      await write(api(entityId, `/payroll/runs/${runId}/void`), "POST", {
        reason: reason.trim() || undefined,
      });
      router.refresh();
      onDone();
    } catch (thrown) {
      setFailure(
        thrown instanceof LedgerError
          ? thrown.body
          : { code: "unexpected", message: "Couldn't void this run." },
      );
      setBusy(false);
    }
  }

  return (
    <Modal
      title={`Void payroll ${period}`}
      onClose={onClose}
      footer={
        <>
          <span className="flex-1" />
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void submit()} disabled={busy}>
            {busy ? "Voiding…" : "Void run"}
          </Button>
        </>
      }
    >
      {failure && <ApiError error={failure} />}
      <p className="subtle mt-0">
        A reversing entry is posted on the original pay date and the run is marked void. Nothing is
        deleted — the original entry stays in the books with its reversal beside it.
      </p>
      <TextInput
        value={reason}
        onChange={setReason}
        autoFocus
        maxLength={200}
        placeholder="Why it is being reversed"
        onEnter={() => void submit()}
      />
    </Modal>
  );
}
