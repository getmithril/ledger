// Payroll — a module, and one you can take back out.
//
// Swiss payroll is not something this repo should ever compute. It is a
// Swissdec-certified domain: AHV/IV/EO/ALV, UVG, UVGZ, KTG, BVG, Quellensteuer
// tariffs across 26 cantons, ELM declarations, recertified every version. An
// engine that is certified to produce those figures — Ason (ason.ch) is the one
// this was written against — does that work. What is left over is the part no
// payroll engine can do, because it is a fact about these books and not about
// Swiss law: which account each figure lands in, and the journal entry that
// proves the month ties.
//
// So the module is small on purpose: three tables, ten routes, and no
// arithmetic on a wage anywhere in it.
//
// WHAT LIVES OUTSIDE THIS DIRECTORY, and why it is not here. The UI now
// OPERATES the engine — hire somebody, fix what they are missing, recalculate a
// month, close it, register the payout — and every one of those is a call to
// Ason's own API, made by the web app (`web/app/api/ason`, `web/lib/ason`)
// with the company's own token. None of it could live in this API even if it
// should: a Convex query or mutation may not make an outbound call. And it
// should not. This API holds a credential and never uses it; the integration
// belongs to whatever drives the books, which is a promise `ops/credentials.ts`
// makes and `AGENTS.md` repeats to every agent reading them.
//
// The line that split survives intact: figures are computed by something
// Swissdec-certified, and this module turns them into a journal entry that ties
// to them exactly, or refuses.
//
// NOT BUILT: company-level cases (the engine's own screens keep those), and
// garnishments beyond the figure the engine reports. Payslips download from the
// period screen but are NOT stored as documents against these books — a payslip
// is the engine's record, and copying it here would make two places to delete
// somebody's pay from. Each is a gap rather than a decision.
//
// ---------------------------------------------------------------------------
// TAKING IT OUT
//
// Delete these —
//
//   convex/payroll/
//   convex/tests/payroll.test.ts
//   connectors/                (the Ason connector, its fixtures and its test)
//   web/components/payroll/
//   web/lib/ason/              (the browser and server halves of the client)
//   web/app/api/ason/          (the proxy, the token check, the sync)
//   web/app/l/[organizationId]/[entityId]/payroll/
//   scripts/payroll-e2e.mjs
//   scripts/ason-connector-e2e.mjs
//
// — and remove five wiring points. Each is marked `payroll module` where it
// sits, so `grep -rn "payroll module"` finds every one:
//
//   convex/schema.ts        the import and `...PAYROLL_TABLES,`
//   convex/api/routes.ts    the import and `...PAYROLL_ROUTES,`
//   convex/api/registry.ts  the import and the two spreads
//   convex/lib/ids.ts       three entries in PREFIXES
//   web/components/shell/sections.ts  the icon import, the union member, the map entry
//   web/components/shell/nav.ts       one row
//
// Plus prose: three scripts in `package.json` (`e2e:payroll`, `e2e:ason`,
// `sync:ason`), the `connectors/` line in `vitest.config.ts`, and the Payroll
// section of `README.md`.
//
// Nothing else in the repo imports anything from here. The tables go unused
// rather than needing a migration, and `GET /v1/discover` loses a group without
// any other route changing.
// ---------------------------------------------------------------------------

import type { MutationOp, QueryOp } from "../ops/types";
import * as payroll from "./ops";
import * as employees from "./employees";

export { PAYROLL_TABLES } from "./schema";
export { PAYROLL_ROUTES } from "./routes";

export const PAYROLL_QUERY_OPS: Record<string, QueryOp> = {
  listPayrollWageTypes: payroll.listWageTypes,
  listPayrollRuns: payroll.listRuns,
  getPayrollRun: payroll.getRun,
  listPayrollEmployees: employees.listEmployees,
  getPayrollEmployee: employees.getEmployee,
};

export const PAYROLL_MUTATION_OPS: Record<string, MutationOp> = {
  upsertPayrollWageType: payroll.upsertWageType,
  deletePayrollWageType: payroll.deleteWageType,
  createPayrollRun: payroll.createRun,
  voidPayrollRun: payroll.voidRun,
  upsertPayrollEmployee: employees.upsertEmployee,
};
