// Document lines → tax calculation → journal postings.
//
// Invoices, bills, credit notes and expenses all reduce to the same three
// steps, so they share this file rather than each re-deriving tax. The step
// that actually differs between jurisdictions is one branch:
//
//   a purchase-side tax that is RECLAIMABLE (Swiss Vorsteuer) is debited to a
//   tax asset account, because the business will get it back;
//
//   a purchase-side tax that is NOT reclaimable (US sales tax) is added to the
//   expense or asset the purchase went to, because it is simply part of what
//   the thing cost.
//
// Getting that branch wrong is the single most common way a multi-country
// bookkeeping system produces silently wrong books: the US entity accumulates a
// growing "VAT receivable" it can never recover, or the Swiss entity overstates
// its expenses and understates its VAT refund. It is decided here, once, from
// the tax code's `reclaimable` flag, and nowhere else.

import type { Doc, Id } from "../_generated/dataModel";
import { fail } from "../lib/errors";
import { assertInteger, convertMinor, taxInGross, taxOnNet } from "../lib/money";
import { asObject, bool, enumOf, num, optNum, optRecord, optStr, rejectUnknown, str } from "../lib/request";
import type { ReadCtx } from "../model/context";
import type { PostingLine } from "../model/posting";
import { resolveAccount, resolveTaxCode, requireRole } from "../model/resolve";
import { validateDimensions } from "../model/dimensions";

export type ParsedLine = {
  lineNo: number;
  description?: string;
  accountId: Id<"accounts">;
  accountCode: string;
  accountRole?: string;
  quantity?: number;
  unitAmount?: number;
  netAmount: number;
  taxCodeId?: Id<"taxCodes">;
  taxCode?: string;
  taxCodeDoc?: Doc<"taxCodes">;
  taxAmount: number;
  taxRatePpm?: number;
  grossAmount: number;
  dimensions?: Record<string, string>;
};

const LINE_FIELDS = [
  "description", "account", "quantity", "unit_amount", "amount", "net_amount",
  "gross_amount", "tax_code", "tax_amount", "dimensions",
] as const;

export type ParseLinesOptions = {
  /** Which side of the books this document sits on. */
  side: "sales" | "purchases";
  /** Prices quoted including tax (common in CH retail, rare in the US). */
  taxInclusive: boolean;
  defaultTaxCode?: string;
};

