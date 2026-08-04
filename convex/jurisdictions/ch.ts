// Switzerland.
//
// Included as the second jurisdiction precisely because it disagrees with the
// US on nearly everything a bookkeeping engine could accidentally hard-code:
//
//   - it is a VAT country, so input tax is a recoverable ASSET, not a cost;
//   - the return has numbered boxes with a legally fixed layout, not a
//     free-form summary;
//   - the standard chart of accounts (KMU-Kontenrahmen, after Sterchi) numbers
//     income in the 3000s and expenses in the 4000-6000s — the opposite way
//     round from the US chart's 4000s/5000s;
//   - there are two filing methods (effective vs. Saldosteuersatz) that compute
//     the amount owed completely differently;
//   - the filing cadence defaults to quarterly, and the tax id is a UID, not
//     an EIN.
//
// If the engine can serve both of these off one set of code paths, adding a
// third country is a data exercise. That is the whole reason this file exists.
//
// Rates are those in force since 1 January 2024: 8.1% normal, 2.6% reduced,
// 3.8% accommodation.

import type { AccountTemplate, JurisdictionPack, TaxAggregate, TaxCodeTemplate, TaxReturnResult } from "./types";

const accounts: AccountTemplate[] = [
  // 1 — Aktiven
  { code: "1000", name: "Kasse", type: "asset", subtype: "cash", role: "cash", systemLocked: true },
  { code: "1020", name: "Bankguthaben", type: "asset", subtype: "bank", role: "bank", systemLocked: true },
  { code: "1060", name: "Wertschriften", type: "asset", subtype: "other_current_asset" },
  { code: "1100", name: "Forderungen aus Lieferungen und Leistungen (Debitoren)", type: "asset", subtype: "accounts_receivable", role: "accounts_receivable", systemLocked: true },
  { code: "1109", name: "Delkredere", type: "asset", subtype: "accounts_receivable", description: "Wertberichtigung auf Debitoren." },
  { code: "1170", name: "Vorsteuer MWST auf Material, Waren und Dienstleistungen", type: "asset", subtype: "tax_asset", role: "tax_input", systemLocked: true, description: "Rückforderbare Vorsteuer — Ziffer 400 der MWST-Abrechnung." },
  { code: "1171", name: "Vorsteuer MWST auf Investitionen und übrigem Betriebsaufwand", type: "asset", subtype: "tax_asset", role: "tax_input_capex", systemLocked: true, description: "Rückforderbare Vorsteuer — Ziffer 405 der MWST-Abrechnung." },
  { code: "1176", name: "Verrechnungssteuer", type: "asset", subtype: "tax_asset" },
  { code: "1200", name: "Handelswaren", type: "asset", subtype: "inventory", role: "inventory" },
  { code: "1300", name: "Aktive Rechnungsabgrenzung", type: "asset", subtype: "other_current_asset", role: "prepaid_expenses" },
  { code: "1500", name: "Maschinen und Apparate", type: "asset", subtype: "fixed_asset", role: "fixed_assets" },
  { code: "1509", name: "Wertberichtigungen Maschinen und Apparate", type: "asset", subtype: "fixed_asset", role: "accumulated_depreciation" },
  { code: "1520", name: "Büromaschinen, Informatik, Kommunikationstechnologie", type: "asset", subtype: "fixed_asset" },
  { code: "1900", name: "Zwischenkonto (unklare Posten)", type: "asset", subtype: "other_current_asset", role: "suspense", description: "Auffangkonto für noch nicht zuordenbare Bewegungen. Muss beim Abschluss ausgeglichen sein." },

  // 2 — Passiven
  { code: "2000", name: "Verbindlichkeiten aus Lieferungen und Leistungen (Kreditoren)", type: "liability", subtype: "accounts_payable", role: "accounts_payable", systemLocked: true },
  { code: "2100", name: "Kurzfristige Bankverbindlichkeiten", type: "liability", subtype: "other_current_liability" },
  { code: "2200", name: "Geschuldete MWST (Umsatzsteuer)", type: "liability", subtype: "tax_liability", role: "tax_output", systemLocked: true, description: "Auf Umsätzen geschuldete Mehrwertsteuer — Ziffern 301/311/341." },
  { code: "2201", name: "Abrechnungskonto MWST", type: "liability", subtype: "tax_liability", role: "tax_settlement", systemLocked: true, description: "Saldo gegenüber der ESTV nach Abschluss einer Abrechnungsperiode." },
  { code: "2206", name: "Verbindlichkeiten Sozialversicherungen (AHV/IV/EO/ALV, BVG)", type: "liability", subtype: "payroll_liability", role: "payroll_liabilities" },
  { code: "2279", name: "Geschuldete direkte Steuern", type: "liability", subtype: "tax_liability", role: "income_tax_payable" },
  { code: "2300", name: "Passive Rechnungsabgrenzung", type: "liability", subtype: "other_current_liability", role: "accrued_liabilities" },
  { code: "2301", name: "Erhaltene Anzahlungen und abgegrenzte Erträge", type: "liability", subtype: "other_current_liability", role: "deferred_revenue" },
  { code: "2450", name: "Darlehen", type: "liability", subtype: "long_term_liability" },

  // 2.8 — Eigenkapital
  { code: "2800", name: "Aktien-, Stamm- oder Genossenschaftskapital", type: "equity", subtype: "share_capital", role: "share_capital" },
  { code: "2950", name: "Gesetzliche Gewinnreserven", type: "equity", subtype: "reserves" },
  { code: "2970", name: "Gewinnvortrag / Verlustvortrag", type: "equity", subtype: "retained_earnings", role: "retained_earnings", systemLocked: true },
  { code: "2979", name: "Jahresgewinn oder Jahresverlust", type: "equity", subtype: "current_year_earnings", role: "current_year_earnings" },
  { code: "2990", name: "Eröffnungsbilanz / Kapitaleinlagekonto", type: "equity", subtype: "opening_balance", role: "opening_balance_equity", systemLocked: true },

  // 3 — Betrieblicher Ertrag
  { code: "3000", name: "Produktionserlöse", type: "income", subtype: "sales" },
  { code: "3200", name: "Handelserlöse", type: "income", subtype: "sales", role: "sales", systemLocked: true },
  { code: "3400", name: "Dienstleistungserlöse", type: "income", subtype: "sales" },
  { code: "3600", name: "Übrige Erlöse aus Lieferungen und Leistungen", type: "income", subtype: "other_income", role: "other_income" },
  { code: "3800", name: "Erlösminderungen (Skonti, Rabatte)", type: "income", subtype: "contra_revenue", role: "discounts_given" },
  { code: "3990", name: "Nicht zugeordnete Erträge", type: "income", subtype: "sales", role: "uncategorized_income" },

  // 4 — Aufwand für Material, Waren und Dienstleistungen
  { code: "4000", name: "Materialaufwand", type: "expense", subtype: "cost_of_sales" },
  { code: "4200", name: "Handelswarenaufwand", type: "expense", subtype: "cost_of_sales", role: "cogs", systemLocked: true },
  { code: "4400", name: "Aufwand für bezogene Dienstleistungen", type: "expense", subtype: "cost_of_sales" },
  { code: "4900", name: "Aufwandminderungen", type: "expense", subtype: "cost_of_sales" },

  // 5 — Personalaufwand
  { code: "5000", name: "Lohnaufwand", type: "expense", subtype: "payroll_expense", role: "payroll_expense" },
  { code: "5700", name: "Sozialversicherungsaufwand", type: "expense", subtype: "payroll_expense" },
  { code: "5800", name: "Übriger Personalaufwand", type: "expense", subtype: "payroll_expense" },
  { code: "5900", name: "Leistungen Dritter (Personalverleih)", type: "expense", subtype: "payroll_expense" },

  // 6 — Übriger betrieblicher Aufwand
  { code: "6000", name: "Raumaufwand (Miete, Nebenkosten)", type: "expense", subtype: "operating_expense" },
  { code: "6100", name: "Unterhalt, Reparaturen, Ersatz", type: "expense", subtype: "operating_expense" },
  { code: "6200", name: "Fahrzeug- und Transportaufwand", type: "expense", subtype: "operating_expense" },
  { code: "6300", name: "Sachversicherungen, Abgaben, Gebühren", type: "expense", subtype: "operating_expense" },
  { code: "6400", name: "Energie- und Entsorgungsaufwand", type: "expense", subtype: "operating_expense" },
  { code: "6500", name: "Verwaltungsaufwand", type: "expense", subtype: "operating_expense" },
  { code: "6510", name: "Buchführung, Beratung, Revision", type: "expense", subtype: "operating_expense" },
  { code: "6570", name: "Informatikaufwand", type: "expense", subtype: "operating_expense" },
  { code: "6600", name: "Werbeaufwand", type: "expense", subtype: "operating_expense" },
  { code: "6700", name: "Übriger Betriebsaufwand", type: "expense", subtype: "operating_expense", role: "uncategorized_expense", description: "Auffangkonto für noch nicht zugeordneten Aufwand. Muss beim Abschluss bereinigt sein." },
  { code: "6800", name: "Abschreibungen und Wertberichtigungen", type: "expense", subtype: "depreciation", role: "depreciation" },
  { code: "6820", name: "Debitorenverluste", type: "expense", subtype: "operating_expense", role: "bad_debt" },

  // 6.9 — Finanzergebnis
  { code: "6900", name: "Finanzaufwand (Zinsen)", type: "expense", subtype: "other_expense" },
  { code: "6940", name: "Bankspesen", type: "expense", subtype: "other_expense", role: "bank_fees" },
  { code: "6942", name: "Kursverluste", type: "expense", subtype: "other_expense", role: "fx_loss" },
  { code: "6950", name: "Finanzertrag (Zinsertrag)", type: "income", subtype: "other_income" },
  { code: "6952", name: "Kursgewinne", type: "income", subtype: "other_income", role: "fx_gain" },
  { code: "6960", name: "Rundungsdifferenzen", type: "expense", subtype: "other_expense", role: "rounding_difference" },

  // 8 — Betriebsfremd / Steuern
  { code: "8900", name: "Direkte Steuern", type: "expense", subtype: "income_tax", role: "income_tax_expense" },
];

