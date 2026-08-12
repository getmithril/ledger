"use client";

// One person: what has been booked for them, and what is stopping the next
// month.
//
// STILL NOT A PROFILE. There is no salary field and no address here, because
// those are not facts about these books — they are dated cases in the payroll
// engine. What changed when these screens learned to write is WHERE the fixing
// happens, not who owns the data: a blocker now has a button, and the button
// opens the engine's own form for exactly the case the engine says is missing
// (`components/payroll/CaseForm.tsx`). The write goes to Ason; the copy in
// these books is refreshed from Ason afterwards, which is the same direction
// the data always flowed.
//
// So the rule the old version of this page stated — "fix it there, a change
// here would be overwritten by the next sync" — has not been bent. It has been
// made one click instead of two systems.
//
// The history is DERIVED from the runs rather than stored against the person.
// Their gross for January is on January's run; copying it here as well would
// create two figures that can disagree, and the one on the person would be the
// one nobody remembers to void.

import { use, useState } from "react";
import { PencilSimple, Warning } from "@phosphor-icons/react";
import { useCan, useEntityId, useLedger, useOrganization } from "@/lib/ledger/client";
import { api, href } from "@/lib/ledger/paths";
import { day, instant, money } from "@/lib/ledger/format";
import { Button, Chip, Empty, Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { RowLink, Table, TableSkeleton, Td, Th, Tr } from "@/components/ledger/Table";
import { BackLink, Fact, Facts } from "@/components/ledger/DocumentDetail";
import { useAson, useAsonConnection, useAsonSync } from "@/lib/ason/client";
import { itemsOf } from "@/lib/ason/format";
import type { AsonAvailableCase, AsonEmployee } from "@/lib/ason/types";
import { CaseForm } from "@/components/payroll/CaseForm";
import { EmployeeForm } from "@/components/payroll/EmployeeForm";
import type { PayrollEmployeeDetail } from "@/components/payroll/types";

export default function PayrollEmployeePage({
  params,
}: {
  params: Promise<{ employeeId: string }>;
}) {
  const { employeeId } = use(params);
  const entityId = useEntityId();
  const organization = useOrganization();
  const can = useCan();
  const connection = useAsonConnection();
  const runSync = useAsonSync();

  const result = useLedger<PayrollEmployeeDetail>(
    entityId ? api(entityId, `/payroll/employees/${employeeId}`) : null,
  );
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;
  const person = result.data;
  // `credentials.manage` rather than `books.write`: everything these buttons do
  // is a write to ASON, and what it takes is the ability to read its token.
  const live =
    connection.connected === true && !connection.incomplete && can("credentials.manage");

  // The engine's own record, for the edit form's starting values — the ledger's
  // copy holds a name and a staff number, and writing those back from a partial
  // copy is how a division quietly gets dropped.
  const engine = useAson<AsonEmployee>(
    live && person ? `/api/tenants/{tenant}/employees/${encodeURIComponent(person.external_id)}` : null,
  );

  // Everything that CAN be entered for this person, not only what is missing.
  // Ason answers it per employee, and it is what turns this page from a status
  // board into the place a raise or an absence is entered.
  const available = useAson<unknown>(
    live && person ? "/api/tenants/{tenant}/payrolls/{payroll}/cases/sets" : null,
    person ? { caseType: "Employee", employeeId: person.external_id } : undefined,
  );

  const [editing, setEditing] = useState(false);
  const [openCase, setOpenCase] = useState<{ name: string; displayName?: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);

  /** After anything is written to Ason: refresh the books' copy, then this
   *  page. A blocker that has just been cleared has to disappear from the list
   *  that sent you to fix it, or nobody trusts the list. */
  async function refreshed(message: string) {
    setNote(message);
    setOpenCase(null);
    setEditing(false);
    try {
      await runSync({ employeesOnly: true });
    } catch {
      // The sync is a refresh, not the write. Ason has the change either way.
    }
    result.reload();
    engine.reload();
    available.reload();
  }

  return (
    <Page
      width="wide"
      title={person?.name ?? "…"}
      icon={SECTION_ICONS.payroll}
      description={
        person
          ? person.blocker_count > 0
            ? `${person.blocker_count} thing(s) missing before they can be paid`
            : `${person.history?.length ?? 0} month(s) booked`
          : undefined
      }
      actions={
        <>
          {person && !person.is_active && <Chip>inactive</Chip>}
          {live && person && (
            <Button onClick={() => setEditing(true)}>
              <PencilSimple weight="bold" className="w-3.5 h-3.5" />
              Edit in Ason
            </Button>
          )}
        </>
      }
    >
      {scope && <BackLink href={href(scope, "/payroll/employees")}>All employees</BackLink>}

      {note && <p className="subtle mt-0 mb-4">{note}</p>}

      <Loaded result={result} skeleton={<TableSkeleton cols={5} />}>
        {(data) => (
          <div className="flex flex-col gap-7">
            {/* The blockers first, above the figures. A month that cannot be
                run is more urgent than a month that already was. */}
            {data.blockers.length > 0 && (
              <section
                className="surface px-4 py-3.5"
                style={{ borderColor: "color-mix(in oklab, var(--amber) 45%, var(--rule))" }}
              >
                <p className="m-0 text-[14px] font-medium flex items-center gap-2">
                  <Warning weight="duotone" className="w-4 h-4" style={{ color: "var(--amber)" }} />
                  {data.name} cannot be paid yet
                </p>
                <p className="subtle m-0 mt-1">
                  {live
                    ? "The payroll engine is missing the following. Each opens Ason's own form for it; the answer is stored there and these books pick it up on the next refresh."
                    : "The payroll engine is missing the following. Fix it there — these books hold a copy that the next sync overwrites."}
                </p>
                <ul className="m-0 mt-2.5 pl-0 list-none flex flex-col gap-1.5">
                  {data.blockers.map((blocker) => (
                    <li key={blocker.name} className="text-[13px] flex items-center gap-2">
                      <span className="flex-1">{blocker.display_name ?? blocker.name}</span>
                      {live && (
                        <Button
                          onClick={() =>
                            setOpenCase({ name: blocker.name, displayName: blocker.display_name })
                          }
                        >
                          Fix
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <Facts>
              <Fact label="Staff number">{data.identifier ?? "—"}</Fact>
              <Fact label="Status">{data.is_active ? "Active" : "Inactive"}</Fact>
              {data.provider && (
                <Fact label="Master data in">
                  <span className="capitalize">{data.provider}</span>
                </Fact>
              )}
              <Fact label="Engine id">
                <code className="text-[12px]">{data.external_id}</code>
              </Fact>
              <Fact label="Last synced">
                {data.synced_at ? instant(data.synced_at) : "Never"}
              </Fact>
            </Facts>

            {live && <EnterCase available={itemsOf<AsonAvailableCase>(available.data)} onOpen={setOpenCase} />}

            <section>
              <h2 className="eyebrow mb-2">What has been booked</h2>
              {data.history.length === 0 ? (
                <Empty
                  title="No months booked yet"
                  hint="This person has not appeared in a posted payroll run. They may be new, or the month may not have been synced."
                />
              ) : (
                <Table
                  head={
                    <>
                      <Th width={110}>Period</Th>
                      <Th width={120}>Pay date</Th>
                      <Th num width={130}>
                        Gross
                      </Th>
                      <Th num width={140}>
                        Employer cost
                      </Th>
                      <Th num width={130}>
                        Deductions
                      </Th>
                      <Th num width={130}>
                        Net
                      </Th>
                    </>
                  }
                >
                  {data.history.map((month, i) => (
                    <Tr key={month.run} index={i}>
                      <Td>
                        {scope ? (
                          <RowLink href={href(scope, `/payroll/${month.run}`)}>
                            {month.period}
                          </RowLink>
                        ) : (
                          month.period
                        )}
                      </Td>
                      <Td muted>{day(month.pay_date)}</Td>
                      <Td num>{money(month.gross, month.currency)}</Td>
                      <Td num>{money(month.employer_cost, month.currency)}</Td>
                      <Td num>{money(month.deductions, month.currency)}</Td>
                      <Td num>{money(month.net, month.currency)}</Td>
                    </Tr>
                  ))}
                </Table>
              )}
            </section>

            {/* The most recent month's wage types, as reported. Only the latest,
                because the question this answers — "what made up their pay" —
                is asked about the month you are looking at, and twelve of these
                stacked is a payslip register nobody asked for. */}
            {data.history[0] && (
              <section>
                <h2 className="eyebrow mb-2">
                  {data.history[0].period}, wage type by wage type
                </h2>
                <Table
                  cols={[110, undefined, 150, 110, 140]}
                  head={
                    <>
                      <Th width={110}>Code</Th>
                      <Th>Wage type</Th>
                      <Th width={150}>Kind</Th>
                      <Th width={110}>Account</Th>
                      <Th num width={140}>
                        Amount
                      </Th>
                    </>
                  }
                >
                  {data.history[0].components.map((component, i) => (
                    <Tr key={`${component.code}-${i}`} index={i}>
                      <Td mono>{component.code}</Td>
                      <Td>{component.name}</Td>
                      <Td muted>
                        {component.kind === "ignore" ? (
                          <Chip>not booked</Chip>
                        ) : (
                          component.kind.replace(/_/g, " ")
                        )}
                      </Td>
                      <Td mono muted>
                        {component.account_code ?? "—"}
                      </Td>
                      <Td num>{money(component.amount, data.history[0].currency)}</Td>
                    </Tr>
                  ))}
                </Table>
                {data.note && <p className="subtle mt-3">{data.note}</p>}
              </section>
            )}

            {openCase && (
              <CaseForm
                caseName={openCase.name}
                displayName={openCase.displayName}
                employeeId={data.external_id}
                onClose={() => setOpenCase(null)}
                onDone={(message) => void refreshed(message)}
              />
            )}

            {editing && (
              <EmployeeForm
                externalId={data.external_id}
                initial={
                  engine.data ?? {
                    identifier: data.identifier,
                    firstName: data.first_name,
                    lastName: data.last_name,
                    status: data.is_active ? "Active" : "Inactive",
                  }
                }
                onClose={() => setEditing(false)}
                onDone={(message) => void refreshed(message)}
              />
            )}
          </div>
        )}
      </Loaded>
    </Page>
  );
}

/**
 * Everything that can be entered for this person — a raise, an absence, a
 * leaving date — from the engine's own list of available cases.
 *
 * A `<select>` rather than a list of buttons, because their regulation offers
 * dozens per employee and a wall of them would bury the blockers above, which
 * are the ones that are actually urgent. The blockers are a to-do list; this is
 * the drawer everything else lives in.
 */
function EnterCase({
  available,
  onOpen,
}: {
  available: AsonAvailableCase[];
  onOpen: (chosen: { name: string; displayName?: string }) => void;
}) {
  const [chosen, setChosen] = useState("");
  const [search, setSearch] = useState("");
  if (available.length === 0) return null;

  // A FILTER, because the list is 497 long.
  //
  // That is not a misconfiguration — a Swissdec regulation carries a case for
  // every fact a Swiss payroll can hold, and the engine offers all of them for
  // an employee. A dropdown of 497 is technically complete and practically a
  // wall, and the thing somebody is doing here is looking for one they can
  // already name: "address", "salary", "absence".
  //
  // The match is over BOTH names. The display name is what a person reads, and
  // the technical name is what an error message quotes at them — after a
  // refusal naming `CH.Swissdec.EmployeeAddressCountry`, the useful search box
  // is the one that finds it by that.
  const needle = search.trim().toLowerCase();
  const sorted = [...available]
    .filter(
      (one) =>
        needle === "" ||
        (one.displayName ?? "").toLowerCase().includes(needle) ||
        one.name.toLowerCase().includes(needle),
    )
    .sort((a, b) => (a.displayName ?? a.name).localeCompare(b.displayName ?? b.name));
  const found = sorted.find((one) => one.name === chosen);

  return (
    <section>
      <h2 className="eyebrow mb-2">Enter something in Ason</h2>
      <div className="field mb-2 max-w-[620px]">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={`Search ${available.length} cases — address, salary, absence…`}
          aria-label="Search the cases Ason offers"
        />
      </div>
      <div className="flex items-end gap-2 max-w-[620px]">
        <select
          value={chosen}
          onChange={(e) => setChosen(e.target.value)}
          className="flex-1"
          aria-label="Which case to enter"
        >
          <option value="">
            {sorted.length === available.length
              ? "Choose a case…"
              : `${sorted.length} of ${available.length} match`}
          </option>
          {sorted.map((one) => (
            <option key={one.name} value={one.name}>
              {one.displayName ?? one.name}
            </option>
          ))}
        </select>
        <Button
          variant="primary"
          disabled={!found}
          onClick={() => found && onOpen({ name: found.name, displayName: found.displayName })}
        >
          Open
        </Button>
      </div>
      <p className="subtle mt-2 mb-0">
        A salary change, an absence, a leaving date. Every one is a dated change in the engine, so
        entering it here does not alter a month that is already closed — it changes what the next
        recalculation produces.
      </p>
    </section>
  );
}