export async function parseLines(
  ctx: ReadCtx,
  entity: Doc<"entities">,
  rawLines: unknown[],
  opts: ParseLinesOptions,
): Promise<ParsedLine[]> {
  const out: ParsedLine[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const line = asObject(rawLines[i], `\`lines[${i}]\``);
    rejectUnknown(line, LINE_FIELDS, `lines[${i}]`);

    const account = await resolveAccount(ctx, entity._id, str(line, "account"), `lines[${i}].account`);

    const quantity = optNum(line, "quantity");
    const unitAmount = line.unit_amount !== undefined ? assertInteger(num(line, "unit_amount"), `lines[${i}].unit_amount`) : undefined;

    // `amount` is the friendly alias; `net_amount`/`gross_amount` are explicit.
    let amount: number;
    let amountIsGross = opts.taxInclusive;
    if (line.net_amount !== undefined) {
      amount = assertInteger(num(line, "net_amount"), `lines[${i}].net_amount`);
      amountIsGross = false;
    } else if (line.gross_amount !== undefined) {
      amount = assertInteger(num(line, "gross_amount"), `lines[${i}].gross_amount`);
      amountIsGross = true;
    } else if (line.amount !== undefined) {
      amount = assertInteger(num(line, "amount"), `lines[${i}].amount`);
    } else if (quantity !== undefined && unitAmount !== undefined) {
      amount = Math.round(quantity * unitAmount);
    } else {
      fail("missing_field", `\`lines[${i}]\` needs an amount.`, {
        field: `lines[${i}].amount`,
        hint:
          "Send `amount` (net unless the document is tax-inclusive), or `net_amount`/`gross_amount` " +
          "to be explicit, or `quantity` together with `unit_amount`.",
      });
    }

    const taxCodeRef = optStr(line, "tax_code") ?? opts.defaultTaxCode;
    let taxCodeDoc: Doc<"taxCodes"> | undefined;
    if (taxCodeRef) {
      taxCodeDoc = await resolveTaxCode(ctx, entity._id, taxCodeRef, `lines[${i}].tax_code`);
      if (taxCodeDoc.appliesTo !== "both" && taxCodeDoc.appliesTo !== opts.side) {
        fail("invalid_field", `Tax code ${taxCodeDoc.code} applies to ${taxCodeDoc.appliesTo}, not ${opts.side}.`, {
          field: `lines[${i}].tax_code`,
          hint: `Pick a code whose applies_to is "${opts.side}" or "both". List them with GET /v1/entities/${entity.publicId}/tax-codes?applies_to=${opts.side}.`,
        });
      }
      if (!taxCodeDoc.isActive) {
        fail("invalid_field", `Tax code ${taxCodeDoc.code} is archived.`, { field: `lines[${i}].tax_code` });
      }
    }

    const ratePpm = taxCodeDoc?.ratePpm ?? 0;
    let netAmount: number;
    let taxAmount: number;

    if (line.tax_amount !== undefined) {
      // An explicit tax amount always wins. Vendor invoices round in ways no
      // rate formula reproduces exactly, and forcing our own number onto a
      // supplier document is how a payables ledger stops matching the paper.
      taxAmount = assertInteger(num(line, "tax_amount"), `lines[${i}].tax_amount`);
      netAmount = amountIsGross ? amount - taxAmount : amount;
    } else if (amountIsGross) {
      taxAmount = taxInGross(amount, ratePpm);
      netAmount = amount - taxAmount;
    } else {
      netAmount = amount;
      taxAmount = taxOnNet(amount, ratePpm);
    }

    out.push({
      lineNo: i + 1,
      description: optStr(line, "description", { max: 1000 }),
      accountId: account._id,
      accountCode: account.code,
      accountRole: account.role,
      quantity: quantity === undefined ? undefined : Math.round(quantity * 1000),
      unitAmount,
      netAmount,
      taxCodeId: taxCodeDoc?._id,
      taxCode: taxCodeDoc?.code,
      taxCodeDoc,
      taxAmount,
      taxRatePpm: taxCodeDoc ? ratePpm : undefined,
      grossAmount: netAmount + taxAmount,
      dimensions: await validateDimensions(ctx, entity._id, optRecord(line, "dimensions"), `lines[${i}].dimensions`),
    });
  }

  return out;
}

export function documentTotals(lines: ParsedLine[]) {
  const subtotal = lines.reduce((a, l) => a + l.netAmount, 0);
  const taxTotal = lines.reduce((a, l) => a + l.taxAmount, 0);
  // Reverse-charge tax is owed to the tax authority, not to the counterparty:
  // the vendor's invoice says "Steuerschuldnerschaft des Leistungsempfängers"
  // and shows no tax, and the posting engine agrees — it credits payables with
  // the net and books the tax to both tax accounts. The document total has to
  // agree too, or the balance the document carries is larger than the payable
  // it created, and paying the vendor in full leaves a difference that is not
  // an exchange difference and has nowhere honest to go.
  const dueToCounterparty = lines.reduce(
    (a, l) => a + (l.taxCodeDoc?.kind === "reverse_charge" ? 0 : l.taxAmount),
    0,
  );
  return { subtotal, taxTotal, total: subtotal + dueToCounterparty };
}

/** Strip the resolved tax-code doc before the line goes into the database. */
export function toStoredLines(lines: ParsedLine[]) {
  return lines.map(({ taxCodeDoc: _drop, accountRole: _role, ...rest }) => rest);
}

export type BuildPostingOptions = {
  side: "sales" | "purchases";
  currency: string;
  fxRate: number;
  partyId?: Id<"parties">;
  /** The counter-account: AR for a sale, AP for a purchase, or a bank account
   *  for a cash expense. Given as an account doc so the caller decides. */
  counterAccount: Doc<"accounts">;
  /** Sign multiplier: 1 for a normal document, -1 for a credit note. */
  sign: 1 | -1;
  descriptionPrefix?: string;
};

