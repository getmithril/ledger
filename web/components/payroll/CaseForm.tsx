"use client";

// The form Ason draws, drawn here.
//
// This is the one component that makes the payroll screens WRITE rather than
// display: a salary, an AHV number, an entry date, a sickness absence — in
// Ason's model every one of those is a CASE, and putting one in is a CASE
// CHANGE. So a single form covers all of them, and it covers the ones their
// regulation gains next release too.
//
// HOW IT KNOWS WHAT TO ASK. It does not. Two calls, and the engine answers both:
//
//   POST …/cases/sets/{caseName}?employeeId=…   BUILD. Returns the case with
//                                               its fields, their value types,
//                                               their defaults and their date
//                                               rules, already resolved for
//                                               this person on this date.
//   POST …/cases/sets                           ADD. One dated change, with a
//                                               reason, exactly as their own UI
//                                               would submit it.
//
// A hand-written form per case would be a copy of a Swissdec regulation inside
// a bookkeeping app — hundreds of fields, revised every certification, and
// wrong the first time a canton changes something. This asks instead.
//
// NOTHING IS EDITED IN PLACE, and that is their model rather than a limitation
// of this form: a change is a new value with a start date, which is what lets a
// payroll be recalculated for a month somebody has already looked at. So the
// verb on the button is "Submit change", never "Save".
//
// VALUES GO AS JSON IN A STRING — `"8500"`, `"\"CH\""`, `"true"` — because that
// is what their `value` field holds. `toJsonValue` is the only place that
// encoding is written down.

import { useEffect, useMemo, useState } from "react";
import { LedgerError } from "@/lib/ledger/client";
import { Button, Field } from "@/components/shell/Page";
import { Modal } from "@/components/shell/Modal";
import { ApiError } from "@/components/ledger/ApiError";
import type { ApiErrorBody } from "@/lib/ledger/types";
import { today } from "@/lib/ledger/format";
import { useAson, useAsonWrite } from "@/lib/ason/client";
import {
  fromJsonValue,
  itemsOf,
  lookupOptions,
  toJsonValue,
  toUtcInstant,
  valueError,
} from "@/lib/ason/format";
import type { AsonCaseFieldSet, AsonCaseSet, AsonLookupData } from "@/lib/ason/types";
import { FIELD_HINTS, FIELD_LOOKUPS } from "@/lib/ason/swissdec";

const CASES = "/api/tenants/{tenant}/payrolls/{payroll}/cases/sets";
const LOOKUPS = "/api/tenants/{tenant}/payrolls/{payroll}/lookups/values";
const PAYROLL = "/api/tenants/{tenant}/payrolls/{payroll}";

/** A date, or nothing. Their `defaultStart` may be an EXPRESSION rather than a
 *  date — the regulation computes it — and putting `Employee.EntryDate + 1` in
 *  a date input produces a control that reads as broken. */
function asDate(value: string | undefined): string {
  if (!value) return "";
  const found = /^(\d{4}-\d{2}-\d{2})/.exec(value);
  return found ? found[1] : "";
}