/** Rates in force since 2024-01-01 (previously 7.7 / 2.5 / 3.7). */
export const CH_RATES = { normal: 81_000, reduced: 26_000, accommodation: 38_000 } as const;

function taxCodes(_opts: { subdivision?: string }): TaxCodeTemplate[] {
  return [
    // ---- Umsatzsteuer (output)
    {
      code: "MWST-81",
      name: "MWST Normalsatz 8.1%",
      ratePpm: CH_RATES.normal,
      kind: "vat",
      appliesTo: "sales",
      reclaimable: false,
      outputAccountRole: "tax_output",
      reportBox: "302",
      note: "Standardsatz für die meisten Lieferungen und Dienstleistungen im Inland.",
      systemLocked: true,
    },
    {
      code: "MWST-26",
      name: "MWST reduzierter Satz 2.6%",
      ratePpm: CH_RATES.reduced,
      kind: "vat",
      appliesTo: "sales",
      reclaimable: false,
      outputAccountRole: "tax_output",
      reportBox: "312",
      note: "Lebensmittel, Bücher, Zeitungen, Medikamente (Art. 25 Abs. 2 MWSTG).",
      systemLocked: true,
    },
    {
      code: "MWST-38",
      name: "MWST Beherbergungssatz 3.8%",
      ratePpm: CH_RATES.accommodation,
      kind: "vat",
      appliesTo: "sales",
      reclaimable: false,
      outputAccountRole: "tax_output",
      reportBox: "342",
      note: "Beherbergungsleistungen (Übernachtung mit Frühstück).",
      systemLocked: true,
    },
    {
      code: "MWST-EXPORT",
      name: "Von der Steuer befreit (Export)",
      ratePpm: 0,
      kind: "zero_rated",
      appliesTo: "sales",
      reclaimable: false,
      reportBox: "220",
      note: "Ausfuhrlieferungen und gleichgestellte Leistungen (Art. 23 MWSTG). Vorsteuerabzug bleibt erhalten.",
      systemLocked: true,
    },
    {
      code: "MWST-AUSLAND",
      name: "Leistungen im Ausland",
      ratePpm: 0,
      kind: "zero_rated",
      appliesTo: "sales",
      reclaimable: false,
      reportBox: "221",
      note: "Leistungen mit Ort im Ausland — nicht der Schweizer MWST unterliegend.",
      systemLocked: true,
    },
    {
      code: "MWST-AUSGENOMMEN",
      name: "Von der Steuer ausgenommen",
      ratePpm: 0,
      kind: "exempt",
      appliesTo: "sales",
      reclaimable: false,
      reportBox: "230",
      note: "Ausgenommene Leistungen nach Art. 21 MWSTG (z.B. Vermietung, Bildung, Gesundheit). Kein Vorsteuerabzug.",
      systemLocked: true,
    },

    // ---- Vorsteuer (input) — recoverable, split by return box
    {
      code: "VST-81-MAT",
      name: "Vorsteuer 8.1% auf Material und Dienstleistungen",
      ratePpm: CH_RATES.normal,
      kind: "vat",
      appliesTo: "purchases",
      reclaimable: true,
      inputAccountRole: "tax_input",
      reportBox: "400",
      note: "Ziffer 400 der MWST-Abrechnung.",
      systemLocked: true,
    },
    {
      code: "VST-26-MAT",
      name: "Vorsteuer 2.6% auf Material und Dienstleistungen",
      ratePpm: CH_RATES.reduced,
      kind: "vat",
      appliesTo: "purchases",
      reclaimable: true,
      inputAccountRole: "tax_input",
      reportBox: "400",
      systemLocked: true,
    },
    {
      code: "VST-81-INV",
      name: "Vorsteuer 8.1% auf Investitionen und übrigem Betriebsaufwand",
      ratePpm: CH_RATES.normal,
      kind: "vat",
      appliesTo: "purchases",
      reclaimable: true,
      inputAccountRole: "tax_input_capex",
      reportBox: "405",
      note: "Ziffer 405 der MWST-Abrechnung.",
      systemLocked: true,
    },
    {
      code: "MWST-BEZUG",
      name: "Bezugsteuer (Reverse Charge)",
      ratePpm: CH_RATES.normal,
      kind: "reverse_charge",
      appliesTo: "purchases",
      reclaimable: true,
      outputAccountRole: "tax_output",
      inputAccountRole: "tax_input",
      reportBox: "382",
      note:
        "Dienstleistungsbezug aus dem Ausland (Art. 45 MWSTG). Die Steuer wird gleichzeitig geschuldet " +
        "und — bei Vorsteuerabzugsberechtigung — zurückgefordert; netto null.",
      systemLocked: true,
    },
    {
      code: "MWST-KEINE",
      name: "Ohne MWST / nicht abrechnungsrelevant",
      ratePpm: 0,
      kind: "out_of_scope",
      appliesTo: "both",
      reclaimable: false,
      note: "Umbuchungen, Kapitaleinlagen, Darlehensbewegungen — erscheinen nicht auf der Abrechnung.",
      systemLocked: true,
    },
  ];
}

