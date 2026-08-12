// Unit tests for the payroll module's pure layer, and for the connector's.
//
// The posting rules are covered end to end over real HTTP by
// `scripts/payroll-e2e.mjs` and `scripts/ason-connector-e2e.mjs`, where they
// can be asserted against an actual journal entry. What is here is the two
// places a bug would be SILENT rather than loud: what a Swissdec number means,
// and a rappen lost to floating point on the way in. An unbalanced run is
// refused; a wage type quietly filed as the wrong kind posts perfectly happily
// and is wrong for the rest of the year.
//
// The connector is plain JavaScript and lives outside `convex/`, deliberately —
// it is a third party to the ledger. Its pure functions are tested from here
// because this is where the test runner looks, and because the two halves of
// the conversion only mean anything together.
//
// This file is part of the payroll module and is deleted with it.

import { describe, expect, it } from "vitest";
import { componentsFrom, grossFrom, toMinor } from "../../connectors/ason/components.mjs";
import { swissdecKind } from "../payroll/swissdec";
import { DEBIT_KINDS, WAGE_TYPE_KINDS } from "../payroll/schema";
import { PAYROLL_ROUTES } from "../payroll/routes";
import { requireKeyShape } from "../lib/request";
import { PAYROLL_MUTATION_OPS, PAYROLL_QUERY_OPS } from "../payroll";
import { MUTATION_OPS, QUERY_OPS } from "../api/registry";
import { ROUTES } from "../api/routes";

describe("Swissdec numbers → what they do to the books", () => {
  it("knows the ordinary Swiss payroll without any setup", () => {
    expect(swissdecKind("1000")).toBe("earning"); // Monatslohn
    expect(swissdecKind("1200")).toBe("earning"); // 13. Monatslohn
    expect(swissdecKind("2035")).toBe("earning"); // Krankentaggeld
    expect(swissdecKind("3000")).toBe("earning"); // Kinderzulage
    expect(swissdecKind("5010")).toBe("deduction"); // AHV-Beitrag
    expect(swissdecKind("5060")).toBe("deduction"); // Quellensteuerabzug
    expect(swissdecKind("6500")).toBe("net_pay"); // Nettolohn
    expect(swissdecKind("9500")).toBe("employer_cost"); // AHV Arbeitgeber
    expect(swissdecKind("9700")).toBe("employer_cost"); // BVG Arbeitgeber
  });

  it("does not book the bases, which are gross under another name", () => {
    // Every one of these was 8 000.00 in a real January, the same figure as the
    // salary that produced them. Booking them multiplies the month.
    for (const base of ["5000", "5001", "5002", "5004"]) {
      expect(swissdecKind(base), base).toBe("ignore");
    }
  });

  it("does not book the totals or the day counts", () => {
    expect(swissdecKind("5999")).toBe("ignore"); // Total Arbeitnehmer Beiträge
    expect(swissdecKind("20002")).toBe("ignore"); // Total Arbeitgeber Kosten
    expect(swissdecKind("1")).toBe("ignore"); // SVDays, typed as Money
    expect(swissdecKind("6600")).toBe("ignore"); // Payment — NetWage again
  });

  it("catches the levy whose name gives nothing away", () => {
    // `FundCanton` — the cantonal vocational training fund — has neither
    // "Employer" nor "Contribution" in its name, and a name-based guesser put
    // it in gross pay. Its NUMBER says what it is.
    expect(swissdecKind("9561")).toBe("employer_cost");
  });

  it("returns null for a number outside the convention", () => {
    // Which refuses the run naming the code. A wage type a company invented is
    // a decision, not a default.
    expect(swissdecKind("7777")).toBeNull();
    expect(swissdecKind("not-a-number")).toBeNull();
  });
});

describe("Ason decimals → minor units", () => {
  it("converts a plain figure", () => {
    expect(toMinor(8500)).toBe(850_000);
    expect(toMinor(8500.5)).toBe(850_050);
    expect(toMinor(0.05)).toBe(5);
  });

  it("does not lose the rappen binary floating point eats", () => {
    // 8.165 * 100 is 816.4999999999999 in IEEE 754, so rounding the product
    // directly gives 8.16 where the payslip says 8.17.
    expect(Math.round(8.165 * 100)).toBe(816); // the naive answer, and it is wrong
    expect(toMinor(8.165)).toBe(817);
    expect(toMinor(4.475)).toBe(448);
  });

  it("rounds half away from zero, in both directions", () => {
    expect(toMinor(1.005)).toBe(101);
    expect(toMinor(-1.005)).toBe(-101);
  });
});

