// Ason's wire shapes, as much of them as these screens touch.
//
// Every field below comes from their published OpenAPI documents —
//
//   https://sandbox-api.asonpayroll.com/swagger/Integration/swagger.json
//   https://sandbox-api.asonpayroll.com/swagger/Regulation/swagger.json
//
// — and is named exactly as they name it, `wageTypeNumber` and `periodStatus`
// and all, rather than translated into this app's vocabulary. A type that
// renamed their fields would be a second dialect to keep in step with theirs,
// and the screens that use it would read nothing like the API reference the
// next person opens beside them.
//
// PARTIAL ON PURPOSE. Their `Employee` carries a dozen fields and their
// `CaseFieldSet` carries thirty; what is here is what is rendered or sent.
// Everything is optional except the ids, because this app is a client of a
// versioned API it does not deploy — a field that stops arriving must produce a
// blank cell, not a crash.

// ---------------------------------------------------------------- connection
//
// Not an Ason shape — a LEDGER one. The token for the payroll engine is a
// credential on the entity, and its non-secret metadata is what says which of
// Ason's payrolls these books are about. It is here rather than in
// `lib/ledger/types.ts` for the same reason the payroll wire types are: so that
// removing payroll stays a deletion of directories.

export type AsonCredentialRow = {
  id: string;
  object: "credential";
  provider: string;
  name?: string;
  /** The last four characters of the token, which is how a list tells two
   *  apart without either being readable from it. */
  hint?: string;
  metadata?: {
    tenant_id?: string;
    tenant_name?: string;
    payroll_id?: string;
    payroll_name?: string;
    base_url?: string;
    [key: string]: unknown;
  };
  created_at?: string;
  last_used_at?: string | null;
};

/** Their two-value object status, on nearly every record they return. */
export type AsonStatus = "Active" | "Inactive";

export type AsonTenant = {
  id: string;
  identifier?: string;
  status?: AsonStatus;
};

export type AsonPayroll = {
  id: string;
  name?: string;
  divisionId?: string;
  status?: AsonStatus;
};

export type AsonDivision = {
  id: string;
  name?: string;
  culture?: string;
  status?: AsonStatus;
};

export type AsonEmployee = {
  id: string;
  identifier?: string;
  firstName?: string;
  lastName?: string;
  status?: AsonStatus;
  divisions?: string[];
  culture?: string;
  language?: string;
};

/** What the engine says is missing before one person can be paid. The best
 *  endpoint in their API for a product like this: the work, per person,
 *  already assembled. */
export type AsonMissingData = {
  id: string;
  firstName?: string;
  lastName?: string;
  identifier?: string;
  cases?: { id?: string; name?: string; displayName?: string; clusters?: string[] }[];
};

// --------------------------------------------------------------------- cases
//
// The case model is how everything that is not a name gets into an Ason
// payroll: a salary, an AHV number, an entry date, a sickness absence. A CASE
// is a form; a CASE FIELD is a control on it; a CASE CHANGE is one submission,
// dated, with a reason. Nothing is edited in place — a change is a new value
// with a start date, which is why a payroll can be recalculated for a month
// that has already been looked at.
//
// The engine BUILDS the form for us: `POST /cases/sets/{caseName}` returns the
// fields with their value types, defaults and validity dates already resolved
// for this employee on this date. So the form on screen is Ason's own form,
// and a case they add next release renders here without a deploy.

/** Their value types, which decide what control a field gets. */
export type AsonValueType =
  | "String"
  | "Boolean"
  | "Integer"
  | "NumericBoolean"
  | "Decimal"
  | "DateTime"
  | "None"
  | "Date"
  | "WebResource"
  | "Money"
  | "Percent"
  | "Hour"
  | "Day"
  | "Week"
  | "Month"
  | "Year"
  | "Distance"
  | "Document";

/** Whether a field carries dates of its own, and how many. `Timeless` is a
 *  fact with no period — an AHV number; `Moment` starts on a day; `Period` has
 *  a start and an end, which is what an absence is. */
export type AsonTimeType = "Timeless" | "Moment" | "Period" | "ScaledPeriod";

export type AsonCaseFieldSet = {
  name: string;
  displayName?: string;
  description?: string;
  valueType?: AsonValueType;
  timeType?: AsonTimeType;
  optional?: boolean;
  order?: number;
  /** JSON, as a string. `"8500"`, `"\"CH\""`, `"true"` — their format, not a
   *  parsed value, and it goes back the same way. */
  value?: string;
  defaultValue?: string;
  start?: string;
  end?: string;
  defaultStart?: string;
  defaultEnd?: string;
  endMandatory?: boolean;
  /** Present when the field's values come from a table the regulation holds —
   *  cantons, BVG codes, tariff codes. The form turns it into a select. */
  lookupSettings?: { lookupName?: string; valueFieldName?: string; textFieldName?: string };
};

