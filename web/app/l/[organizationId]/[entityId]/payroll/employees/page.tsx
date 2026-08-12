"use client";

// Who is on the payroll, and who cannot be paid.
//
// The second half of that sentence is why the screen exists. A list of names is
// something the payroll engine already has and keeps better than we ever could
// — contracts, allowances, the dated case history behind every figure — and
// copying it here would produce a second copy that goes stale. What does not
// live over there is the bookkeeping question: is anything standing between
// this month and being closed?
//
// Ason answers that per person, in plain language, and the answers are real
// work: "Enter social security number", "Upload passport/identity card (ID)",
// "Enter payment details". So the list opens on the BLOCKED, sorts them to the
// top, and counts them in the heading — the same shape as the banking screen
// opening on unmatched lines. A payroll list that opened on everybody would
// make you find the work; this one starts you in it.
//
// NOTHING ON THIS SCREEN EDITS THE ROWS, and that is still deliberate: the
// rows are a copy, refreshed from the engine, and an edit here would be
// overwritten by the next sync. What the buttons do instead is write to the
// ENGINE and then refresh the copy — hiring somebody creates them in Ason, and
// the blockers each person is waiting on are fixed on their own page, in the
// engine's own form for the case it says is missing.
//
// So the direction of the data has not changed. Only the number of systems
// somebody has to have open has.

import { useState } from "react";
import Link from "next/link";
import { ArrowClockwise, Plus } from "@phosphor-icons/react";
import {
  LedgerError,
  useCan,
  useOrganization,
  useEntityId,
  useLedger,
  qs,
} from "@/lib/ledger/client";
import { api, href } from "@/lib/ledger/paths";
import { count, instant } from "@/lib/ledger/format";
import type { ApiErrorBody } from "@/lib/ledger/types";
import { Button, Chip, Empty, Page, Stat } from "@/components/shell/Page";
import { ApiError } from "@/components/ledger/ApiError";
import { useAsonConnection, useAsonSync } from "@/lib/ason/client";
import { EmployeeForm } from "@/components/payroll/EmployeeForm";
import { NotConnected } from "@/components/payroll/NotConnected";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { RowLink, Table, TableSkeleton, Td, Th, Tr } from "@/components/ledger/Table";
import { FilterBar } from "@/components/ledger/FilterBar";
import { BackLink } from "@/components/ledger/DocumentDetail";
import type { PayrollEmployeeList } from "@/components/payroll/types";