/**
 * Turn parsed lines into a balanced set of journal postings.
 *
 * Sales (sign 1):   DR counter (AR) gross | CR income net | CR tax_output tax
 * Purchase (sign 1): DR expense net (+ tax if not reclaimable)
 *                    DR tax_input tax (only if reclaimable)
 *                    CR counter (AP) gross
 */
export async function buildPostings(
  ctx: ReadCtx,
  entity: Doc<"entities">,
  lines: ParsedLine[],
  opts: BuildPostingOptions,
): Promise<PostingLine[]> {
  const postings: PostingLine[] = [];
  const { sign, side, currency, fxRate, partyId } = opts;

  // Income is credited (negative) on a sale; expense debited (positive) on a
  // purchase. The counter-account takes the opposite side.
  const lineSign = side === "sales" ? -1 : 1;

  // Which postings are document lines rather than the tax or counter postings —
  // the ones allowed to absorb an FX rounding remainder. See `absorbFxRounding`.
  const documentLines: number[] = [];

  let counterTotal = 0;

  for (const l of lines) {
    const tax = l.taxCodeDoc;
    const reverseCharge = tax?.kind === "reverse_charge";
    const reclaimable = Boolean(tax?.reclaimable) && side === "purchases";

    // Non-reclaimable purchase tax is part of the cost of the purchase.
    const capitalizedTax = side === "purchases" && l.taxAmount !== 0 && !reclaimable && !reverseCharge ? l.taxAmount : 0;
    const lineAmount = l.netAmount + capitalizedTax;

    if (lineAmount !== 0) {
      documentLines.push(postings.length);
      postings.push({
        accountId: l.accountId,
        accountCode: l.accountCode,
        accountRole: l.accountRole,
        description: joinDescription(opts.descriptionPrefix, l.description),
        amount: sign * lineSign * lineAmount,
        currency,
        fxRate,
        taxCodeId: l.taxCodeId,
        taxCode: l.taxCode,
        partyId,
        dimensions: l.dimensions,
      });
    }

    if (l.taxAmount === 0 || !tax) {
      counterTotal += l.netAmount;
      continue;
    }

    if (side === "sales") {
      // Tax collected is a liability: credit it.
      const outputAccount = await requireRole(
        ctx,
        entity._id,
        tax.outputAccountRole ?? "tax_output",
        `book ${tax.code} output tax`,
      );
      postings.push({
        accountId: outputAccount._id,
        accountCode: outputAccount.code,
        accountRole: outputAccount.role,
        description: `${tax.code} on ${l.netAmount}`,
        amount: sign * -l.taxAmount,
        currency,
        fxRate,
        taxCodeId: l.taxCodeId,
        taxCode: l.taxCode,
        taxableBase: sign * l.netAmount,
        taxDirection: "output",
        partyId,
      });
      counterTotal += l.grossAmount;
    } else if (reverseCharge) {
      // Bezugsteuer / reverse charge: the buyer owes the tax AND (being
      // entitled to deduct) reclaims it in the same breath. Net cash effect
      // zero, but both sides must appear on the VAT return.
      const outputAccount = await requireRole(ctx, entity._id, tax.outputAccountRole ?? "tax_output", `book ${tax.code} reverse-charge tax due`);
      const inputAccount = await requireRole(ctx, entity._id, tax.inputAccountRole ?? "tax_input", `reclaim ${tax.code} reverse-charge tax`);
      postings.push({
        accountId: outputAccount._id,
        accountCode: outputAccount.code,
        accountRole: outputAccount.role,
        description: `${tax.code} reverse charge due`,
        amount: sign * -l.taxAmount,
        currency,
        fxRate,
        taxCodeId: l.taxCodeId,
        taxCode: l.taxCode,
        taxableBase: sign * l.netAmount,
        taxDirection: "output",
        partyId,
      });
      if (tax.reclaimable) {
        postings.push({
          accountId: inputAccount._id,
          accountCode: inputAccount.code,
          accountRole: inputAccount.role,
          description: `${tax.code} reverse charge reclaimed`,
          amount: sign * l.taxAmount,
          currency,
          fxRate,
          taxCodeId: l.taxCodeId,
          taxCode: l.taxCode,
          taxableBase: sign * l.netAmount,
          taxDirection: "input",
          partyId,
        });
      }
      // The supplier is only owed the net — the tax goes to the authority.
      counterTotal += l.netAmount;
    } else if (reclaimable) {
      const inputAccount = await requireRole(
        ctx,
        entity._id,
        tax.inputAccountRole ?? "tax_input",
        `reclaim ${tax.code} input tax`,
      );
      postings.push({
        accountId: inputAccount._id,
        accountCode: inputAccount.code,
        accountRole: inputAccount.role,
        description: `${tax.code} on ${l.netAmount}`,
        amount: sign * l.taxAmount,
        currency,
        fxRate,
        taxCodeId: l.taxCodeId,
        taxCode: l.taxCode,
        taxableBase: sign * l.netAmount,
        taxDirection: "input",
        partyId,
      });
      counterTotal += l.grossAmount;
    } else {
      // Non-reclaimable: already folded into the expense line above.
      counterTotal += l.grossAmount;
    }
  }

  if (counterTotal !== 0) {
    postings.push({
      accountId: opts.counterAccount._id,
      accountCode: opts.counterAccount.code,
      accountRole: opts.counterAccount.role,
      description: opts.descriptionPrefix,
      amount: sign * -lineSign * counterTotal,
      currency,
      fxRate,
      partyId,
    });
  }

  absorbFxRounding(postings, documentLines, entity.functionalCurrency);
  return postings;
}