/**
 * The MWST-Abrechnung (effective method), box for box as the ESTV form is laid
 * out. Box numbers are the legal ones — a filer transcribes them straight
 * across, and a client renders the form without knowing Swiss VAT law.
 */
function buildTaxReturn(agg: TaxAggregate, opts: { periodKey: string; subdivision?: string }): TaxReturnResult {
  const salesBox = (box: string) => agg.sales.filter((r) => r.reportBox === box);
  const sumNet = (rows: typeof agg.sales) => rows.reduce((a, r) => a + r.net, 0);
  const sumTax = (rows: typeof agg.sales) => rows.reduce((a, r) => a + r.tax, 0);

  const normalNet = sumNet(salesBox("302"));
  const normalTax = sumTax(salesBox("302"));
  const reducedNet = sumNet(salesBox("312"));
  const reducedTax = sumTax(salesBox("312"));
  const accomNet = sumNet(salesBox("342"));
  const accomTax = sumTax(salesBox("342"));

  const exportNet = sumNet(salesBox("220"));
  const abroadNet = sumNet(salesBox("221"));
  const exemptNet = sumNet(salesBox("230"));

  // Reverse-charge purchases are declared as tax owed (Ziffer 382) and — where
  // the business is entitled to deduct — recovered again on the input side.
  const reverseCharge = agg.purchases.filter((r) => r.kind === "reverse_charge");
  const reverseChargeTax = reverseCharge.reduce((a, r) => a + r.tax, 0);

  const totalTurnover = normalNet + reducedNet + accomNet + exportNet + abroadNet + exemptNet + agg.untaxedSalesNet;
  const deductions = exportNet + abroadNet + exemptNet;
  const taxableTurnover = totalTurnover - deductions;

  // Ziffer 400 vs 405 is decided by what was bought, not by which tax code was
  // used — and the tax code already encoded that when it chose an input account
  // (1170 material and services, 1171 investments and other operating spend).
  // Reading it back off the account keeps reverse-charge purchases in whichever
  // box their underlying cost belongs to, instead of forcing them all into one.
  const inputTaxIn = (role: string) =>
    agg.purchases
      .filter((r) => r.reclaimable && (r.inputAccountRole ?? "tax_input") === role)
      .reduce((a, r) => a + r.tax, 0);

  const inputMaterial = inputTaxIn("tax_input");
  const inputCapex = inputTaxIn("tax_input_capex");

  const totalTaxDue = normalTax + reducedTax + accomTax + reverseChargeTax;
  const totalInputTax = inputMaterial + inputCapex;
  const netPayable = totalTaxDue - totalInputTax;

  const notes: string[] = [];
  if (agg.untaxedSalesNet !== 0) {
    notes.push(
      `${agg.untaxedSalesNet} Rappen Ertrag ohne MWST-Code sind in Ziffer 200 enthalten, aber keiner ` +
        "Steuerziffer zugeordnet. Ordnen Sie einen MWST-Code zu, bevor Sie einreichen.",
    );
  }
  notes.push(
    "Effektive Abrechnungsmethode. Bei Anwendung der Saldosteuersatzmethode wird die Steuer stattdessen " +
      "als Bruttoumsatz × bewilligter Saldosteuersatz berechnet und der Vorsteuerabzug entfällt.",
  );

  return {
    formName: `MWST-Abrechnung (effektive Methode) — ${opts.periodKey}`,
    boxes: [
      { code: "200", label: "Total vereinbarte bzw. vereinnahmte Entgelte", amount: totalTurnover, kind: "turnover" },
      { code: "220", label: "Von der Steuer befreite Leistungen (Export)", amount: exportNet, kind: "deduction" },
      { code: "221", label: "Leistungen im Ausland", amount: abroadNet, kind: "deduction" },
      { code: "230", label: "Von der Steuer ausgenommene Leistungen (Art. 21)", amount: exemptNet, kind: "deduction" },
      { code: "289", label: "Total Abzüge", amount: deductions, kind: "total" },
      { code: "299", label: "Steuerbarer Gesamtumsatz", amount: taxableTurnover, kind: "turnover" },
      { code: "301", label: "Normalsatz 8.1% — Umsatz", amount: normalNet, kind: "turnover" },
      { code: "302", label: "Normalsatz 8.1% — Steuer", amount: normalTax, kind: "tax" },
      { code: "311", label: "Reduzierter Satz 2.6% — Umsatz", amount: reducedNet, kind: "turnover" },
      { code: "312", label: "Reduzierter Satz 2.6% — Steuer", amount: reducedTax, kind: "tax" },
      { code: "341", label: "Beherbergungssatz 3.8% — Umsatz", amount: accomNet, kind: "turnover" },
      { code: "342", label: "Beherbergungssatz 3.8% — Steuer", amount: accomTax, kind: "tax" },
      { code: "382", label: "Bezugsteuer", amount: reverseChargeTax, kind: "tax" },
      { code: "399", label: "Total geschuldete Steuer", amount: totalTaxDue, kind: "total" },
      { code: "400", label: "Vorsteuer auf Material- und Dienstleistungsaufwand", amount: inputMaterial, kind: "deduction" },
      { code: "405", label: "Vorsteuer auf Investitionen und übrigem Betriebsaufwand", amount: inputCapex, kind: "deduction" },
      { code: "479", label: "Total Vorsteuer", amount: totalInputTax, kind: "total" },
      {
        code: netPayable >= 0 ? "500" : "510",
        label: netPayable >= 0 ? "An die ESTV zu bezahlender Betrag" : "Guthaben der steuerpflichtigen Person",
        amount: Math.abs(netPayable),
        kind: "net",
      },
    ],
    netPayable,
    notes,
  };
}

