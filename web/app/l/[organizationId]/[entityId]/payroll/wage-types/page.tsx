"use client";

// Where a wage type books — the module's only real configuration, and until now
// the one thing it had no screen for.
//
// THE ORDINARY CASE IS AN EMPTY TABLE, and the screen has to say so loudly
// enough that nobody starts filling it in. Swissdec numbers its wage types to a
// convention and the ledger ships that convention, so 5010 is the employee's
// AHV contribution in every Swiss tenant and books correctly with nothing
// configured. A row here is an EXCEPTION: employer contributions to 5700 rather
// than 5000, or a wage type the company invented.
//
// WHAT A ROW ACTUALLY DECIDES is the `kind`, not the account. Every payroll
// engine reports every figure as a positive number — a salary of 8 500 and an
// AHV deduction of 450 look identical on the wire — so the kind is the only
// thing that says which side of the books a figure lands on, and getting it
// wrong is how a deduction ends up as an expense. The account is the easy half.
//
// The kinds, their descriptions and their default accounts are read from the
// API's own response rather than restated here. `GET /payroll/wage-types`
// carries a `kinds` array written for a machine reader integrating against it,
// and that documentation is better than a copy of it in this file that goes
// stale the day a kind changes.

import { useState } from "react";
import { Plus, Trash } from "@phosphor-icons/react";
import {
  LedgerError,
  useCan,
  useEntityId,
  useLedger,
  useLedgerWrite,
  useOrganization,
} from "@/lib/ledger/client";
import { api, href } from "@/lib/ledger/paths";
import { humanize } from "@/lib/ledger/format";
import type { ApiErrorBody } from "@/lib/ledger/types";
import { Button, Chip, Empty, Field, Page, TextInput } from "@/components/shell/Page";
import { Modal } from "@/components/shell/Modal";
import { SECTION_ICONS } from "@/components/shell/sections";
import { ApiError } from "@/components/ledger/ApiError";
import { Loaded } from "@/components/ledger/Loaded";
import { Table, TableSkeleton, Td, Th, Tr } from "@/components/ledger/Table";
import { BackLink } from "@/components/ledger/DocumentDetail";
import { useAson, useAsonConnection } from "@/lib/ason/client";
import { itemsOf } from "@/lib/ason/format";

/** One override, as `GET /payroll/wage-types` returns it. */
type WageType = {
  id: string;
  code: string;
  name: string;
  kind: string;
  posts: "debit" | "credit" | "both" | "none";
  account_code?: string;
  contra_account_code?: string;
  is_active: boolean;
};

type WageTypeList = {
  data: WageType[];
  /** The API documenting its own enum: what each kind does to the books, and
   *  which account role it falls back to. Rendered, not paraphrased. */
  kinds: { kind: string; posts: string; description: string; default_account: string | null }[];
  hint?: string;
};

/** Ason's own list of the wage types switched on for this payroll — the codes
 *  worth overriding, so nobody has to type one from memory. */
type AsonWageType = { wageTypeNumber?: number; name?: string; displayName?: string };

const POSTS_LABEL: Record<string, string> = {
  debit: "debit",
  credit: "credit",
  both: "both sides",
  none: "not booked",
};

