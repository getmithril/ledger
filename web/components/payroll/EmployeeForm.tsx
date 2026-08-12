"use client";

// Hiring somebody, and the four fields that takes.
//
// FOUR, because that is all Ason's `Employee` has: a staff number, a first
// name, a last name, and which division they belong to. Everything else people
// expect on an employee form — salary, entry date, AHV number, BVG code — is
// not a property of the person in their model, it is a CASE with a date, which
// is why it is `CaseForm` and not this. That split looks odd for about a minute
// and then explains itself: a name is a fact, a salary is a fact FROM a date,
// and a payroll engine that could not tell them apart could not recalculate
// last March.
//
// So creating somebody here does not make them payable. It makes them exist,
// and the engine immediately says what is still missing — which is the list on
// their page, each row with a button that opens the case that fills it in.
//
// The ledger's own copy of the person is written by the sync afterwards, not by
// this form. These books do not own employee master data; they hold a name, a
// number and a to-do list, refreshed from the engine that owns it.

import { useState } from "react";
import { LedgerError } from "@/lib/ledger/client";
import { Button, Field, TextInput } from "@/components/shell/Page";
import { Modal } from "@/components/shell/Modal";
import { ApiError } from "@/components/ledger/ApiError";
import type { ApiErrorBody } from "@/lib/ledger/types";
import { useAson, useAsonSync, useAsonWrite } from "@/lib/ason/client";
import { itemsOf } from "@/lib/ason/format";
import type { AsonDivision, AsonEmployee } from "@/lib/ason/types";

const EMPLOYEES = "/api/tenants/{tenant}/employees";

export function EmployeeForm({
  /** Their id, when editing. Absent creates. */
  externalId,
  initial,
  onClose,
  onDone,
}: {
  externalId?: string;
  initial?: Partial<AsonEmployee>;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const write = useAsonWrite();
  const runSync = useAsonSync();
  const divisions = useAson<unknown>("/api/tenants/{tenant}/divisions");

  const [identifier, setIdentifier] = useState(initial?.identifier ?? "");
  const [firstName, setFirstName] = useState(initial?.firstName ?? "");
  const [lastName, setLastName] = useState(initial?.lastName ?? "");
  const [division, setDivision] = useState(initial?.divisions?.[0] ?? "");
  const [active, setActive] = useState(initial?.status !== "Inactive");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiErrorBody | undefined>();

  const rows = itemsOf<AsonDivision>(divisions.data);
  const only = rows.length === 1 ? rows[0].id : "";
  const chosenDivision = division || only;

  async function submit() {
    setBusy(true);
    setFailure(undefined);
    try {
      const body = {
        identifier: identifier.trim(),
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        ...(chosenDivision ? { divisions: [chosenDivision] } : {}),
        status: active ? "Active" : "Inactive",
      };

      if (externalId) {
        await write(`${EMPLOYEES}/${encodeURIComponent(externalId)}`, "PUT", body);
      } else {
        await write(EMPLOYEES, "POST", body);
      }

      // The books' copy is refreshed straight away, so the person appears on
      // the employees list with whatever Ason already says is missing for them
      // rather than after somebody remembers to press Refresh.
      try {
        await runSync({ employeesOnly: true });
      } catch {
        // The sync failing does not undo the hire; the list says when it was
        // last refreshed, which is the honest way to show it.
      }

      onDone(
        externalId
          ? `${firstName} ${lastName} updated in Ason.`
          : `${firstName} ${lastName} added in Ason. Anything the engine still needs is on their page.`,
      );
    } catch (thrown) {
      setFailure(
        thrown instanceof LedgerError
          ? thrown.body
          : { code: "unexpected", message: "Ason didn't accept that." },
      );
      setBusy(false);
    }
  }

  const ready = identifier.trim() && firstName.trim() && lastName.trim();

  return (
    <Modal
      title={externalId ? "Edit in Ason" : "Add an employee"}
      onClose={onClose}
      width={520}
      footer={
        <>
          <span className="flex-1" />
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={busy || !ready}>
            {busy ? "Saving…" : externalId ? "Save in Ason" : "Add to the payroll"}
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
        This writes to the payroll engine. What it creates is a person, not a payable one — their
        salary, entry date and social security number are dated cases, and the engine lists the
        ones it still needs as soon as this is saved.
      </p>

      <Field label="Staff number" hint="Ason's `identifier`. Often an email address.">
        <TextInput
          value={identifier}
          onChange={setIdentifier}
          autoFocus={!externalId}
          placeholder="anna.keller@example.com"
        />
      </Field>

      <div className="mt-3 flex gap-3">
        <div className="flex-1">
          <Field label="First name">
            <TextInput value={firstName} onChange={setFirstName} />
          </Field>
        </div>
        <div className="flex-1">
          <Field label="Last name">
            <TextInput value={lastName} onChange={setLastName} />
          </Field>
        </div>
      </div>

      {rows.length > 1 && (
        <div className="mt-3">
          <Field label="Division" hint="Which part of the company they are paid under.">
            <select
              value={chosenDivision}
              onChange={(e) => setDivision(e.target.value)}
              className="w-full"
            >
              <option value="">Choose…</option>
              {rows.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name ?? row.id}
                </option>
              ))}
            </select>
          </Field>
        </div>
      )}

      {externalId && (
        <div className="mt-3">
          <Field label="Status" group>
            <select
              value={active ? "Active" : "Inactive"}
              onChange={(e) => setActive(e.target.value === "Active")}
              className="w-full"
            >
              <option value="Active">Active</option>
              <option value="Inactive">Inactive</option>
            </select>
          </Field>
          <p className="subtle mt-1 mb-0 text-[12px]">
            Inactive is not a leaving date. Ending an employment is a case with a date on it, the
            same as starting one — this only takes them out of the engine&apos;s active list.
          </p>
        </div>
      )}
    </Modal>
  );
}