const CANTONS: Array<{ code: string; name: string }> = [
  { code: "AG", name: "Aargau" }, { code: "AI", name: "Appenzell Innerrhoden" },
  { code: "AR", name: "Appenzell Ausserrhoden" }, { code: "BE", name: "Bern" },
  { code: "BL", name: "Basel-Landschaft" }, { code: "BS", name: "Basel-Stadt" },
  { code: "FR", name: "Fribourg" }, { code: "GE", name: "Genève" },
  { code: "GL", name: "Glarus" }, { code: "GR", name: "Graubünden" },
  { code: "JU", name: "Jura" }, { code: "LU", name: "Luzern" },
  { code: "NE", name: "Neuchâtel" }, { code: "NW", name: "Nidwalden" },
  { code: "OW", name: "Obwalden" }, { code: "SG", name: "St. Gallen" },
  { code: "SH", name: "Schaffhausen" }, { code: "SO", name: "Solothurn" },
  { code: "SZ", name: "Schwyz" }, { code: "TG", name: "Thurgau" },
  { code: "TI", name: "Ticino" }, { code: "UR", name: "Uri" },
  { code: "VD", name: "Vaud" }, { code: "VS", name: "Valais" },
  { code: "ZG", name: "Zug" }, { code: "ZH", name: "Zürich" },
];