export default function WageTypesPage() {
  const entityId = useEntityId();
  const organization = useOrganization();
  const can = useCan();
  const connection = useAsonConnection();
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;

  const result = useLedger<WageTypeList>(
    entityId ? api(entityId, "/payroll/wage-types") : null,
  );

  // Only for the picker. A payroll that is not connected still maps wage types
  // — the mapping is a fact about these books — so this is an aid and never a
  // requirement.
  const master = useAson<unknown>(
    connection.connected && !connection.incomplete
      ? "/api/tenants/{tenant}/payrolls/{payroll}/wagetypemaster"
      : null,
  );

  const [editing, setEditing] = useState<WageType | "new" | null>(null);
  const [failure, setFailure] = useState<ApiErrorBody | undefined>();

  return (
    <Page
      title="Wage types"
      icon={SECTION_ICONS.payroll}
      width="full"
      description="Where each of the engine's codes books. Usually empty — Swissdec's numbering needs no setup."
      actions={
        can("books.write") && (
          <Button variant="primary" onClick={() => setEditing("new")}>
            <Plus weight="bold" className="w-3.5 h-3.5" />
            Override a code
          </Button>
        )
      }
    >
      {scope && <BackLink href={href(scope, "/payroll")}>All payroll runs</BackLink>}

      {failure && (
        <div className="mb-4">
          <ApiError error={failure} />
        </div>
      )}

      <Loaded result={result} skeleton={<TableSkeleton cols={5} />}>
        {(data) => (
          <div className="flex flex-col gap-6">
            {data.data.length === 0 ? (
              <Empty
                title="Nothing overridden"
                hint={
                  data.hint ??
                  "Swissdec's own wage type numbers are understood without any setup, so an ordinary Swiss payroll maps nothing by hand."
                }
              />
            ) : (
              <Table
                head={
                  <>
                    <Th width={110}>Code</Th>
                    <Th>Name</Th>
                    <Th width={170}>Kind</Th>
                    <Th width={110}>Posts</Th>
                    <Th width={120}>Account</Th>
                    <Th width={120}>Contra</Th>
                    <Th width={90} />
                  </>
                }
              >
                {data.data.map((row, i) => (
                  <Tr key={row.id} index={i}>
                    <Td mono>{row.code}</Td>
                    <Td>
                      {can("books.write") ? (
                        <button
                          type="button"
                          className="link bg-transparent border-none p-0 cursor-pointer font-medium text-[13px]"
                          onClick={() => setEditing(row)}
                        >
                          {row.name}
                        </button>
                      ) : (
                        row.name
                      )}
                      {!row.is_active && (
                        <span className="ml-2">
                          <Chip>inactive</Chip>
                        </span>
                      )}
                    </Td>
                    <Td muted>{humanize(row.kind)}</Td>
                    <Td>
                      <Chip tone={row.posts === "both" ? "warn" : row.posts === "none" ? "default" : "accent"}>
                        {POSTS_LABEL[row.posts] ?? row.posts}
                      </Chip>
                    </Td>
                    <Td mono muted>
                      {row.account_code ?? "—"}
                    </Td>
                    <Td mono muted>
                      {row.contra_account_code ?? "—"}
                    </Td>
                    <Td>
                      {can("books.write") && (
                        <span className="flex justify-end">
                          <Remove
                            code={row.code}
                            onFailure={setFailure}
                            onDone={() => result.reload()}
                          />
                        </span>
                      )}
                    </Td>
                  </Tr>
                ))}
              </Table>
            )}

            <section>
              <h2 className="eyebrow mb-2">What each kind does to the books</h2>
              <Table
                head={
                  <>
                    <Th width={170}>Kind</Th>
                    <Th width={110}>Posts</Th>
                    <Th>What it means</Th>
                    <Th width={200}>Account when you name none</Th>
                  </>
                }
              >
                {data.kinds.map((kind, i) => (
                  <Tr key={kind.kind} index={i}>
                    <Td mono>{kind.kind}</Td>
                    <Td muted>{POSTS_LABEL[kind.posts] ?? kind.posts}</Td>
                    <Td muted>{kind.description}</Td>
                    <Td mono muted>
                      {kind.default_account ?? "—"}
                    </Td>
                  </Tr>
                ))}
              </Table>
              <p className="subtle mt-3">
                A code that is not in the table above still books, by Swissdec&apos;s numbering. A
                code outside that convention refuses the whole run and names itself, because an
                unrecognised wage type is a decision rather than a default.
              </p>
            </section>

            {editing && (
              <WageTypeForm
                existing={editing === "new" ? undefined : editing}
                kinds={data.kinds}
                suggestions={itemsOf<AsonWageType>(master.data)}
                onClose={() => setEditing(null)}
                onDone={() => {
                  setEditing(null);
                  result.reload();
                }}
              />
            )}
          </div>
        )}
      </Loaded>
    </Page>
  );
}

// -------------------------------------------------------------------- form

