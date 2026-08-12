// The two options the payroll screens added to the connector.
//
// The full connector test is `scripts/ason-connector-e2e.mjs`, which posts a
// real month into a real Ledger over real HTTP. This is the fast half: Ason
// still comes from the RECORDED fixtures, but Ledger is a stub, so what is
// under test is the connector's own control flow rather than the books.
//
// It is here because the UI now calls `sync()` with those options on every
// click — "refresh the people" and "import this month" are the same function
// with `employeesOnly` and `only` — and a change that quietly made either of
// them post something is the failure worth catching in a unit test rather than
// in production.

import { describe, expect, it } from "vitest";
import { AsonClient } from "../ason/client.mjs";
import { fixtureFetch } from "../ason/fixtures.mjs";
import { sync } from "../ason/sync.mjs";

/** Ledger, in the four methods the connector asks for, recording what it was
 *  asked to do. Nothing here validates a run — that is the real ledger's job
 *  and `payroll.test.ts` covers it. */
function stubLedger() {
  const calls = { employees: [], runs: [] };
  return {
    calls,
    async wageTypes() {
      return { data: [] };
    },
    async upsertEmployee(employee) {
      calls.employees.push(employee);
      return employee;
    },
    async runs() {
      return { data: [] };
    },
    async createRun(run) {
      calls.runs.push(run);
      return {
        id: "payrun_test",
        gross: 0,
        net: 0,
        total_cost: 0,
        total_cost_formatted: "0.00",
        rounding: 0,
        headcount: run.components.length,
      };
    },
  };
}

const ason = () =>
  new AsonClient({ token: "test-token", fetch: fixtureFetch({ token: "test-token" }) });

describe("sync options", () => {
  it("refreshes the people and posts nothing when employeesOnly is set", async () => {
    const ledger = stubLedger();
    const report = await sync({ ason: ason(), ledger, employeesOnly: true });

    // The recorded tenant has four people, one of whom the engine is missing
    // something for.
    expect(ledger.calls.employees.length).toBe(4);
    expect(report.employees.seen).toBe(4);
    expect(report.employees.blocked).toBeGreaterThan(0);

    // The half that must not have happened.
    expect(ledger.calls.runs).toEqual([]);
    expect(report.posted).toEqual([]);
    expect(report.periods).toEqual([]);
  });

  it("posts only the period it was asked for", async () => {
    const ledger = stubLedger();
    const report = await sync({ ason: ason(), ledger, only: ["2026-01"] });

    expect(report.periods).toEqual(["2026-01"]);
    expect(ledger.calls.runs.length).toBe(1);
    expect(ledger.calls.runs[0].period).toBe("2026-01");
    // The external id is what makes a second import a no-op rather than a
    // second month of salary.
    expect(ledger.calls.runs[0].external_id).toMatch(/^ason:.+:2026-01$/);
  });

  it("skips a period nobody asked for, and says why", async () => {
    const ledger = stubLedger();
    const report = await sync({ ason: ason(), ledger, only: ["2099-12"] });

    expect(ledger.calls.runs).toEqual([]);
    // Reported rather than filtered out: `periods` stays what Ason computed,
    // and the reason is what the screen shows.
    expect(report.periods).toEqual(["2026-01"]);
    expect(report.skipped).toEqual([{ period: "2026-01", reason: "not requested" }]);
  });
});
