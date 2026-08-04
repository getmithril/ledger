// The one place raw numbers become tagged money.
//
// Stored documents come back from the database as plain `number`, because that
// is what the storage layer holds. Tagging has to happen somewhere, and it
// happens here and nowhere else — every cast in this file is a claim about
// which currency a stored column is denominated in, and those claims are worth
// reading in one place rather than scattered across the ops.
//
// A unit test asserts no other file casts to a Minor type, the same way one
// asserts the route table and the op registry cannot drift apart.

import type { BaseMinor, DocMinor, TxnMinor } from "../lib/money";

/** A trade document (invoice, bill, credit note) carries its own currency. */
type TradeDoc = { amountDue: number; amountPaid: number; total: number; currency: string };

/** What is still owed on the document, in the document's own currency. */
export const docDue = (d: Pick<TradeDoc, "amountDue">): DocMinor => d.amountDue as DocMinor;
/** What has been settled on the document, in the document's own currency. */
export const docPaid = (d: Pick<TradeDoc, "amountPaid">): DocMinor => d.amountPaid as DocMinor;
/** The document's gross total, in its own currency. */
export const docTotal = (d: Pick<TradeDoc, "total">): DocMinor => d.total as DocMinor;

/** A caller-supplied amount that the API reads in the document's currency. */
export const asDoc = (n: number): DocMinor => n as DocMinor;
/** A caller-supplied or stored amount in the entity's functional currency. */
export const asBase = (n: number): BaseMinor => n as BaseMinor;
/** A bank line or payment amount, in that instrument's own currency. */
export const asTxn = (n: number): TxnMinor => n as TxnMinor;

/** Back to a plain number, for storage or for the wire. */
export const raw = (n: DocMinor | BaseMinor | TxnMinor): number => n as number;