function WageTypeForm({
  existing,
  kinds,
  suggestions,
  onClose,
  onDone,
}: {
  existing?: WageType;
  kinds: WageTypeList["kinds"];
  suggestions: AsonWageType[];
  onClose: () => void;
  onDone: () => void;
}) {
  const entityId = useEntityId();
  const write = useLedgerWrite();

  const [code, setCode] = useState(existing?.code ?? "");
  const [name, setName] = useState(existing?.name ?? "");
  const [kind, setKind] = useState(existing?.kind ?? "earning");
  const [account, setAccount] = useState(existing?.account_code ?? "");
  const [contra, setContra] = useState(existing?.contra_account_code ?? "");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiErrorBody | undefined>();

  const chosen = kinds.find((k) => k.kind === kind);

  async function submit() {
    if (!entityId) return;
    setBusy(true);
    setFailure(undefined);
    try {
      await write(api(entityId, "/payroll/wage-types"), "POST", {
        code: code.trim(),
        name: name.trim() || code.trim(),
        kind,
        // Empty means "the role default", which the API fills in and states in
        // its own response — sending "" would be a request to resolve an
        // account with no code.
        ...(kind !== "ignore" && account.trim() ? { account: account.trim() } : {}),
        ...(kind === "employer_cost" && contra.trim() ? { contra_account: contra.trim() } : {}),
      });
      onDone();
    } catch (thrown) {
      setFailure(
        thrown instanceof LedgerError
          ? thrown.body
          : { code: "unexpected", message: "Couldn't save that mapping." },
      );
      setBusy(false);
    }
  }

  return (
    <Modal
      title={existing ? `Wage type ${existing.code}` : "Override a wage type"}
      onClose={onClose}
      width={520}
      footer={
        <>
          <span className="flex-1" />
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={busy || !code.trim()}>
            {busy ? "Saving…" : existing ? "Save" : "Add override"}
          </Button>
        </>
      }
    >
      {failure && (
        <div className="mb-3">
          <ApiError error={failure} />
        </div>
      )}

      <p className="subtle mt-0">
        The mapping is an upsert, keyed on the code: saving the same code again changes where it
        books. Runs already posted keep the account they used.
      </p>

      <Field label="Code" hint="The engine's own wage type number, e.g. 5010.">
        <TextInput
          value={code}
          onChange={setCode}
          autoFocus={!existing}
          maxLength={60}
          placeholder="5010"
        />
      </Field>
      {suggestions.length > 0 && !existing && (
        <p className="subtle mt-1 mb-0 text-[12px]">
          On this payroll Ason has{" "}
          {suggestions
            .slice(0, 6)
            .map((w) => String(w.wageTypeNumber ?? ""))
            .filter(Boolean)
            .join(", ")}
          {suggestions.length > 6 ? ` and ${suggestions.length - 6} more.` : "."}
        </p>
      )}

      <div className="mt-3">
        <Field label="Name" hint="What it is called on a payslip.">
          <TextInput value={name} onChange={setName} maxLength={200} placeholder="Monatslohn" />
        </Field>
      </div>

      <div className="mt-3">
        <Field label="Kind" hint={chosen?.description}>
          <select value={kind} onChange={(e) => setKind(e.target.value)} className="w-full">
            {kinds
              // The legacy kind is still accepted by the API for rows written
              // before it was removed; offering it on a new mapping would be
              // offering a decision nobody should make again.
              .filter((k) => k.kind !== "employer_liability")
              .map((k) => (
                <option key={k.kind} value={k.kind}>
                  {humanize(k.kind)} — {POSTS_LABEL[k.posts] ?? k.posts}
                </option>
              ))}
          </select>
        </Field>
      </div>

      {kind !== "ignore" && (
        <div className="mt-3">
          <Field
            label="Account"
            hint={`Code, id or role. Empty uses ${chosen?.default_account ?? "the role default"}.`}
          >
            <TextInput value={account} onChange={setAccount} placeholder="5700" />
          </Field>
        </div>
      )}

      {kind === "employer_cost" && (
        <div className="mt-3">
          <Field
            label="Contra account"
            hint="Where the employer's share is owed once expensed. One figure books both sides."
          >
            <TextInput value={contra} onChange={setContra} placeholder="role:payroll_liabilities" />
          </Field>
        </div>
      )}
    </Modal>
  );
}

function Remove({
  code,
  onFailure,
  onDone,
}: {
  code: string;
  onFailure: (error: ApiErrorBody | undefined) => void;
  onDone: () => void;
}) {
  const entityId = useEntityId();
  const write = useLedgerWrite();
  const [busy, setBusy] = useState(false);

  return (
    <Button
      variant="danger"
      label={`Remove the override for ${code}`}
      disabled={busy}
      onClick={() => {
        void (async () => {
          if (!entityId) return;
          setBusy(true);
          onFailure(undefined);
          try {
            await write(api(entityId, `/payroll/wage-types/${encodeURIComponent(code)}`), "DELETE");
            onDone();
          } catch (thrown) {
            onFailure(
              thrown instanceof LedgerError
                ? thrown.body
                : { code: "unexpected", message: "Couldn't remove that override." },
            );
          }
          setBusy(false);
        })();
      }}
    >
      <Trash weight="bold" className="w-3.5 h-3.5" />
    </Button>
  );
}
