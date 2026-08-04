// Unit tests for the pure layers.
//
// These cover the arithmetic and the jurisdiction logic — the places where a
// bug is silent rather than loud. An off-by-one in an error message shows up
// immediately; a rounding rule that is half-even instead of half-up produces
// books that balance perfectly and are wrong by a rappen a quarter.

import { describe, expect, it } from "vitest";
import {
  allocateProportionally,
  convertMinor,
  formatMinor,
  minorUnitExponent,
  roundHalfUp,
  taxInGross,
  taxOnNet,
} from "../lib/money";
import { addDays, daysBetween, endOfMonth, quarterKey, resolveRange, taxPeriodKey, taxPeriodRange } from "../lib/dates";
import { LedgerError } from "../lib/errors";
import { CH } from "../jurisdictions/ch";
import { US } from "../jurisdictions/us";
import { getJurisdiction, listJurisdictions } from "../jurisdictions";
import { matchRoute, allowedMethods, suggestRoutes, ROUTES } from "../api/routes";
import { MUTATION_OPS, QUERY_OPS } from "../api/registry";
import type { TaxAggregate } from "../jurisdictions/types";

describe("money", () => {
  it("rounds half away from zero, the way tax authorities do", () => {
    expect(roundHalfUp(0.5)).toBe(1);
    expect(roundHalfUp(1.5)).toBe(2);
    expect(roundHalfUp(2.5)).toBe(3); // banker's rounding would give 2
    expect(roundHalfUp(-1.5)).toBe(-2);
  });

  it("computes tax on a net amount", () => {
    expect(taxOnNet(1_000_000, 810)).toBe(81_000); // 8.1% of 10 000.00
    expect(taxOnNet(1_000_000, 260)).toBe(26_000);
    expect(taxOnNet(999, 810)).toBe(81); // 80.919 → 81
    expect(taxOnNet(1_000_000, 0)).toBe(0);
  });

  it("extracts tax from a gross amount", () => {
    expect(taxInGross(1_081_000, 810)).toBe(81_000);
    expect(taxInGross(108_100, 810)).toBe(8_100);
    // Round-trips: taking tax out of a gross built from a net returns the net.
    for (const net of [1, 7, 99, 12_345, 1_000_000]) {
      const gross = net + taxOnNet(net, 810);
      expect(gross - taxInGross(gross, 810)).toBe(net);
    }
  });

  it("knows which currencies have no minor units", () => {
    expect(minorUnitExponent("USD")).toBe(2);
    expect(minorUnitExponent("CHF")).toBe(2);
    expect(minorUnitExponent("JPY")).toBe(0);
    expect(minorUnitExponent("KWD")).toBe(3);
  });

  it("formats minor units without floating point", () => {
    expect(formatMinor(123_456, "USD")).toBe("1234.56 USD");
    expect(formatMinor(-500, "CHF")).toBe("-5.00 CHF");
    expect(formatMinor(1_000, "JPY")).toBe("1000 JPY");
    expect(formatMinor(5, "USD")).toBe("0.05 USD");
    expect(formatMinor(0, "USD")).toBe("0.00 USD");
  });

  it("converts across currencies, adjusting for differing minor units", () => {
    // 1 EUR = 0.955 CHF; both 2dp.
    expect(convertMinor(100_000, "EUR", "CHF", 95_500_000)).toBe(95_500);
    // Same currency is a no-op regardless of the rate given.
    expect(convertMinor(1234, "USD", "USD", 1)).toBe(1234);
    // USD (2dp) → JPY (0dp) at 150: 100.00 USD is 15000 JPY.
    expect(convertMinor(10_000, "USD", "JPY", 150 * 100_000_000)).toBe(15_000);
  });

  it("allocates a total across weights without losing or inventing a unit", () => {
    for (const [total, weights] of [
      [100, [1, 1, 1]],
      [1000, [3, 5, 2]],
      [7, [1, 1, 1, 1, 1]],
      [-100, [1, 1, 1]],
      [12_345, [999, 1]],
    ] as Array<[number, number[]]>) {
      const parts = allocateProportionally(total, weights);
      expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
      expect(parts).toHaveLength(weights.length);
    }
  });
});

