// What Ason's regulation knows but does not say.
//
// Their case fields carry `lookupSettings` when the regulation binds a field to
// a table — nationality does, and the form draws a select from it without this
// file existing. THE ADDRESS FIELDS DO NOT, even though the tables are right
// there: `CH.Swissdec.EmployeeAddressCanton` is declared as a plain String, and
// `CH.Swissdec.Canton` returns 27 rows of `{Code, Name}` when asked. Presumably
// their own UI hardcodes those controls.
//
// The result, before this file, was a text box for a closed set of 26 cantons.
// Somebody types "Zurich", or "fsdf", and the engine takes it or refuses it
// three screens later.
//
// SO THIS IS DATA, NOT LOGIC, and it is the same trade the ledger already makes
// in `convex/payroll/swissdec.ts`: that file ships the Swissdec wage type
// convention because the numbering is the same for every Swiss company, and
// this one ships a handful of field bindings for the same reason. Both are
// claims about a published standard rather than about one tenant.
//
// EVERY VALUE BELOW WAS READ OFF A REAL EMPLOYEE, not inferred: a correctly
// onboarded person in the sandbox holds `EmployeeAddressCanton = ZH`,
// `EmployeeAddressCountry = CH`, `EmployeeAddressCommunityId = 261`. So the
// code is what the engine stores, and the binding here submits the same thing
// their own onboarding does.
//
// A field that gains real `lookupSettings` in a later regulation OVERRIDES
// this — the engine's own answer always wins (see `optionsFor` in
// `components/payroll/CaseForm.tsx`), so this file shrinks rather than rots.

export type FieldLookup = {
  lookupName: string;
  /** The property of the row that the engine stores. */
  valueFieldName: string;
  /** The property a person reads. */
  textFieldName: string;
};

export const FIELD_LOOKUPS: Record<string, FieldLookup> = {
  "CH.Swissdec.EmployeeAddressCountry": {
    lookupName: "CH.Swissdec.Country",
    valueFieldName: "IsoCode2",
    textFieldName: "Name",
  },
  "CH.Swissdec.EmployeeAddressCanton": {
    lookupName: "CH.Swissdec.Canton",
    valueFieldName: "Code",
    textFieldName: "Name",
  },
  // The cross-border address is the same two questions for somebody living
  // outside Switzerland, and their regulation omits the binding on both.
  "CH.Swissdec.EmployeeCrossBorderAddressCountry": {
    lookupName: "CH.Swissdec.Country",
    valueFieldName: "IsoCode2",
    textFieldName: "Name",
  },
  "CH.Swissdec.EmployeeCrossBorderAddressCanton": {
    lookupName: "CH.Swissdec.Canton",
    valueFieldName: "Code",
    textFieldName: "Name",
  },
};

/**
 * What a field means, where the engine says nothing and the label is not enough.
 *
 * Kept to the fields whose CORRECT VALUE IS NOT GUESSABLE from their name — a
 * municipality number that has to be looked up in a federal register, an
 * insurance number with a check digit. "City" needs no help and gets none;
 * every line here is one somebody would otherwise have to go and ask about.
 */
export const FIELD_HINTS: Record<string, string> = {
  "CH.Swissdec.EmployeeAddressCommunityId":
    "The federal statistics office's number for the municipality — the BFS-Gemeindenummer, not the postcode. Zürich is 261, Bern 351. Ason holds no table for it, so it comes from the BFS commune register (or from whatever the employee's registration document says).",
  "CH.Swissdec.EmployeeAhvNumber":
    "The 13-digit AHV number, written 756.xxxx.xxxx.xx. The last digit is a checksum, so an invented one is refused — if the person does not have theirs yet, say yes to requesting it from the compensation fund instead.",
  "CH.Swissdec.EmployeeAddressZipCode":
    "The postcode. A Swiss one is four digits and does not decide the municipality number below — two communes can share a postcode.",
};
