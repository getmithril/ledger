// Unit tests for the pure layers.
//
// These cover the arithmetic and the jurisdiction logic — the places where a
// bug is silent rather than loud. An off-by-one in an error message shows up
// immediately; a rounding rule that is half-even instead of half-up produces
// books that balance perfectly and are wrong by a rappen a quarter.

import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  allocateProportionally,
  convertMinor,
  convertMinorInverse,
  formatMinor,
  minorUnitExponent,
  roundHalfUp,
  taxInGross,
  taxOnNet,
  type BaseMinor,
  type DocMinor,
} from "../lib/money";
import { settleAcrossCurrencies, settlementIsImplausible } from "../model/fx";
import { addDays, daysBetween, endOfMonth, quarterKey, resolveRange, taxPeriodKey, taxPeriodRange } from "../lib/dates";
import { LedgerError } from "../lib/errors";
import {
  assignableRoles,
  can,
  capabilitiesForKey,
  CAPABILITIES,
  CAPABILITY_META,
  isAllowlistedOperator,
  mayReachEntity,
  ORGANIZATION_ROLES,
  permissionsFor,
  RESTRICTED_TO_ADMIN,
  ROLE_META,
  type PermissionOverrides,
} from "../lib/permissions";
import {
  fit,
  isProse,
  TOOL_TEXT_MAX,
  TRANSCRIPT_BYTES_MAX,
  type Turn,
} from "../lib/transcript";
import { pageOf } from "../model/paginate";
import { CH } from "../jurisdictions/ch";
import { US } from "../jurisdictions/us";
import { getJurisdiction, listJurisdictions } from "../jurisdictions";
import { acceptedQueryParams, matchRoute, allowedMethods, suggestRoutes, ROUTES, type MatchedRoute } from "../api/routes";
import { rejectUnknownQuery } from "../lib/request";
import { ACCOUNT_SUBTYPES, DEFAULT_SUBTYPE, resolveSubtype } from "../ops/accounts";
import { PNL_SECTIONS } from "../ops/reports";
import { matchesDimensions, parseDimensionFilter } from "../model/dimensions";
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
    expect(taxOnNet(1_000_000, 81_000)).toBe(81_000); // 8.1% of 10 000.00
    expect(taxOnNet(1_000_000, 26_000)).toBe(26_000);
    expect(taxOnNet(999, 81_000)).toBe(81); // 80.919 → 81
    expect(taxOnNet(1_000_000, 0)).toBe(0);
  });

  it("extracts tax from a gross amount", () => {
    expect(taxInGross(1_081_000, 81_000)).toBe(81_000);
    expect(taxInGross(108_100, 81_000)).toBe(8_100);
    // Round-trips: taking tax out of a gross built from a net returns the net.
    for (const net of [1, 7, 99, 12_345, 1_000_000]) {
      const gross = net + taxOnNet(net, 81_000);
      expect(gross - taxInGross(gross, 81_000)).toBe(net);
    }
  });

  it("holds a rate that basis points would have to round", () => {
    // 8.625% — San Francisco's combined rate — is 862.5 bp, not an integer.
    for (const net of [1, 7, 99, 349_900, 1_000_000]) {
      const gross = net + taxOnNet(net, 86_250);
      expect(gross - taxInGross(gross, 86_250)).toBe(net);
    }
    expect(taxOnNet(349_900, 86_250)).toBe(30_179); // the Apple receipt, to the cent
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

  it("US state rates are quoted exactly, including the three-decimal ones", () => {
    const rateFor = (state: string) =>
      US.taxCodes({ subdivision: state }).find((t) => t.code === `${state}-SALES`)?.ratePpm;
    expect(rateFor("CA")).toBe(72_500);   // 7.25%
    expect(rateFor("NY")).toBe(40_000);   // 4%
    expect(rateFor("MN")).toBe(68_750);   // 6.875% exactly — 687.5 bp could not hold it
    expect(rateFor("NJ")).toBe(66_250);   // 6.625%
    expect(rateFor("MO")).toBe(42_250);   // 4.225%
    expect(rateFor("NM")).toBe(48_750);   // 4.875%
    expect(rateFor("OR")).toBe(0);        // no state sales tax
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
        { code: "MWST-81", name: "Normalsatz", kind: "vat", ratePpm: 81_000, reclaimable: false, reportBox: "302", net: 1_000_000, tax: 81_000 },
        { code: "MWST-26", name: "Reduziert", kind: "vat", ratePpm: 26_000, reclaimable: false, reportBox: "312", net: 200_000, tax: 5_200 },
        { code: "MWST-EXPORT", name: "Export", kind: "zero_rated", ratePpm: 0, reclaimable: false, reportBox: "220", net: 500_000, tax: 0 },
        { code: "MWST-AUSGENOMMEN", name: "Ausgenommen", kind: "exempt", ratePpm: 0, reclaimable: false, reportBox: "230", net: 100_000, tax: 0 },
      ],
      purchases: [
        { code: "VST-81-MAT", name: "Vorsteuer Material", kind: "vat", ratePpm: 81_000, reclaimable: true, reportBox: "400", inputAccountRole: "tax_input", net: 300_000, tax: 24_300 },
        { code: "VST-81-INV", name: "Vorsteuer Invest", kind: "vat", ratePpm: 81_000, reclaimable: true, reportBox: "405", inputAccountRole: "tax_input_capex", net: 100_000, tax: 8_100 },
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
      sales: [{ code: "MWST-81", name: "Normalsatz", kind: "vat", ratePpm: 81_000, reclaimable: false, reportBox: "302", net: 100_000, tax: 8_100 }],
      purchases: [{ code: "VST-81-MAT", name: "Vorsteuer", kind: "vat", ratePpm: 81_000, reclaimable: true, reportBox: "400", inputAccountRole: "tax_input", net: 500_000, tax: 40_500 }],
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
            code: "MWST-BEZUG", name: "Bezugsteuer", kind: "reverse_charge", ratePpm: 81_000,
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
        { code: "CA-SALES", name: "California", kind: "sales_tax", ratePpm: 72_500, reclaimable: false, reportBox: "taxable_sales", net: 1_000_000, tax: 72_500 },
        { code: "NON-TAXABLE", name: "Exempt", kind: "exempt", ratePpm: 0, reclaimable: false, reportBox: "nontaxable_sales", net: 200_000, tax: 0 },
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


describe("dimension filters", () => {
  it("parses one axis and several", () => {
    expect(parseDimensionFilter("cost_center:eng")).toEqual({ cost_center: "eng" });
    expect(parseDimensionFilter("cost_center:eng,project:atlas")).toEqual({
      cost_center: "eng",
      project: "atlas",
    });
    expect(parseDimensionFilter(undefined)).toBeNull();
  });

  it("tolerates a colon inside the value", () => {
    expect(parseDimensionFilter("ref:INV:2025:001")).toEqual({ ref: "INV:2025:001" });
  });

  it("rejects a filter with no value rather than matching everything", () => {
    expect(() => parseDimensionFilter("cost_center")).toThrow(LedgerError);
    expect(() => parseDimensionFilter("cost_center:")).toThrow(LedgerError);
  });

  it("matches on every axis in the filter, not any", () => {
    const line = { dimensions: { cost_center: "eng", project: "atlas" } };
    expect(matchesDimensions(line, null)).toBe(true);
    expect(matchesDimensions(line, { cost_center: "eng" })).toBe(true);
    expect(matchesDimensions(line, { cost_center: "eng", project: "atlas" })).toBe(true);
    expect(matchesDimensions(line, { cost_center: "eng", project: "orion" })).toBe(false);
    expect(matchesDimensions(line, { cost_center: "sales" })).toBe(false);
  });

  it("selects untagged lines with __unallocated", () => {
    const tagged = { dimensions: { cost_center: "eng" } };
    const untagged = { dimensions: { project: "atlas" } };
    const bare = {};
    expect(matchesDimensions(tagged, { cost_center: "__unallocated" })).toBe(false);
    expect(matchesDimensions(untagged, { cost_center: "__unallocated" })).toBe(true);
    expect(matchesDimensions(bare, { cost_center: "__unallocated" })).toBe(true);
  });

  it("treats a line with no dimensions at all as unmatched by a value filter", () => {
    expect(matchesDimensions({}, { cost_center: "eng" })).toBe(false);
  });
});

describe("new routes are wired like the rest", () => {
  it("binary routes are marked and match", () => {
    const upload = matchRoute("POST", "/v1/entities/ent_a/documents/upload");
    expect((upload as { route: { binary?: string } }).route.binary).toBe("upload");

    const download = matchRoute("GET", "/v1/entities/ent_a/documents/doc_b/content");
    expect((download as { route: { binary?: string } }).route.binary).toBe("download");
  });

  it("the upload path is not swallowed by the :documentId pattern", () => {
    // POST /documents/upload and GET /documents/:documentId are the same shape;
    // the literal segment has to win on the route that declares it.
    const upload = matchRoute("POST", "/v1/entities/ent_a/documents/upload");
    expect((upload as { route: { op: string } }).route.op).toBe("createDocument");
    expect((upload as { params: Record<string, string> }).params.documentId).toBeUndefined();

    const get = matchRoute("GET", "/v1/entities/ent_a/documents/doc_b");
    expect((get as { route: { op: string } }).route.op).toBe("getDocument");
  });

  it("a follow-up is a POST onto the session, not onto the collection", () => {
    // The two POSTs under `/sessions` are one segment apart, and the wrong one
    // winning would turn every follow-up into a brand new session.
    const ask = matchRoute("POST", "/v1/entities/ent_a/sessions/ses_b/messages");
    expect((ask as { route: { op: string } }).route.op).toBe("askAgentSession");
    expect((ask as { params: Record<string, string> }).params).toMatchObject({
      entityId: "ent_a",
      sessionId: "ses_b",
    });

    const open = matchRoute("POST", "/v1/entities/ent_a/sessions");
    expect((open as { route: { op: string } }).route.op).toBe("openAgentSession");
  });

  it("dimension routes resolve", () => {
    expect((matchRoute("GET", "/v1/entities/ent_a/dimensions") as { route: { op: string } }).route.op).toBe(
      "listDimensions",
    );
    const value = matchRoute("PATCH", "/v1/entities/ent_a/dimensions/cost_center/values/eng");
    expect((value as { params: Record<string, string> }).params).toMatchObject({
      axisRef: "cost_center",
      valueRef: "eng",
    });
    expect((matchRoute("GET", "/v1/entities/ent_a/reports/dimension-pnl") as { route: { op: string } }).route.op).toBe(
      "dimensionProfitAndLoss",
    );
  });

  it("document deletion is the only DELETE on an entity resource", () => {
    expect(allowedMethods("/v1/entities/ent_a/documents/doc_b").sort()).toEqual(["DELETE", "GET", "PATCH"]);
  });
});

describe("settling a document in another currency", () => {
  const D = (n: number) => n as DocMinor;
  const B = (n: number) => n as BaseMinor;
  const base = { documentCurrency: "PHP", functionalCurrency: "USD", documentRate: 1_718_000 };

  it("leaves a same-currency settlement exactly as it was", () => {
    const s = settleAcrossCurrencies({
      baseAmount: B(50_000),
      amountDue: D(120_000),
      documentCurrency: "USD",
      functionalCurrency: "USD",
      documentRate: 100_000_000,
    });
    expect(s).toEqual({ applied: 50_000, appliedBase: 50_000 });
  });

  it("clears a foreign payable in its own currency, not the payer's", () => {
    // PHP 168,000.00 booked at 0.01718 is USD 2,886.24. Paying that USD figure
    // has to clear PHP 168,000.00 — not "168,000.00 of something".
    const s = settleAcrossCurrencies({ ...base, baseAmount: B(288_624), amountDue: D(16_800_000) });
    expect(s.applied).toBe(16_800_000);
    expect(s.appliedBase).toBe(288_624);
  });

  it("closes a balance whose round-trip is a minor unit short", () => {
    // PLN 2,952.00 @ 0.2735 is USD 807.37; converting 807.37 back gives
    // 2,951.99, and a bill one grosz short of paid is a bill nobody can close.
    const s = settleAcrossCurrencies({
      baseAmount: B(80_737),
      amountDue: D(295_200),
      documentCurrency: "PLN",
      functionalCurrency: "USD",
      documentRate: 27_350_000,
    });
    expect(s.applied).toBe(295_200);
    expect(s.appliedBase).toBe(80_737);
  });

  it("reads an explicit amount in the document's currency", () => {
    const s = settleAcrossCurrencies({ ...base, baseAmount: B(288_624), amountDue: D(16_800_000), explicit: D(1_000_000) });
    expect(s.applied).toBe(1_000_000);
    expect(s.appliedBase).toBe(17_180);
  });

  // The rule the engine got wrong for three releases: with no stated amount, a
  // match settles the document, and the rate having moved does not change that.
  // What it changes is the cash, and the difference is FX.
  it("settles in full whichever way the rate has moved", () => {
    for (const moved of [286_440, 288_624, 291_000, 250_000, 330_000]) {
      const s = settleAcrossCurrencies({ ...base, baseAmount: B(moved), amountDue: D(16_800_000) });
      expect(s.applied).toBe(16_800_000);      // the payable goes, entirely
      expect(s.appliedBase).toBe(288_624);     // at what it was carried at
    }
  });

  it("never leaves a balance that no further payment could clear", () => {
    // The phantom-stub property. For any plausible rate movement, settling
    // without an explicit amount must extinguish the document exactly.
    for (const rate of [1_500_000, 1_705_000, 1_718_000, 1_900_000, 2_100_000]) {
      for (const due of [1, 99, 16_800_000, 18_900_000]) {
        const carrying = convertMinor(due, "PHP", "USD", 1_718_000);
        for (const drift of [0.85, 0.97, 1, 1.03, 1.2]) {
          const s = settleAcrossCurrencies({
            ...base, documentRate: 1_718_000,
            baseAmount: B(Math.round(carrying * drift)), amountDue: D(due),
          });
          expect(s.applied).toBe(due);
          expect(s.appliedBase).toBe(carrying);
        }
      }
      expect(rate).toBeGreaterThan(0);
    }
  });

  it("flags a settlement too far from the carrying value to be a rate movement", () => {
    expect(settlementIsImplausible(B(288_624), B(288_624))).toBe(false);
    expect(settlementIsImplausible(B(300_000), B(288_624))).toBe(false);  // 4% — a normal move
    expect(settlementIsImplausible(B(144_312), B(288_624))).toBe(true);   // half — a part payment
    expect(settlementIsImplausible(B(600_000), B(288_624))).toBe(true);   // double — the wrong document
  });
});

describe("inverse conversion", () => {
  it("round-trips a rate in the direction a bank feed needs", () => {
    expect(convertMinorInverse(288_624, "PHP", "USD", 1_718_000)).toBe(16_800_000);
    expect(convertMinorInverse(1234, "USD", "USD", 1)).toBe(1234);
  });

  it("respects minor-unit exponents in both directions", () => {
    // JPY 118,800 (zero-decimal) at 0.00643 is USD 763.884, which stores as
    // 76388 — so converting back lands one yen low. The round trip is lossy by
    // construction, which is why settlement compares carrying values instead of
    // trusting this direction to close a balance.
    expect(convertMinor(118_800, "JPY", "USD", 643_000)).toBe(76_388);
    expect(convertMinorInverse(76_388, "JPY", "USD", 643_000)).toBe(118_799);
  });
});

describe("account subtypes", () => {
  it("defaults from the type instead of leaving the account unreportable", () => {
    expect(resolveSubtype("expense", undefined)).toBe("operating_expense");
    expect(resolveSubtype("income", undefined)).toBe("other_income");
    expect(resolveSubtype("asset", undefined)).toBe("other_current_asset");
    for (const type of ["asset", "liability", "equity", "income", "expense"] as const) {
      expect(ACCOUNT_SUBTYPES[type], `${type} default is not in its own vocabulary`).toContain(
        DEFAULT_SUBTYPE[type],
      );
    }
  });

  it("rejects a subtype that belongs to another type, and says which are valid", () => {
    // "fixed_asset" is real, but not on an expense account. A silent accept
    // here is an expense that reports as neither.
    try {
      resolveSubtype("expense", "fixed_asset");
      expect.unreachable("expected a rejection");
    } catch (e) {
      expect(e).toBeInstanceOf(LedgerError);
      const body = (e as LedgerError).body;
      expect(body.code).toBe("invalid_field");
      expect(body.field).toBe("subtype");
      expect(body.hint).toContain("operating_expense");
    }
  });

  it("covers every subtype the jurisdiction packs actually use", () => {
    // The packs seed accounts directly rather than through createAccount, so
    // a subtype used there but missing here would be a chart the API cannot
    // reproduce by hand.
    for (const pack of [US, CH]) {
      for (const a of pack.accounts) {
        expect(
          (ACCOUNT_SUBTYPES[a.type] as readonly string[]).includes(a.subtype),
          `${pack.code} ${a.code} uses subtype "${a.subtype}" which is not valid for a ${a.type}`,
        ).toBe(true);
      }
    }
  });
});

describe("income statement sections", () => {
  it("every income and expense subtype has a line to appear on", () => {
    // The P&L and the balance sheet are the same result computed two ways, and
    // the balance sheet counts an account whatever its subtype. A subtype with
    // no section is therefore not a cosmetic gap — it is a P&L that disagrees
    // with the balance sheet and still passes every balance check.
    const placed = new Set(Object.values(PNL_SECTIONS).flat());
    for (const subtype of [...ACCOUNT_SUBTYPES.income, ...ACCOUNT_SUBTYPES.expense]) {
      expect(placed, `subtype "${subtype}" appears on no line of the income statement`).toContain(subtype);
    }
  });
});

describe("query parameters", () => {
  it("rejects an unknown parameter and suggests the one that was meant", () => {
    try {
      rejectUnknownQuery({ as_at: "2025-12-31" }, ["as_of", "period"], "GET /reports/ap-aging");
      expect.unreachable("expected a rejection");
    } catch (e) {
      expect(e).toBeInstanceOf(LedgerError);
      const body = (e as LedgerError).body;
      expect(body.code).toBe("invalid_field");
      expect(body.field).toBe("as_at");
      expect(body.hint).toContain("did you mean `as_of`");
    }
  });

  it("lets declared and ambient parameters through", () => {
    const route = matchRoute("GET", "/v1/entities/ent_a/reports/ap-aging");
    const accepted = acceptedQueryParams((route as MatchedRoute).route);
    expect(accepted).toContain("as_of");
    expect(accepted).toContain("dry_run");
    expect(() => rejectUnknownQuery({ as_of: "2025-12-31" }, accepted, "x")).not.toThrow();
  });

  it("declares every parameter the implementation reads", () => {
    // The route table is what /v1/discover publishes and now also what the
    // HTTP layer enforces, so a parameter an op reads but the table does not
    // declare is one that 400s in production while appearing to work here.
    const byFn = queryParamsReadByFunction();
    const implOf = opImplementations();
    for (const route of ROUTES) {
      // Most ops are `name: module.name`; a few share one implementation
      // through a lambda, and a couple are re-exported under their own name.
      const read = byFn[implOf[route.op] ?? route.op];
      if (!read) continue;
      const declared = acceptedQueryParams(route);
      for (const p of read) {
        expect(declared, `${route.method} ${route.path} reads \`${p}\` but does not declare it`).toContain(p);
      }
    }
  });
});

describe("body fields", () => {
  it("declares every field the implementation accepts", () => {
    // The same guarantee the query-parameter test gives, for the other half of
    // a request. `/v1/discover` is the only documentation this API has, and an
    // accepted-but-undocumented field is one a caller can only find by sending
    // something wrong and reading the `accepted` list out of the rejection —
    // which is how every body on this table was discovered the first time.
    const byFn = bodyFieldsAcceptedByFunction();
    const implOf = opImplementations();
    for (const route of ROUTES) {
      const accepted = byFn[implOf[route.op] ?? route.op];
      if (!accepted) continue;
      const declared = Object.keys(route.body ?? {});
      for (const f of accepted) {
        expect(declared, `${route.method} ${route.path} accepts \`${f}\` but does not document it`).toContain(f);
      }
    }
  });

  it("documents nothing the implementation would reject", () => {
    const byFn = bodyFieldsAcceptedByFunction();
    const implOf = opImplementations();
    for (const route of ROUTES) {
      const accepted = byFn[implOf[route.op] ?? route.op];
      if (!accepted) continue;
      for (const f of Object.keys(route.body ?? {})) {
        expect(accepted, `${route.method} ${route.path} documents \`${f}\` but rejects it`).toContain(f);
      }
    }
  });
});

/** Every field name an op passes to `rejectUnknown(body, …)`, by function name,
 *  straight from the source — including the shared `const X_FIELDS` lists and
 *  the `.filter(…)` an update endpoint uses to drop its immutable key. */
function bodyFieldsAcceptedByFunction(): Record<string, string[]> {
  const dir = new URL("../ops/", import.meta.url);
  const out: Record<string, string[]> = {};
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
    const src = readFileSync(new URL(file, dir), "utf8");

    // `const NAME = ["a", "b"] as const;` — the shared field lists.
    const lists: Record<string, string[]> = {};
    for (const m of src.matchAll(/const (\w+_FIELDS) = \[([^\]]*)\] as const/g)) {
      lists[m[1]] = [...m[2].matchAll(/"([^"]+)"/g)].map((q) => q[1]);
    }

    const parts = src.split(/\nexport async function (\w+)/);
    for (let i = 1; i < parts.length; i += 2) {
      const [name, body] = [parts[i], parts[i + 1]];
      const call = body.match(/rejectUnknown\(body,([\s\S]*?)\);/);
      if (!call) continue;
      // Drop the trailing label argument: everything after the last comma.
      const arg = call[1].slice(0, call[1].lastIndexOf(",")).trim();
      let fields: string[] | undefined;
      if (arg.startsWith("[")) {
        fields = [...arg.matchAll(/"([^"]+)"/g)].map((q) => q[1]);
      } else {
        const listName = arg.match(/^(\w+_FIELDS)/)?.[1];
        fields = listName ? lists[listName] : undefined;
        // `X_FIELDS.filter((f) => f !== "code" && f !== "values")`
        if (fields) {
          const dropped = [...arg.matchAll(/!==\s*"([^"]+)"/g)].map((q) => q[1]);
          fields = fields.filter((f) => !dropped.includes(f));
        }
      }
      if (fields?.length) out[name] = fields;
    }
  }
  return out;
}

/** op name → the name of the function that actually implements it, following
 *  the one-line lambdas the registry uses to share an implementation. */
function opImplementations(): Record<string, string> {
  const src = readFileSync(new URL("../api/registry.ts", import.meta.url), "utf8");
  const out: Record<string, string> = {};
  for (const m of src.matchAll(/^ {2}(\w+):\s*(?:\([\w, ]*\) =>\s*)?\w+\.(\w+)/gm)) {
    out[m[1]] = m[2];
  }
  return out;
}

/** Every `input.query.x` an op reads, by function name, straight from the source. */
function queryParamsReadByFunction(): Record<string, string[]> {
  const dir = new URL("../ops/", import.meta.url);
  const out: Record<string, string[]> = {};
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
    const src = readFileSync(new URL(file, dir), "utf8");
    const parts = src.split(/\nexport async function (\w+)/);
    for (let i = 1; i < parts.length; i += 2) {
      const [name, body] = [parts[i], parts[i + 1]];
      const found = new Set([...body.matchAll(/input\.query\.(\w+)/g)].map((m) => m[1]));
      if (/const q = input\.query/.test(body)) {
        // `q` is also the name Convex index builders take, so drop their methods.
        const INDEX_BUILDER = ["eq", "gt", "gte", "lt", "lte", "neq", "field", "order"];
        for (const m of body.matchAll(/(?<![\w.])q\.(\w+)/g)) {
          if (!INDEX_BUILDER.includes(m[1])) found.add(m[1]);
        }
      }
      // Pagination is read inside readLimit/pageOf rather than by name here.
      if (/readLimit\(|pageOf\(/.test(body)) {
        found.add("limit");
        found.add("cursor");
      }
      if (found.size) out[name] = [...found];
    }
  }
  return out;
}

describe("the money-unit boundary", () => {
  // Branding only holds the line if the casts stay in one place. This is the
  // same reasoning as the route-table/registry drift test: the guarantee is
  // worth nothing if any file can quietly opt out of it.
  const SOURCE_DIRS = ["lib", "model", "ops", "api", "jurisdictions"];
  const ALLOWED = "model/units.ts";

  function sourceFiles(dir: string, prefix: string): Array<{ path: string; text: string }> {
    const out: Array<{ path: string; text: string }> = [];
    for (const e of readdirSync(new URL(`../${dir}`, import.meta.url), { withFileTypes: true })) {
      if (e.isDirectory()) out.push(...sourceFiles(`${dir}/${e.name}`, `${prefix}${e.name}/`));
      else if (e.name.endsWith(".ts")) {
        out.push({
          path: `${prefix}${e.name}`,
          text: readFileSync(new URL(`../${dir}/${e.name}`, import.meta.url), "utf8"),
        });
      }
    }
    return out;
  }

  it("casts a raw number into a money unit in exactly one file", () => {
    const offenders: string[] = [];
    for (const dir of SOURCE_DIRS) {
      for (const f of sourceFiles(dir, `${dir}/`)) {
        if (f.path === ALLOWED) continue;
        // `as DocMinor` / `as BaseMinor` / `as TxnMinor` / `as Minor<...>`
        const casts = f.text.match(/\bas\s+(DocMinor|BaseMinor|TxnMinor|Minor<)/g);
        // lib/money.ts defines the helpers, so its own casts are the definitions.
        if (casts && f.path !== "lib/money.ts") offenders.push(`${f.path}: ${casts.join(", ")}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("keeps the three units mutually unassignable", () => {
    // A compile-time guarantee, asserted here so the intent is visible and a
    // future widening of the Minor type fails a test rather than passing quietly.
    const doc = 100 as DocMinor;
    const base = 100 as BaseMinor;
    // @ts-expect-error a document amount is not a functional-currency amount
    const wrong: BaseMinor = doc;
    // @ts-expect-error and the reverse does not hold either
    const alsoWrong: DocMinor = base;
    expect([wrong, alsoWrong]).toHaveLength(2);
  });
});

// ---------------------------------------------------------------- permissions

describe("permissions", () => {
  it("gives owner and admin everything, whatever the overrides say", () => {
    const stripped = { owner: [], admin: [], bookkeeper: [], viewer: [] } as PermissionOverrides;
    expect(permissionsFor("owner", stripped).size).toBe(CAPABILITIES.length);
    expect(permissionsFor("admin", stripped).size).toBe(CAPABILITIES.length);
  });

  it("keeps a viewer to reading by default", () => {
    expect([...permissionsFor("viewer")]).toEqual(["books.read"]);
    expect(can("viewer", "books.write")).toBe(false);
  });

  it("lets a bookkeeper keep books but not run the organization", () => {
    expect(can("bookkeeper", "books.write")).toBe(true);
    expect(can("bookkeeper", "periods.close")).toBe(true);
    expect(can("bookkeeper", "tax.file")).toBe(true);
    expect(can("bookkeeper", "members.manage")).toBe(false);
    expect(can("bookkeeper", "keys.manage")).toBe(false);
    expect(can("bookkeeper", "credentials.manage")).toBe(false);
  });

  it("honours an override that widens a lower role", () => {
    expect(can("viewer", "books.write")).toBe(false);
    expect(can("viewer", "books.write", { viewer: ["books.read", "books.write"] })).toBe(true);
  });

  it("refuses to hand a restricted capability to a lower role", () => {
    // The escalation path this list exists to close: an admin who grants
    // `members.manage` to viewers has made every viewer an admin.
    for (const restricted of RESTRICTED_TO_ADMIN) {
      expect(can("viewer", restricted, { viewer: [...CAPABILITIES] })).toBe(false);
      expect(can("bookkeeper", restricted, { bookkeeper: [...CAPABILITIES] })).toBe(false);
    }
  });

  it("drops a capability the build no longer has", () => {
    // Removing a capability must be safe: a stored override naming a dead one
    // loses it rather than throwing on every request that reads permissions.
    const withGhost = { viewer: ["books.read", "agents.summon"] };
    expect([...permissionsFor("viewer", withGhost)]).toEqual(["books.read"]);
  });

  it("stops a privilege ladder when assigning roles", () => {
    expect(assignableRoles("owner")).toContain("owner");
    expect(assignableRoles("admin")).not.toContain("owner");
    expect(assignableRoles("bookkeeper")).toEqual([]);
    expect(assignableRoles("viewer")).toEqual([]);
  });

  it("treats a key's scope as a ceiling and never as a grant", () => {
    // An admin-scoped key held by a bookkeeper is still a bookkeeper.
    const key = capabilitiesForKey("bookkeeper", ["admin"]);
    expect(key.has("books.write")).toBe(true);
    expect(key.has("members.manage")).toBe(false);
    expect(key.has("keys.manage")).toBe(false);
  });

  it("narrows an admin's own key to the scope it was minted at", () => {
    const readOnly = capabilitiesForKey("admin", ["read"]);
    expect([...readOnly]).toEqual(["books.read"]);

    const write = capabilitiesForKey("admin", ["write"]);
    expect(write.has("books.write")).toBe(true);
    expect(write.has("credentials.manage")).toBe(false);

    const full = capabilitiesForKey("admin", ["admin"]);
    expect(full.size).toBe(CAPABILITIES.length);
  });

  it("distinguishes 'every entity' from 'no entity'", () => {
    // The distinction that keeps a half-finished onboarding from meaning
    // "everything": undefined is the default, an empty array is a decision.
    expect(mayReachEntity("bookkeeper", undefined, "ent_a")).toBe(true);
    expect(mayReachEntity("bookkeeper", [], "ent_a")).toBe(false);
    expect(mayReachEntity("bookkeeper", ["ent_b"], "ent_a")).toBe(false);
    expect(mayReachEntity("bookkeeper", ["ent_a"], "ent_a")).toBe(true);
  });

  it("lets an owner and an admin reach books their row does not name", () => {
    // Honest rather than permissive: they hold `members.manage` and could widen
    // their own row, so a lock here would be one whose key is a click away.
    expect(mayReachEntity("owner", [], "ent_a")).toBe(true);
    expect(mayReachEntity("admin", ["ent_b"], "ent_a")).toBe(true);
  });

  it("matches an operator allowlist by address or whole domain", () => {
    expect(isAllowlistedOperator("max@getmithril.com", "@getmithril.com")).toBe(true);
    expect(isAllowlistedOperator("max@getmithril.com", "max@getmithril.com")).toBe(true);
    expect(isAllowlistedOperator("max@elsewhere.com", "@getmithril.com")).toBe(false);
    expect(isAllowlistedOperator("max@getmithril.com", undefined)).toBe(false);
    expect(isAllowlistedOperator(null, "@getmithril.com")).toBe(false);
  });

  it("keeps every capability and role described", () => {
    // The UI and the OAuth consent screen both render these. A capability with
    // no label ships as a blank row that nobody can decide about.
    for (const c of CAPABILITIES) {
      expect(CAPABILITY_META[c]?.label?.length).toBeGreaterThan(0);
      expect(CAPABILITY_META[c]?.hint?.length).toBeGreaterThan(0);
    }
    for (const r of ORGANIZATION_ROLES) {
      expect(ROLE_META[r]?.label?.length).toBeGreaterThan(0);
      expect(ROLE_META[r]?.blurb?.length).toBeGreaterThan(0);
    }
  });
});

describe("transcript fitting", () => {
  const prose = (text: string, role = "assistant"): Turn => ({
    role,
    text,
    at: "2026-08-12T10:00:00.000Z",
  });
  const call = (text: string): Turn => ({
    role: "assistant",
    text,
    at: "2026-08-12T10:00:00.000Z",
    kind: "tool_use",
    toolName: "post_journal_entry",
  });

  it("leaves a small conversation exactly as it found it", () => {
    const turns = [prose("What is the balance?", "user"), call("{}"), prose("It is 400.")];
    expect(fit(turns)).toEqual(turns);
  });

  it("cuts a long tool output down but never a long answer", () => {
    const long = "x".repeat(TOOL_TEXT_MAX * 3);
    const [answer, tool] = fit([prose(long), call(long)]);

    // The prose is the record. It survives at full length whatever it costs.
    expect(answer.text).toHaveLength(long.length);
    // The machinery is evidence, and the first part of it is the evidence.
    expect(tool.text.startsWith("x".repeat(TOOL_TEXT_MAX))).toBe(true);
    expect(tool.text).toContain("truncated");
    expect(tool.text.length).toBeLessThan(long.length);
  });

  it("drops the oldest tool calls when even trimmed they will not fit, and says so", () => {
    // Each trimmed call is ~1.5KB, so several hundred of them cannot fit the
    // budget however they are cut.
    const many = Array.from({ length: 900 }, (_, i) => call(`${i}:${"y".repeat(TOOL_TEXT_MAX * 2)}`));
    const kept = fit([prose("Reconcile January.", "user"), ...many, prose("Done — 900 entries.")]);

    expect(JSON.stringify(kept).length).toBeLessThanOrEqual(TRANSCRIPT_BYTES_MAX);

    // Both ends of the conversation are still there.
    expect(kept.some((t) => t.text === "Reconcile January.")).toBe(true);
    expect(kept.some((t) => t.text === "Done — 900 entries.")).toBe(true);

    // The head went, not the tail: "what did it just do" is the question a
    // finished session gets asked.
    const surviving = kept.filter((t) => t.kind === "tool_use");
    expect(surviving.length).toBeGreaterThan(0);
    expect(surviving[surviving.length - 1].text.startsWith("899:")).toBe(true);
    expect(surviving[0].text.startsWith("0:")).toBe(false);

    // And the gap is admitted rather than left for somebody to discover.
    expect(kept[0].toolName).toBe("elided");
    expect(kept[0].text).toMatch(/^\d+ earlier tool calls were dropped/);
  });

  it("keeps prose even when prose alone is over budget", () => {
    // Nothing left to drop: the loop has to stop rather than empty the record.
    const huge = Array.from({ length: 40 }, () => prose("z".repeat(20_000)));
    const kept = fit(huge);
    expect(kept).toHaveLength(huge.length);
    expect(kept.every((t) => t.text.length === 20_000)).toBe(true);
  });

  it("treats a turn with no kind as prose, which is what old rows are", () => {
    expect(isProse({})).toBe(true);
    expect(isProse({ kind: "text" })).toBe(true);
    expect(isProse({ kind: "tool_result" })).toBe(false);
  });
});

/**
 * The listing envelope.
 *
 * `page.count` is the size of the page in hand. That reads as obvious written
 * down and is not obvious at a call site, where `count` beside a list of rows
 * invites being rendered as the total — the journal screen did exactly that and
 * announced a truncated month as "50 entries of 50", complete at the moment it
 * was not. `has_more` is the only field that says a list was cut, so it gets a
 * test that fails if `count` ever starts meaning something else.
 */
describe("list paging", () => {
  const rows = Array.from({ length: 62 }, (_, i) => ({ id: `e${i + 1}` }));
  const key = (row: { id: string }) => row.id;

  it("counts the page in hand, never the result set behind it", () => {
    const first = pageOf(rows, 50, undefined, key);
    expect(first.data).toHaveLength(50);
    expect(first.page.count).toBe(50);
    expect(first.page.count).not.toBe(rows.length);
    // The one field a reader can trust to mean "there is more than this".
    expect(first.page.has_more).toBe(true);
    expect(first.page.next_cursor).toBe("e50");
  });

  it("walks the whole set by cursor, skipping and repeating nothing", () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    for (;;) {
      const page = pageOf(rows, 50, cursor, key);
      seen.push(...page.data.map(key));
      if (!page.page.has_more) break;
      cursor = page.page.next_cursor ?? undefined;
    }
    expect(seen).toEqual(rows.map(key));
  });

  it("says so on the last page rather than offering a cursor to nowhere", () => {
    const last = pageOf(rows, 50, "e50", key);
    expect(last.page.count).toBe(12);
    expect(last.page.has_more).toBe(false);
    expect(last.page.next_cursor).toBeNull();
  });

  it("does not claim more when the limit exactly covers the set", () => {
    const exact = pageOf(rows, 62, undefined, key);
    expect(exact.page.count).toBe(62);
    expect(exact.page.has_more).toBe(false);
    expect(exact.page.next_cursor).toBeNull();
  });
});