describe("dates and periods", () => {
  const today = "2025-05-17";

  it("resolves the shorthand an agent would actually write", () => {
    expect(resolveRange("2025-03", { today })).toMatchObject({ from: "2025-03-01", to: "2025-03-31" });
    expect(resolveRange("2025-Q1", { today })).toMatchObject({ from: "2025-01-01", to: "2025-03-31" });
    expect(resolveRange("2025-Q4", { today })).toMatchObject({ from: "2025-10-01", to: "2025-12-31" });
    expect(resolveRange("2025", { today })).toMatchObject({ from: "2025-01-01", to: "2025-12-31" });
    expect(resolveRange("this_month", { today })).toMatchObject({ from: "2025-05-01", to: "2025-05-31" });
    expect(resolveRange("last_month", { today })).toMatchObject({ from: "2025-04-01", to: "2025-04-30" });
    expect(resolveRange("last_quarter", { today })).toMatchObject({ from: "2025-01-01", to: "2025-03-31" });
    expect(resolveRange("ytd", { today })).toMatchObject({ from: "2025-01-01", to: today });
  });

  it("rolls last_month and last_quarter back over a year boundary", () => {
    expect(resolveRange("last_month", { today: "2025-01-09" })).toMatchObject({ from: "2024-12-01", to: "2024-12-31" });
    expect(resolveRange("last_quarter", { today: "2025-02-09" })).toMatchObject({ from: "2024-10-01", to: "2024-12-31" });
  });

  it("handles February in a leap year", () => {
    expect(endOfMonth("2024-02")).toBe("2024-02-29");
    expect(endOfMonth("2025-02")).toBe("2025-02-28");
    expect(resolveRange("2024-02", { today })).toMatchObject({ to: "2024-02-29" });
  });

  it("rejects nonsense rather than guessing", () => {
    expect(() => resolveRange("last week", { today })).toThrow(LedgerError);
    expect(() => resolveRange(undefined, { today, from: "2025-06-01", to: "2025-01-01" })).toThrow(LedgerError);
  });

  it("explains what it accepts when it rejects something", () => {
    try {
      resolveRange("Q1", { today });
      throw new Error("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(LedgerError);
      expect((e as LedgerError).body.hint).toMatch(/2025-Q1/);
    }
  });

  it("does calendar arithmetic across month and year ends", () => {
    expect(addDays("2025-01-31", 1)).toBe("2025-02-01");
    expect(addDays("2024-02-28", 1)).toBe("2024-02-29");
    expect(addDays("2025-12-31", 1)).toBe("2026-01-01");
    expect(addDays("2025-03-15", 30)).toBe("2025-04-14");
    expect(daysBetween("2025-01-01", "2025-03-01")).toBe(59);
  });

  it("maps dates onto filing periods and back", () => {
    expect(quarterKey("2025-05-17")).toBe("2025-Q2");
    expect(taxPeriodKey("2025-05-17", "monthly")).toBe("2025-05");
    expect(taxPeriodKey("2025-05-17", "quarterly")).toBe("2025-Q2");
    expect(taxPeriodKey("2025-05-17", "semiannual")).toBe("2025-H1");
    expect(taxPeriodKey("2025-08-17", "semiannual")).toBe("2025-H2");
    expect(taxPeriodKey("2025-05-17", "annual")).toBe("2025");

    expect(taxPeriodRange("2025-H1", today)).toMatchObject({ from: "2025-01-01", to: "2025-06-30" });
    expect(taxPeriodRange("2025-H2", today)).toMatchObject({ from: "2025-07-01", to: "2025-12-31" });
    expect(taxPeriodRange("2025-Q3", today)).toMatchObject({ from: "2025-07-01", to: "2025-09-30" });
  });
});

describe("jurisdiction packs", () => {
  it("registers both packs", () => {
    expect(listJurisdictions().map((p) => p.code).sort()).toEqual(["CH", "US"]);
    expect(getJurisdiction("us").code).toBe("US");
    expect(() => getJurisdiction("DE")).toThrow(LedgerError);
  });

  it("every role a pack claims maps to exactly one account", () => {
    for (const pack of listJurisdictions()) {
      const roles = pack.accounts.filter((a) => a.role).map((a) => a.role!);
      expect(new Set(roles).size, `${pack.code} has a duplicated role`).toBe(roles.length);
    }
  });

  it("both packs define the roles the posting engine needs", () => {
    const required = ["accounts_receivable", "accounts_payable", "bank", "tax_output", "sales", "cogs", "retained_earnings"];
    for (const pack of listJurisdictions()) {
      const roles = new Set(pack.accounts.map((a) => a.role));
      for (const r of required) {
        expect(roles.has(r as never), `${pack.code} is missing role ${r}`).toBe(true);
      }
    }
  });

  it("account codes are unique within a pack", () => {
    for (const pack of listJurisdictions()) {
      const codes = pack.accounts.map((a) => a.code);
      expect(new Set(codes).size, `${pack.code} has a duplicated account code`).toBe(codes.length);
    }
  });

  it("US treats purchase tax as a cost and CH treats it as an asset", () => {
    const usPurchase = US.taxCodes({ subdivision: "CA" }).filter((t) => t.appliesTo === "purchases");
    expect(usPurchase.every((t) => !t.reclaimable)).toBe(true);
    expect(US.accounts.some((a) => a.role === "tax_input")).toBe(false);

    const chPurchase = CH.taxCodes({}).filter((t) => t.appliesTo === "purchases");
    expect(chPurchase.some((t) => t.reclaimable)).toBe(true);
    expect(CH.accounts.some((a) => a.role === "tax_input")).toBe(true);
  });

  it("US state rates are quoted correctly, including the three-decimal ones", () => {
    const rateFor = (state: string) =>
      US.taxCodes({ subdivision: state }).find((t) => t.code === `${state}-SALES`)?.rateBp;
    expect(rateFor("CA")).toBe(725);   // 7.25%
    expect(rateFor("NY")).toBe(400);   // 4%
    expect(rateFor("MN")).toBe(688);   // 6.875% → 687.5 bp, rounded
    expect(rateFor("NJ")).toBe(663);   // 6.625%
    expect(rateFor("OR")).toBe(0);     // no state sales tax
  });

  it("validates a Swiss UID including its check digit", () => {
    expect(CH.validateTaxId("CHE-123.456.788")).toBe(true);
    expect(CH.validateTaxId("CHE-123.456.788 MWST")).toBe(true);
    expect(CH.validateTaxId("CHE123456788")).toBe(true);
    expect(CH.validateTaxId("CHE-123.456.789")).toBe(false); // wrong check digit
    expect(CH.validateTaxId("CHE-123.456")).toBe(false);
    expect(CH.validateTaxId("94-3217831")).toBe(false);
  });

  it("validates a US EIN", () => {
    expect(US.validateTaxId("94-3217831")).toBe(true);
    expect(US.validateTaxId("943217831")).toBe(true);
    expect(US.validateTaxId("CHE-123.456.788")).toBe(false);
    expect(US.validateTaxId("94-321783")).toBe(false);
  });

  it("lays out the Swiss MWST return in its legal boxes", () => {
    const agg: TaxAggregate = {
      currency: "CHF",
      from: "2025-01-01",
      to: "2025-03-31",
      sales: [
        { code: "MWST-81", name: "Normalsatz", kind: "vat", rateBp: 810, reclaimable: false, reportBox: "302", net: 1_000_000, tax: 81_000 },
        { code: "MWST-26", name: "Reduziert", kind: "vat", rateBp: 260, reclaimable: false, reportBox: "312", net: 200_000, tax: 5_200 },
        { code: "MWST-EXPORT", name: "Export", kind: "zero_rated", rateBp: 0, reclaimable: false, reportBox: "220", net: 500_000, tax: 0 },
        { code: "MWST-AUSGENOMMEN", name: "Ausgenommen", kind: "exempt", rateBp: 0, reclaimable: false, reportBox: "230", net: 100_000, tax: 0 },
      ],
      purchases: [
        { code: "VST-81-MAT", name: "Vorsteuer Material", kind: "vat", rateBp: 810, reclaimable: true, reportBox: "400", inputAccountRole: "tax_input", net: 300_000, tax: 24_300 },
        { code: "VST-81-INV", name: "Vorsteuer Invest", kind: "vat", rateBp: 810, reclaimable: true, reportBox: "405", inputAccountRole: "tax_input_capex", net: 100_000, tax: 8_100 },
      ],
      untaxedSalesNet: 0,
    };

    const result = CH.buildTaxReturn(agg, { periodKey: "2025-Q1" });
    const box = Object.fromEntries(result.boxes.map((b) => [b.code, b.amount]));

    expect(box["200"]).toBe(1_800_000);          // all turnover
    expect(box["220"]).toBe(500_000);            // exports
    expect(box["230"]).toBe(100_000);            // exempt
    expect(box["289"]).toBe(600_000);            // total deductions
    expect(box["299"]).toBe(1_200_000);          // taxable turnover
    expect(box["301"]).toBe(1_000_000);
    expect(box["302"]).toBe(81_000);
    expect(box["311"]).toBe(200_000);
    expect(box["312"]).toBe(5_200);
    expect(box["399"]).toBe(86_200);             // total tax due
    expect(box["400"]).toBe(24_300);
    expect(box["405"]).toBe(8_100);
    expect(box["479"]).toBe(32_400);             // total input tax
    expect(result.netPayable).toBe(86_200 - 32_400);
    expect(box["500"]).toBe(53_800);             // payable, so box 500 not 510
    expect(result.formName).toMatch(/MWST-Abrechnung/);
  });

  it("shows a Swiss refund in box 510 rather than a negative box 500", () => {
    const agg: TaxAggregate = {
      currency: "CHF", from: "2025-01-01", to: "2025-03-31",
      sales: [{ code: "MWST-81", name: "Normalsatz", kind: "vat", rateBp: 810, reclaimable: false, reportBox: "302", net: 100_000, tax: 8_100 }],
      purchases: [{ code: "VST-81-MAT", name: "Vorsteuer", kind: "vat", rateBp: 810, reclaimable: true, reportBox: "400", inputAccountRole: "tax_input", net: 500_000, tax: 40_500 }],
      untaxedSalesNet: 0,
    };
    const result = CH.buildTaxReturn(agg, { periodKey: "2025-Q1" });
    const box = Object.fromEntries(result.boxes.map((b) => [b.code, b.amount]));
    expect(result.netPayable).toBe(-32_400);
    expect(box["510"]).toBe(32_400);   // stated positive, as the form does
    expect(box["500"]).toBeUndefined();
  });

  it("puts reverse-charge input tax in the box its account implies", () => {
    const reverseCharge = (role: string) =>
      CH.buildTaxReturn(
        {
          currency: "CHF", from: "2025-01-01", to: "2025-03-31",
          sales: [],
          purchases: [{
            code: "MWST-BEZUG", name: "Bezugsteuer", kind: "reverse_charge", rateBp: 810,
            reclaimable: true, reportBox: "382", inputAccountRole: role, net: 100_000, tax: 8_100,
          }],
          untaxedSalesNet: 0,
        },
        { periodKey: "2025-Q1" },
      );

    const services = Object.fromEntries(reverseCharge("tax_input").boxes.map((b) => [b.code, b.amount]));
    expect(services["382"]).toBe(8_100);  // declared as owed
    expect(services["400"]).toBe(8_100);  // and reclaimed, under services
    expect(services["405"]).toBe(0);

    const capex = Object.fromEntries(reverseCharge("tax_input_capex").boxes.map((b) => [b.code, b.amount]));
    expect(capex["400"]).toBe(0);
    expect(capex["405"]).toBe(8_100);     // same code, other box, driven by the account
  });

  it("flags revenue booked with no tax code at all", () => {
    const agg: TaxAggregate = {
      currency: "CHF", from: "2025-01-01", to: "2025-03-31",
      sales: [], purchases: [], untaxedSalesNet: 250_000,
    };
    const ch = CH.buildTaxReturn(agg, { periodKey: "2025-Q1" });
    expect(ch.notes?.some((n) => /MWST-Code/.test(n))).toBe(true);
    const us = US.buildTaxReturn(agg, { periodKey: "2025-Q1", subdivision: "CA" });
    expect(us.notes?.some((n) => /no tax code/.test(n))).toBe(true);
  });

  it("builds a US sales tax summary", () => {
    const agg: TaxAggregate = {
      currency: "USD", from: "2025-01-01", to: "2025-03-31",
      sales: [
        { code: "CA-SALES", name: "California", kind: "sales_tax", rateBp: 725, reclaimable: false, reportBox: "taxable_sales", net: 1_000_000, tax: 72_500 },
        { code: "NON-TAXABLE", name: "Exempt", kind: "exempt", rateBp: 0, reclaimable: false, reportBox: "nontaxable_sales", net: 200_000, tax: 0 },
      ],
      purchases: [],
      untaxedSalesNet: 0,
    };
    const result = US.buildTaxReturn(agg, { periodKey: "2025-Q1", subdivision: "CA" });
    const box = Object.fromEntries(result.boxes.map((b) => [b.code, b.amount]));
    expect(box.gross_sales).toBe(1_200_000);
    expect(box.taxable_sales).toBe(1_000_000);
    expect(box.nontaxable_sales).toBe(200_000);
    expect(box.tax_collected).toBe(72_500);
    expect(result.netPayable).toBe(72_500);
    expect(result.formName).toMatch(/California/);
  });
});

describe("routing", () => {
  it("matches literal and parameterized paths", () => {
    const m = matchRoute("GET", "/v1/entities/ent_abc/invoices/inv_123");
    expect(m).not.toBeNull();
    expect(m).not.toBe("method_mismatch");
    expect((m as { route: { op: string } }).route.op).toBe("getInvoice");
    expect((m as { params: Record<string, string> }).params).toEqual({ entityId: "ent_abc", docId: "inv_123" });
  });

  it("distinguishes a wrong method from a wrong path", () => {
    expect(matchRoute("DELETE", "/v1/entities/ent_abc/invoices")).toBe("method_mismatch");
    expect(matchRoute("GET", "/v1/entities/ent_abc/nonsense")).toBeNull();
    expect(allowedMethods("/v1/entities/ent_abc/invoices").sort()).toEqual(["GET", "POST"]);
  });

  it("tolerates a trailing slash", () => {
    expect(matchRoute("GET", "/v1/discover/")).not.toBeNull();
  });

  it("does not let a static segment be captured as a parameter", () => {
    // /reports/trial-balance must not match /:accountRef-style patterns.
    const m = matchRoute("GET", "/v1/entities/ent_abc/reports/trial-balance");
    expect((m as { route: { op: string } }).route.op).toBe("trialBalance");
  });

  it("suggests the route you meant on a typo", () => {
    const s = suggestRoutes("/v1/entities/ent_abc/invoces");
    expect(s[0].path).toBe("/v1/entities/:entityId/invoices");

    const s2 = suggestRoutes("/v1/entities/ent_abc/reports/balance-sheat");
    expect(s2[0].path).toBe("/v1/entities/:entityId/reports/balance-sheet");
  });
});

describe("route table and registry agree", () => {
  it("every route has an implementation of the right kind", () => {
    for (const r of ROUTES) {
      const table = r.kind === "query" ? QUERY_OPS : MUTATION_OPS;
      expect(table[r.op], `${r.method} ${r.path} → missing op "${r.op}"`).toBeTypeOf("function");
    }
  });

  it("no operation is orphaned", () => {
    const used = new Set(ROUTES.map((r) => r.op));
    for (const op of [...Object.keys(QUERY_OPS), ...Object.keys(MUTATION_OPS)]) {
      expect(used.has(op), `op "${op}" is not reachable from any route`).toBe(true);
    }
  });

  it("every route is documented for the discovery manifest", () => {
    for (const r of ROUTES) {
      expect(r.summary.length, `${r.path} has no summary`).toBeGreaterThan(10);
      expect(r.group.length).toBeGreaterThan(0);
    }
  });

  it("routes do not collide", () => {
    const seen = new Set<string>();
    for (const r of ROUTES) {
      const key = `${r.method} ${r.path.replace(/:[^/]+/g, ":p")}`;
      expect(seen.has(key), `duplicate route ${key}`).toBe(false);
      seen.add(key);
    }
  });

  it("writes require a write scope and reads do not require more than read", () => {
    for (const r of ROUTES) {
      if (r.public) continue;
      if (r.kind === "mutation") expect(["write", "admin"]).toContain(r.scope);
      else expect(["read", "admin"]).toContain(r.scope);
    }
  });
});