/** UID: CHE-123.456.789, optionally suffixed MWST/TVA/IVA. Includes the
 *  mod-11 check digit the federal register uses. */
const UID_RE = /^CHE-?(\d{3})\.?(\d{3})\.?(\d{3})(\s?(MWST|TVA|IVA))?$/i;

function validateTaxId(value: string): boolean {
  const m = UID_RE.exec(value.trim());
  if (!m) return false;
  const digits = (m[1] + m[2] + m[3]).split("").map(Number);
  const weights = [5, 4, 3, 2, 7, 6, 5, 4];
  const sum = weights.reduce((a, w, i) => a + w * digits[i], 0);
  const remainder = 11 - (sum % 11);
  const check = remainder === 11 ? 0 : remainder;
  // 10 is not a usable check digit — such a number is never issued.
  return check !== 10 && check === digits[8];
}

export const CH: JurisdictionPack = {
  code: "CH",
  name: "Switzerland",
  countryCode: "CH",
  defaultCurrency: "CHF",
  commonCurrencies: ["CHF", "EUR", "USD", "GBP"],
  taxSystem: "vat",
  taxLabel: "MWST / VAT",
  taxIdLabel: "UID (MWST-Nummer)",
  taxIdExample: "CHE-116.281.277 MWST",
  validateTaxId,
  subdivisionLabel: "canton",
  subdivisions: CANTONS,
  defaultFilingFrequency: "quarterly",
  supportedFilingFrequencies: ["monthly", "quarterly", "semiannual", "annual"],
  taxSchemes: [
    {
      code: "effective",
      name: "Effektive Abrechnungsmethode",
      note: "Umsatzsteuer abzüglich tatsächlicher Vorsteuer. Standard; quartalsweise Abrechnung.",
    },
    {
      code: "saldo",
      name: "Saldosteuersatzmethode",
      note:
        "Bruttoumsatz × bewilligter Branchen-Saldosteuersatz; kein Vorsteuerabzug. " +
        "Halbjährliche Abrechnung. Nur unterhalb der Umsatz- und Steuerschwellen zulässig.",
    },
  ],
  defaultFiscalYearEnd: { month: 12, day: 31 },
  accounts,
  taxCodes,
  buildTaxReturn,
  labels: {
    incomeStatement: "Erfolgsrechnung",
    balanceSheet: "Bilanz",
    taxReturn: "MWST-Abrechnung",
    taxAuthority: "Eidgenössische Steuerverwaltung (ESTV)",
  },
  guidance: [
    "Kontenrahmen KMU: 1 Aktiven, 2 Passiven, 3 Betriebsertrag, 4 Material- und Warenaufwand, 5 Personalaufwand, 6 übriger Betriebsaufwand und Finanzergebnis, 8 betriebsfremd und Steuern. Erträge stehen in den 3000ern — nicht in den 4000ern wie im US-Kontenplan.",
    "Vorsteuer ist rückforderbar und wird aktiviert (1170 Material/DL, 1171 Investitionen), nicht in den Aufwand gebucht.",
    "Die Vorsteuer wird auf zwei Ziffern aufgeteilt: 400 für Material und Dienstleistungen, 405 für Investitionen und übrigen Betriebsaufwand. Wählen Sie den Steuercode entsprechend.",
    "MWST-Pflicht ab CHF 100'000 Jahresumsatz (Art. 10 MWSTG). Darunter ist die Registrierung freiwillig.",
    "Abrechnung standardmässig quartalsweise; bei der Saldosteuersatzmethode halbjährlich.",
    "Dienstleistungsbezüge aus dem Ausland unterliegen der Bezugsteuer (MWST-BEZUG) — geschuldet und gleichzeitig als Vorsteuer abziehbar.",
    "Wareneinfuhren: die Einfuhrsteuer wird vom BAZG separat veranlagt und ist als Vorsteuer abziehbar (Art. 28 Abs. 1 Bst. c MWSTG). Die Ware selbst wird ohne MWST erfasst (MWST-KEINE), die Veranlagungsverfügung als eigene Kreditorenrechnung mit `amount: 0` und `tax_amount` in Höhe der veranlagten Steuer — Steuercode VST-81-MAT für Handelsware und Material, VST-81-INV für Investitionen. Nur so erscheint sie in Ziffer 400 bzw. 405; direkt auf 1170/1171 gebucht fehlt sie auf der Abrechnung.",
  ],
};