describe("Ason results → components", () => {
  const sets = [
    {
      employeeId: "e1",
      wageTypeResults: [
        { wageTypeNumber: 1000, wageTypeName: "CH.Swissdec.MonthlySalary", value: 8000 },
        { wageTypeNumber: 5010, wageTypeName: "CH.Swissdec.AhvContribution", value: 424 },
        { wageTypeNumber: 3000, wageTypeName: "CH.Swissdec.ChildAllowance", value: 0 },
      ],
      collectorResults: [{ collectorName: "CH.Swissdec.GrossSalary", value: 8000 }],
    },
  ];

  it("carries the employee and strips their namespace prefix", () => {
    const out = componentsFrom(sets, () => "Ada");
    expect(out).toEqual([
      { code: "1000", description: "MonthlySalary", amount: 800_000, employee: "e1", employee_name: "Ada" },
      { code: "5010", description: "AhvContribution", amount: 42_400, employee: "e1", employee_name: "Ada" },
    ]);
  });

  it("drops the zero-valued wage types", () => {
    // Ason returns the whole master per employee, 117 of them, most zero.
    expect(componentsFrom(sets).map((c: { code: string }) => c.code)).toEqual(["1000", "5010"]);
  });

  it("keeps a negative figure negative", () => {
    // A clawback is a negative EARNING, not a deduction.
    const out = componentsFrom([
      { employeeId: "e1", wageTypeResults: [{ wageTypeNumber: 1000, value: -500 }] },
    ]);
    expect(out[0].amount).toBe(-50_000);
  });

  it("reads Ason's own gross from its collectors", () => {
    // Computed by a different part of their engine than the wage types, which
    // is what makes agreeing with it evidence rather than a tautology.
    expect(grossFrom(sets)).toBe(800_000);
  });

  it("returns null when there is no such collector, so the check is skipped", () => {
    expect(grossFrom([{ employeeId: "e1", wageTypeResults: [] }])).toBeNull();
  });
});

describe("the module is wired in", () => {
  it("every payroll route has an implementation", () => {
    for (const route of PAYROLL_ROUTES) {
      const table = route.kind === "query" ? QUERY_OPS : MUTATION_OPS;
      expect(table[route.op], `${route.method} ${route.path} → ${route.op}`).toBeTypeOf("function");
    }
  });

  it("its routes are in the one route table, so /v1/discover documents them", () => {
    for (const route of PAYROLL_ROUTES) expect(ROUTES).toContain(route);
    expect(ROUTES.filter((r) => r.group === "Payroll")).toHaveLength(PAYROLL_ROUTES.length);
  });

  it("registers no op the routes do not reach", () => {
    const declared = new Set(PAYROLL_ROUTES.map((r) => r.op));
    for (const op of [...Object.keys(PAYROLL_QUERY_OPS), ...Object.keys(PAYROLL_MUTATION_OPS)]) {
      expect(declared.has(op), `${op} is registered but no route calls it`).toBe(true);
    }
  });

  it("every route documents itself, the way the rest of the API does", () => {
    for (const route of PAYROLL_ROUTES) {
      expect(route.summary.length, route.path).toBeGreaterThan(20);
      expect(route.scope).not.toBe("none");
    }
  });

  it("has five kinds, two of which are not a plain single-sided posting", () => {
    expect(WAGE_TYPE_KINDS).toEqual([
      "earning",
      "employer_cost",
      "deduction",
      "net_pay",
      "ignore",
    ]);
    expect(DEBIT_KINDS).toEqual(["earning", "employer_cost"]);
  });
});

// The other silent bug, and the one that actually happened: a caller sent a
// display string as the employee's external id. Nothing rejected it, so the
// upsert matched no existing row and inserted a second Bruno Jung — one keyed
// by his uuid, one keyed by a sentence. Neither had any history afterwards,
// because history is derived by joining runs on that exact value.
describe("external ids are keys, not labels", () => {
  it("takes the shapes a real engine issues", () => {
    for (const key of [
      "dbe62eb4-d938-42ba-a3f4-b496015d260f",
      "42",
      "ason-payrun-2026-07",
      "bruno.jung@example.com",
    ]) {
      expect(requireKeyShape(key, "external_id"), key).toBe(key);
    }
  });

  it("refuses the assembled description that caused this", () => {
    expect(() =>
      requireKeyShape(
        "dbe62eb4-d938-42ba-a3f4-b496015d260f bruno.jung@example.com Bruno Jung",
        "external_id",
      ),
    ).toThrow(/must be the other system's id/);
  });

  it("says which field and what was received, so a connector can fix itself", () => {
    try {
      requireKeyShape("Anna Muster", "components[0].employee");
      expect.unreachable("should have thrown");
    } catch (e) {
      const body = (e as { body?: Record<string, unknown> }).body ?? {};
      expect(body.code).toBe("invalid_field");
      expect(body.field).toBe("components[0].employee");
      expect(body.details).toMatchObject({ received: "Anna Muster" });
    }
  });
});