/** What CAN be entered for somebody, from `GET …/cases/sets?caseType=Employee`.
 *  Thinner than a built case on purpose — it is a menu, and the fields on it
 *  are names rather than controls until the case is built. */
export type AsonAvailableCase = {
  id?: string;
  name: string;
  displayName?: string;
  description?: string;
  caseFields?: { name: string; displayName?: string; description?: string }[];
};

export type AsonCaseSet = {
  id?: string;
  name: string;
  displayName?: string;
  description?: string;
  caseType?: "Global" | "Company" | "Employee";
  defaultReason?: string;
  /** Whether the CASE (rather than a field) takes dates: `Start`, `StartAndEnd`
   *  or `Individual` — the last meaning each field carries its own. */
  periodInputMode?: "Individual" | "Start" | "StartAndEnd";
  fields?: AsonCaseFieldSet[];
  relatedCases?: AsonCaseSet[];
};

/** One submission. `case.values[].value` is JSON in a string, as they send it
 *  to us, so a number goes as `"8500"` and a string as `"\"1234\""`. */
export type AsonCaseChangeSetup = {
  employeeId?: string;
  divisionId?: string;
  reason?: string;
  case: {
    caseName: string;
    values?: {
      caseFieldName: string;
      value?: string;
      start?: string;
      end?: string;
    }[];
  };
  start?: string;
  end?: string;
};

/**
 * A lookup table's contents, for a field whose values come from one.
 *
 * Three things about this shape, all learned from a live tenant rather than
 * from their schema, and each one is a way to be quietly wrong:
 *
 *   `values` IS AN ARRAY, not a map. Their OpenAPI types it as `object`.
 *
 *   Each `value` IS A JSON OBJECT IN A STRING, not the value —
 *   `"{\"Text\":\"Male\",\"Code\":\"M\"}"` — so a select built from it directly
 *   would submit a blob of JSON as somebody's sex.
 *
 *   THE KEY IS NOT ALWAYS THE VALUE. For `CH.Swissdec.Country` the key is
 *   "Spain" and the code the engine wants is `IsoCode2`, "ES". Which property
 *   to submit and which to show comes from the FIELD's `lookupSettings`, not
 *   from the table — see `lookupOptions` in `format.ts`, which is the only
 *   place that unpacking is written down.
 */
export type AsonLookupData = {
  name?: string;
  language?: string;
  values?: { key?: string; value?: string; rangeValue?: number | null }[];
  rangeSize?: number;
};

// ------------------------------------------------------------------- periods

export type AsonPeriodStatus = "Open" | "Closed" | "Finalized" | "Forecast";

/** One employee's line in a period. Every figure is a DECIMAL — Ason speaks
 *  francs and rappen, the ledger speaks minor units, and the conversion happens
 *  once, at the boundary, in `connectors/ason/components.mjs`. */
export type AsonPayrunPeriodEntry = {
  id: string;
  employeeId?: string;
  identifier?: string;
  firstName?: string;
  lastName?: string;
  state?: string;
  isEmployed?: boolean;
  hasWage?: boolean;
  grossWage?: number;
  netWage?: number;
  employerCost?: number;
  retro?: number;
  garnishment?: number;
  openPayout?: number;
  paidOut?: number;
};

export type AsonPayrunPeriod = {
  id: string;
  periodStart?: string;
  periodEnd?: string;
  periodStatus?: AsonPeriodStatus;
  processingStatus?: "Unknown" | "Complete" | "ReadyToGenerate" | "Processing";
  closedAt?: string;
  documentsGeneratedAt?: string;
  entries?: AsonPayrunPeriodEntry[];
};

export type AsonPayout = {
  id: string;
  valueDate?: string;
  accountIban?: string;
  entries?: { id: string; employeeId?: string; amount?: number; iban?: string }[];
};

/** Their list envelope. Single-purpose endpoints answer a bare array instead,
 *  which is why the proxy unwraps neither and the hooks accept both. */
export type AsonQueryResult<T> = { count?: number; items?: T[] };

/** The month, as the books name it, from the period Ason names by its dates. */
export function periodOf(period: AsonPayrunPeriod): string | null {
  return typeof period.periodStart === "string" ? period.periodStart.slice(0, 7) : null;
}

/** A person's name from whichever fields arrived. Their API sends first and
 *  last separately everywhere, and the staff number where a name is missing. */
export function nameOf(
  person: { firstName?: string; lastName?: string; identifier?: string } | undefined,
): string {
  if (!person) return "—";
  const full = [person.firstName, person.lastName].filter(Boolean).join(" ");
  return full || person.identifier || "—";
}