export default function PayrollEmployeesPage() {
  const entityId = useEntityId();
  const organization = useOrganization();
  const can = useCan();
  const connection = useAsonConnection();
  const runSync = useAsonSync();
  const [blocked, setBlocked] = useState<string | undefined>(undefined);

  const result = useLedger<PayrollEmployeeList>(
    entityId ? api(entityId, `/payroll/employees${qs({ blocked })}`) : null,
  );
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;
  const summary = result.data?.summary;
  // Operating Ason means holding its token, and reading a stored credential is
  // `credentials.manage` — so that, and not `books.write`, is what these buttons
  // turn on. A bookkeeper sees the list; an owner can add to it.
  const live =
    connection.connected === true && !connection.incomplete && can("credentials.manage");

  const [hiring, setHiring] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [failure, setFailure] = useState<ApiErrorBody | undefined>();

  async function refresh() {
    setBusy(true);
    setFailure(undefined);
    setNote(null);
    try {
      const report = await runSync({ employeesOnly: true });
      setNote(
        `Refreshed from Ason: ${report.employees.seen} on the payroll, ${report.employees.blocked} blocked.`,
      );
      result.reload();
    } catch (thrown) {
      setFailure(
        thrown instanceof LedgerError
          ? thrown.body
          : { code: "unexpected", message: "Couldn't refresh from Ason." },
      );
    }
    setBusy(false);
  }

  return (
    <Page
      title="Payroll employees"
      icon={SECTION_ICONS.payroll}
      description={
        summary
          ? `${count(summary.total, "person", "people")} · ${summary.blocked} blocked`
          : "Who is on the payroll, and what stands between them and being paid."
      }
      width="full"
      actions={
        <>
          <FilterBar
            label="Show"
            value={blocked}
            onChange={setBlocked}
            options={[
              { value: undefined, label: "Everyone" },
              { value: "true", label: "Blocked" },
            ]}
          />
          {live && (
            <>
              <Button onClick={() => void refresh()} disabled={busy}>
                <ArrowClockwise weight="bold" className="w-3.5 h-3.5" />
                {busy ? "Refreshing…" : "Refresh"}
              </Button>
              <Button variant="primary" onClick={() => setHiring(true)} disabled={busy}>
                <Plus weight="bold" className="w-3.5 h-3.5" />
                Add employee
              </Button>
            </>
          )}
        </>
      }
    >
      {scope && <BackLink href={href(scope, "/payroll")}>All payroll runs</BackLink>}

      {failure && (
        <div className="mb-4">
          <ApiError error={failure} />
        </div>
      )}
      {note && <p className="subtle mt-0 mb-4">{note}</p>}

      {/* A line rather than a panel, and only over rows that exist: the people
          below are a real copy with a real date on it, and the engine being
          disconnected changes what you can DO to them, not whether they are
          worth reading. */}
      {(connection.connected === false || connection.incomplete) &&
        (result.data?.data.length ?? 0) > 0 && (
          <div className="mb-4">
            <NotConnected compact incomplete={connection.incomplete} />
          </div>
        )}

      {hiring && (
        <EmployeeForm
          onClose={() => setHiring(false)}
          onDone={(message) => {
            setHiring(false);
            setNote(message);
            result.reload();
          }}
        />
      )}

      <Loaded result={result} skeleton={<TableSkeleton cols={4} />}>
        {(data) =>
          data.data.length === 0 ? (
            <Empty
              title={blocked ? "Nobody is blocked" : "No employees synced yet"}
              hint={
                blocked
                  ? "Every person the payroll engine knows about has what it needs to pay them."
                  : connection.connected === false
                    ? "These books do not own employee master data — they hold a copy, refreshed from the payroll engine. Connect Ason and the people appear."
                    : "Nobody has been synced yet. Refresh to pull them from Ason, or add the first person to the payroll."
              }
              action={
                scope &&
                !blocked &&
                connection.connected === false && (
                  <Link
                    href={href(scope, "/payroll/connect")}
                    className="btn-primary inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-[13px] font-medium no-underline"
                  >
                    Connect Ason
                  </Link>
                )
              }
            />
          ) : (
            <>
              {summary && (
                <div className="grid grid-cols-3 gap-3 mb-4">
                  <Stat label="On the payroll" value={String(summary.total)} />
                  <Stat label="Active" value={String(summary.active)} />
                  <Stat
                    label="Cannot be paid"
                    value={String(summary.blocked)}
                    tone={summary.blocked > 0 ? "warn" : "default"}
                    sub={
                      summary.blocked > 0
                        ? live
                          ? "Open a person to fix what the engine is waiting for"
                          : "Fixed in the payroll engine, then synced"
                        : undefined
                    }
                  />
                </div>
              )}

              <Table
                cols={[220, 200, undefined, 150]}
                head={
                  <>
                    <Th>Name</Th>
                    <Th>Staff number</Th>
                    <Th>Missing before they can be paid</Th>
                    <Th width={150}>Last synced</Th>
                  </>
                }
              >
                {data.data.map((person, i) => (
                  <Tr
                    key={person.id}
                    index={i}
                    href={scope ? href(scope, `/payroll/employees/${person.id}`) : undefined}
                  >
                    <Td>
                      {scope ? (
                        <RowLink href={href(scope, `/payroll/employees/${person.id}`)}>
                          {person.name}
                        </RowLink>
                      ) : (
                        person.name
                      )}
                      {!person.is_active && (
                        <span className="ml-2">
                          <Chip>inactive</Chip>
                        </span>
                      )}
                    </Td>
                    <Td muted>{person.identifier ?? "—"}</Td>
                    <Td>
                      {person.blockers.length === 0 ? (
                        <span style={{ color: "var(--steel)" }}>Nothing</span>
                      ) : (
                        <span className="flex flex-wrap gap-1">
                          {person.blockers.map((blocker) => (
                            <Chip key={blocker.name} tone="warn">
                              {blocker.display_name ?? blocker.name}
                            </Chip>
                          ))}
                        </span>
                      )}
                    </Td>
                    <Td muted>
                      {/* Null means never synced, which is not the same as
                          "nothing missing" — see the API's own note. */}
                      {person.synced_at ? (
                        instant(person.synced_at)
                      ) : (
                        <span className="inline-flex items-center gap-1">
                          <ArrowClockwise className="w-3 h-3" weight="bold" />
                          never
                        </span>
                      )}
                    </Td>
                  </Tr>
                ))}
              </Table>

              {data.hint && <p className="subtle mt-3">{data.hint}</p>}
            </>
          )
        }
      </Loaded>
    </Page>
  );
}