/**
 * Make a foreign-currency document's translated lines add up.
 *
 * Every posting is translated on its own, and rounding each one to the minor
 * unit is not additive: a GBP folio of 396.00 + 39.60 translates to 530.32 +
 * 53.03 = 583.35, while the 435.60 payable it creates translates to 583.36. The
 * amounts in the document's own currency sum to zero exactly, so the entry *is*
 * balanced — but the posting engine checks the base amounts and would reject a
 * perfectly ordinary two-line hotel bill, with an error the caller has no way to
 * act on short of falsifying the vendor's line amounts.
 *
 * The payable is the number that must not move: it is what the vendor is owed,
 * what settlement will clear, and what the aging report carries. So the
 * remainder goes onto the document lines instead, largest first — the same
 * convention `allocateProportionally` uses, and the one an accountant would use
 * by hand. Tax postings are left alone: their base amounts feed the tax return.
 */
function absorbFxRounding(postings: PostingLine[], documentLines: number[], functionalCurrency: string): void {
  if (documentLines.length === 0) return;

  const baseOf = (l: PostingLine) =>
    l.baseAmount ?? (l.currency === functionalCurrency || l.fxRate === undefined
      ? l.amount
      : convertMinor(l.amount, l.currency, functionalCurrency, l.fxRate));

  let residual = -postings.reduce((a, l) => a + baseOf(l), 0);
  if (residual === 0) return;

  // One minor unit at a time onto the biggest lines, so a large document with
  // many lines never concentrates the whole remainder in one place.
  const order = [...documentLines].sort((a, b) => Math.abs(postings[b].amount) - Math.abs(postings[a].amount));
  for (const i of order) {
    postings[i].baseAmount = baseOf(postings[i]);
  }
  const step = residual < 0 ? -1 : 1;
  let k = 0;
  while (residual !== 0) {
    const p = postings[order[k % order.length]];
    p.baseAmount = (p.baseAmount ?? 0) + step;
    residual -= step;
    k++;
  }
}

function joinDescription(prefix?: string, own?: string): string | undefined {
  if (prefix && own) return `${prefix} — ${own}`;
  return own ?? prefix;
}

/** Shared body reader for the tax-inclusive flag and document currency. */
export function readDocumentBasics(body: Record<string, unknown>, entity: Doc<"entities">) {
  return {
    taxInclusive: bool(body, "tax_inclusive", false),
    currency: optStr(body, "currency")?.toUpperCase() ?? entity.functionalCurrency,
  };
}

export { enumOf, num, str, optStr, optNum };