export function CaseForm({
  caseName,
  displayName,
  employeeId,
  onClose,
  onDone,
}: {
  caseName: string;
  displayName?: string;
  /** Absent for a company-level case. Employee cases are the ones that clear a
   *  blocker, so this is nearly always set. */
  employeeId?: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const write = useAsonWrite();

  // THE DIVISION, WITHOUT WHICH NOTHING CAN BE STORED.
  //
  // Every field on an employee case is `valueScope: Local`, and a local value
  // belongs to a division — so a case change that names none is accepted by
  // their validation and then dies in their persistence layer with a 500:
  // "Missing case value division on case field: …". Their schema mentions it
  // as "mandatory for case values with local value scope" on a field nobody
  // reading the case model would think to look at.
  //
  // The PAYROLL's division rather than the employee's: an employee may belong
  // to several, and the one that disambiguates is the payroll the change is
  // being made through. `divisionId` on the change overrides every value's,
  // which is why it is set once here rather than on each of them.
  const payroll = useAson<{ divisionId?: string }>(PAYROLL);

  const [built, setBuilt] = useState<AsonCaseSet | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [starts, setStarts] = useState<Record<string, string>>({});
  const [ends, setEnds] = useState<Record<string, string>>({});
  const [caseStart, setCaseStart] = useState(today());
  const [caseEnd, setCaseEnd] = useState("");
  /** The one date the form asks for when the fields would otherwise each ask
   *  their own, and the toggle that hands them back. See `startFor` below. */
  const [sharedStart, setSharedStart] = useState(today());
  const [sharedEnd, setSharedEnd] = useState("");
  const [perField, setPerField] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiErrorBody | undefined>();

  // Every lookup on the payroll, once, so a field whose values come from a
  // table (cantons, BVG codes, tariff codes) gets a select instead of a box to
  // guess into. Fetched for the whole payroll rather than per field, because
  // one request that occasionally returns more than is needed beats one request
  // per control — and if their API refuses it, every affected field quietly
  // falls back to a text box.
  // THE LOOKUPS THIS CASE NEEDS, IN ONE CALL, ONCE THE CASE IS BUILT.
  //
  // `lookupNames` is documented as optional and is not: asking without it
  // answers `400 "Missing lookup names"`. Asking with a comma-separated list is
  // worse — 200, with a single row of nulls — so the names are REPEATED,
  // `?lookupNames=A&lookupNames=B`, which is the one form their model binder
  // actually reads.
  //
  // Both of those cost a real payroll: sex, language and nationality are
  // enumerations in Swissdec (nationality is ISO 3166), and a field whose
  // lookup fails to load silently becomes a box to type prose into. That is
  // how "Spanish" gets typed where the engine wants "ES".
  // THE ENGINE'S OWN BINDING FIRST, and ours only where it declares none. Their
  // regulation binds nationality to a table and leaves canton and country as
  // bare strings; `lib/ason/swissdec.ts` fills those two in and says why. A
  // field that gains real settings later silently stops using ours.
  const settingsFor = (field: AsonCaseFieldSet) =>
    field.lookupSettings ?? FIELD_LOOKUPS[field.name];

  const needed = [
    ...new Set(
      (built?.fields ?? [])
        .map((field) => settingsFor(field)?.lookupName)
        .filter((name): name is string => Boolean(name)),
    ),
  ].sort();

  const lookups = useAson<unknown>(needed.length > 0 ? LOOKUPS : null, {
    lookupNames: needed,
  });
  const lookupsByName = useMemo(() => {
    const map = new Map<string, AsonLookupData>();
    for (const data of itemsOf<AsonLookupData>(lookups.data)) {
      if (data.name) map.set(data.name, data);
    }
    return map;
  }, [lookups.data]);

  /** The options for one field, and whether the engine owes us a list it did
   *  not give. `missing` is what turns a silent degradation into a sentence. */
  const optionsFor = (field: AsonCaseFieldSet) => {
    const settings = settingsFor(field);
    if (!settings?.lookupName) return { options: [], missing: false };
    const data = lookupsByName.get(settings.lookupName);
    if (!data) return { options: [], missing: !lookups.loading };
    const options = lookupOptions(data, settings);
    return { options, missing: options.length === 0 };
  };

  // BUILD, once, on open. A POST that reads: their API builds a case by
  // running the regulation's build expression, which is why it cannot be a GET
  // and why the result is specific to this person on this date.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setFailure(undefined);
      try {
        // No body at all, rather than `{}`: their build endpoint takes an
        // OPTIONAL case change setup, and an empty object is a setup missing
        // its required `case` — which is a validation error where sending
        // nothing is the documented "just build it" call.
        const answer = (await write(
          `${CASES}/${encodeURIComponent(caseName)}`,
          "POST",
          undefined,
          employeeId ? { employeeId } : undefined,
        )) as AsonCaseSet | null;
        if (cancelled || !answer) return;

        setBuilt(answer);
        setValues(
          Object.fromEntries(
            (answer.fields ?? []).map((field) => [
              field.name,
              fromJsonValue(field.value ?? field.defaultValue),
            ]),
          ),
        );
        const startOf = (field: AsonCaseFieldSet) =>
          asDate(field.start) || asDate(field.defaultStart) || today();
        setStarts(Object.fromEntries((answer.fields ?? []).map((f) => [f.name, startOf(f)])));

        // AN END IS ONLY PREFILLED WHEN IT IS AFTER ITS OWN START. Their
        // `defaultEnd` is resolved against the regulation rather than against
        // the start we ended up with, and the first real tenant produced
        // "valid from 11 August, until 29 July" on a field the engine would
        // then refuse. A validity window that closes before it opens is never
        // what anybody meant, so it is dropped rather than shown for somebody
        // to notice.
        setEnds(
          Object.fromEntries(
            (answer.fields ?? []).map((field) => {
              const end = asDate(field.end) || asDate(field.defaultEnd);
              return [field.name, end && end >= startOf(field) ? end : ""];
            }),
          ),
        );
        // The shared date starts where the engine says the first dated field
        // starts — usually the person's entry date, which is the answer to
        // "from when is this true" far more often than today is.
        const firstDated = (answer.fields ?? []).find(
          (field) => field.timeType && field.timeType !== "Timeless",
        );
        if (firstDated) setSharedStart(startOf(firstDated));

        if (answer.defaultReason) setReason(answer.defaultReason);
      } catch (thrown) {
        if (cancelled) return;
        setFailure(
          thrown instanceof LedgerError
            ? thrown.body
            : { code: "unexpected", message: "Ason couldn't build that case." },
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [caseName, employeeId, write]);

  const fields = [...(built?.fields ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const individualDates = (built?.periodInputMode ?? "Individual") === "Individual";
  const caseTakesEnd = built?.periodInputMode === "StartAndEnd";

  // Which fields carry a validity of their own, and whether any of them
  // genuinely needs an END. A `Moment` field — sex, nationality, a language —
  // is true from a date and stays true; only a `Period` or an explicitly
  // end-mandatory field closes.
  const dated = fields.filter((field) => field.timeType && field.timeType !== "Timeless");
  const anyNeedsEnd = dated.some((field) => field.timeType === "Period" || field.endMandatory);

  /**
   * ONE DATE FOR THE WHOLE FORM, unless somebody asks for more.
   *
   * `periodInputMode: "Individual"` means each value carries its own validity,
   * and the first version of this form took that literally: eight date boxes on
   * a case whose actual question is "from when is this true?". Entering
   * somebody's personal data is one event on one date — their entry date,
   * usually — and the per-field dates exist for the rare correction where one
   * of them moved on its own.
   *
   * So the shared date is the control, and the per-field ones are behind a
   * toggle. Nothing changes on the wire: every value still goes out with its
   * own `start`, which is what the engine stores.
   */
  const startFor = (field: AsonCaseFieldSet) =>
    toUtcInstant(perField ? starts[field.name] : sharedStart, "start");
  const endFor = (field: AsonCaseFieldSet) => {
    if (field.timeType !== "Period" && !field.endMandatory) return undefined;
    return toUtcInstant(perField ? ends[field.name] : sharedEnd, "end");
  };

  async function submit() {
    if (!built) return;
    setBusy(true);
    setFailure(undefined);
    try {
      await write(CASES, "POST", {
        employeeId,
        divisionId: payroll.data?.divisionId,
        reason: reason.trim() || undefined,
        ...(individualDates ? {} : { start: toUtcInstant(caseStart, "start") }),
        ...(caseTakesEnd && caseEnd ? { end: toUtcInstant(caseEnd, "end") } : {}),
        case: {
          caseName: built.name,
          values: fields
            .map((field) => ({
              caseFieldName: field.name,
              value: toJsonValue(values[field.name] ?? "", field.valueType),
              // Still per value on the wire, whichever way the form asked for
              // it — the engine stores a validity against each one, and a
              // shared control is a question about the form rather than about
              // what gets written.
              ...(individualDates && field.timeType !== "Timeless"
                ? { start: startFor(field), end: endFor(field) }
                : {}),
            }))
            // A field left empty is left OUT rather than sent as null. Their
            // engine treats a value that is present as a value that was set,
            // and an optional field somebody skipped must not overwrite what
            // the regulation already has.
            .filter((value) => value.value !== undefined),
        },
      });
      onDone(`${built.displayName ?? built.name} submitted to Ason.`);
    } catch (thrown) {
      setFailure(
        thrown instanceof LedgerError
          ? thrown.body
          : { code: "unexpected", message: "Ason didn't accept that change." },
      );
      setBusy(false);
    }
  }

  // WHAT ASON MARKS REQUIRED, AND WHY IT DOES NOT DISABLE THE BUTTON.
  //
  // `optional: false` is a property of the FIELD, and whether a value is
  // actually needed is a property of the CASE — decided by a validation
  // expression this app cannot evaluate. The personal-data case is the proof:
  // the social security number is marked required, and the field above it asks
  // whether the number has to be requested from the compensation fund. Answer
  // yes and the number is not needed. A form that enforced `optional` locally
  // would lock somebody out of the engine's own escape hatch, which is exactly
  // what it did until this comment was written.
  //
  // So the flag becomes a NOTE, and Ason stays the authority on what it will
  // accept. Its refusals are specific — "CH.Swissdec.EmployeeAhvNumber with
  // invalid value 1" — and land in the banner above the form.
  // A value that cannot be its own type, on the other hand, DOES stop the
  // submit — because unlike a required field, this one cannot come good. There
  // is no expression in their regulation under which `fds` is an integer.
  const malformed = fields
    .map((field) => ({ field, why: valueError(values[field.name] ?? "", field.valueType) }))
    .filter((one): one is { field: AsonCaseFieldSet; why: string } => Boolean(one.why));

  const required = fields.filter((field) => field.optional === false);
  const missing = required.filter((field) => !(values[field.name] ?? "").trim());

  return (
    <Modal
      title={displayName ?? built?.displayName ?? caseName}
      onClose={onClose}
      width={560}
      footer={
        <>
          <span className="flex-1" />
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => void submit()}
            disabled={busy || !built || malformed.length > 0}
          >
            {busy ? "Submitting…" : "Submit change"}
          </Button>
        </>
      }
    >
      {failure && (
        <div className="mb-3">
          <ApiError error={failure} />
        </div>
      )}

      {!built ? (
        <p className="subtle m-0">Asking Ason what this case needs…</p>
      ) : (
        <>
          {built.description && <p className="subtle mt-0">{built.description}</p>}

          {fields.length === 0 && (
            <p className="m-0 text-[13px]">
              This case has no fields to fill in — submitting it records the change on its own.
            </p>
          )}

          {!individualDates && (
            <div className="mb-3 flex gap-3">
              <div className="flex-1">
                <Field label="Valid from">
                  <DateBox value={caseStart} onChange={setCaseStart} />
                </Field>
              </div>
              {caseTakesEnd && (
                <div className="flex-1">
                  <Field label="Until">
                    <DateBox value={caseEnd} onChange={setCaseEnd} />
                  </Field>
                </div>
              )}
            </div>
          )}

          {individualDates && dated.length > 0 && !perField && (
            <div className="mb-4">
              <div className="flex gap-3">
                <div className="flex-1">
                  <Field
                    label="Valid from"
                    hint={
                      "From when the engine knows this — usually the employment start, not today. " +
                      "A period BEFORE this date still counts the value as missing, so a date set " +
                      "too late is why a blocker comes back when an old month is recalculated."
                    }
                  >
                    <DateBox value={sharedStart} onChange={setSharedStart} />
                  </Field>
                </div>
                {anyNeedsEnd && (
                  <div className="flex-1">
                    <Field label="Until" hint="Leave empty for open-ended.">
                      <DateBox value={sharedEnd} onChange={setSharedEnd} />
                    </Field>
                  </div>
                )}
              </div>
              <button
                type="button"
                className="link bg-transparent border-none p-0 mt-2 cursor-pointer text-[12px]"
                onClick={() => setPerField(true)}
              >
                Date each field separately
              </button>
            </div>
          )}

          {fields.map((field) => (
            <div key={field.name} className="mb-3">
              <Field
                label={`${field.displayName ?? field.name}${field.optional === false ? "" : " (optional)"}`}
                hint={
                  optionsFor(field).missing ? (
                    <>
                      {field.description ? `${field.description} ` : ""}
                      Ason holds the list of valid values for this
                      {settingsFor(field)?.lookupName
                        ? ` (${settingsFor(field)?.lookupName})`
                        : ""}{" "}
                      and would not return it, so this is a box rather than a menu — the value has
                      to match one of theirs exactly or the change is refused.
                    </>
                  ) : (
                    (field.description ?? FIELD_HINTS[field.name])
                  )
                }
              >
                <Control
                  field={field}
                  value={values[field.name] ?? ""}
                  onChange={(next) => setValues((all) => ({ ...all, [field.name]: next }))}
                  options={optionsFor(field).options}
                />
              </Field>

              {malformed.find((one) => one.field.name === field.name) && (
                <p className="m-0 mt-1 text-[12px]" style={{ color: "var(--red)" }}>
                  {malformed.find((one) => one.field.name === field.name)?.why}
                </p>
              )}

              {perField && individualDates && field.timeType && field.timeType !== "Timeless" && (
                <div className="flex gap-3 mt-2">
                  <div className="flex-1">
                    <Field label="Valid from">
                      <DateBox
                        value={starts[field.name] ?? ""}
                        onChange={(next) => setStarts((all) => ({ ...all, [field.name]: next }))}
                      />
                    </Field>
                  </div>
                  {/* An end ONLY where the field really closes. A `Moment` —
                      a nationality, a language, a sex — is true from a date and
                      stays true, and asking when it stops is asking a question
                      with no answer. */}
                  {(field.timeType === "Period" || field.endMandatory) && (
                    <div className="flex-1">
                      <Field label="Until">
                        <DateBox
                          value={ends[field.name] ?? ""}
                          onChange={(next) => setEnds((all) => ({ ...all, [field.name]: next }))}
                        />
                      </Field>
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}

          {perField && dated.length > 0 && (
            <button
              type="button"
              className="link bg-transparent border-none p-0 mb-3 cursor-pointer text-[12px]"
              onClick={() => setPerField(false)}
            >
              Use one date for the whole change
            </button>
          )}

          <Field label="Reason" hint="Goes on the change in Ason, beside who made it and when.">
            <div className="field">
              <input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={200}
                placeholder="Why this is being entered"
              />
            </div>
          </Field>

          {missing.length > 0 && (
            <p className="subtle mt-3 mb-0">
              Ason marks{" "}
              {missing.map((field) => field.displayName ?? field.name).join(", ")} as required. It
              may still take this — a field can stop being required depending on the others — and
              it will say which one it refused if not.
            </p>
          )}

          <p className="subtle mt-3 mb-0">
            This writes to Ason, not to these books. Nothing is posted until the period is imported,
            and a change to a month already imported shows up as a difference the next time it is.
          </p>
        </>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ controls
//
// One control per value type, and the fallback is a text box rather than
// nothing: their `ValueType` has eighteen members and this app is a client of a
// versioned API, so the nineteenth must render as something a person can type
// into, not as a blank space where a field should be.

function Control({
  field,
  value,
  onChange,
  options,
}: {
  field: AsonCaseFieldSet;
  value: string;
  onChange: (value: string) => void;
  /** Already unpacked from the lookup table by `lookupOptions` — the option's
   *  value is the code the engine stores ("ES"), its label is what a person
   *  reads ("Spain"), and neither is the row's key. */
  options: { value: string; label: string }[];
}) {
  if (options.length > 0) {
    return (
      <select value={value} onChange={(e) => onChange(e.target.value)} className="w-full">
        <option value="">Choose…</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    );
  }

  switch (field.valueType) {
    case "Boolean":
    case "NumericBoolean":
      return (
        <select value={value} onChange={(e) => onChange(e.target.value)} className="w-full">
          <option value="">Choose…</option>
          <option value="true">Yes</option>
          <option value="false">No</option>
        </select>
      );

    case "Date":
    case "DateTime":
      return <DateBox value={value} onChange={onChange} />;

    case "Integer":
    case "Decimal":
    case "Money":
    case "Percent":
    case "Hour":
    case "Day":
    case "Week":
    case "Month":
    case "Year":
    case "Distance":
      return (
        <div className="field">
          <input
            value={value}
            // A whole-number field gets the whole-number keypad. It is one
            // attribute and it is the difference between a decimal point being
            // offered for a municipality number and not.
            inputMode={field.valueType === "Integer" ? "numeric" : "decimal"}
            onChange={(e) => onChange(e.target.value)}
            placeholder={field.valueType === "Money" ? "8500.00" : ""}
          />
        </div>
      );

    default:
      return (
        <div className="field">
          <input value={value} onChange={(e) => onChange(e.target.value)} />
        </div>
      );
  }
}

/** A date, in the browser's own picker. `.field` around it so it matches every
 *  other control in the product rather than the platform's. */
function DateBox({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className="field">
      <input type="date" value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}
