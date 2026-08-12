// Op name → implementation.
//
// The HTTP layer never imports a handler directly; it looks one up here by the
// name the route table gave it. That indirection is what lets the same set of
// operations be exposed over REST today and over MCP later without either
// transport owning the logic.

import * as accounts from "../ops/accounts";
import * as bank from "../ops/bank";
import * as creditNotes from "../ops/creditNotes";
import * as credentials from "../ops/credentials";
import * as dimensions from "../ops/dimensions";
import * as documents from "../ops/documents";
import * as entities from "../ops/entities";
import * as expenses from "../ops/expenses";
import * as misc from "../ops/misc";
import * as payments from "../ops/payments";
import * as reports from "../ops/reports";
import * as sessions from "../ops/sessions";
import * as status from "../ops/status";
import * as threads from "../ops/threads";
import * as tax from "../ops/tax";
import * as trade from "../ops/trade";
import { discover, health } from "./discover";
import { PAYROLL_MUTATION_OPS, PAYROLL_QUERY_OPS } from "../payroll"; // payroll module
import type { MutationOp, QueryOp } from "../ops/types";

export const QUERY_OPS: Record<string, QueryOp> = {
  discover,
  health,
  listJurisdictions: entities.listJurisdictionsOp,
  getJurisdiction: entities.getJurisdictionOp,

  listApiKeys: misc.listApiKeys,

  listEntities: entities.listEntities,
  getEntity: entities.getEntity,
  overview: reports.overview,

  listAccounts: accounts.listAccounts,
  getAccount: accounts.getAccount,
  listTaxCodes: accounts.listTaxCodes,

  listParties: accounts.listParties,
  getParty: accounts.getParty,

  listInvoices: (ctx, i) => trade.listTradeDocuments(ctx, i, "invoice"),
  getInvoice: (ctx, i) => trade.getTradeDocument(ctx, i, "invoice"),
  listBills: (ctx, i) => trade.listTradeDocuments(ctx, i, "bill"),
  getBill: (ctx, i) => trade.getTradeDocument(ctx, i, "bill"),

  listCreditNotes: creditNotes.listCreditNotes,
  getCreditNote: creditNotes.getCreditNote,

  listPayments: payments.listPayments,
  getPayment: payments.getPayment,

  listExpenses: expenses.listExpenses,
  getExpense: expenses.getExpense,

  listJournalEntries: expenses.listJournalEntries,
  getJournalEntry: expenses.getJournalEntry,

  listBankAccounts: bank.listBankAccounts,
  listBankTransactions: bank.listBankTransactions,
  suggestBankMatches: bank.suggestBankMatches,

  trialBalance: reports.trialBalance,
  incomeStatement: reports.incomeStatement,
  balanceSheet: reports.balanceSheet,
  cashFlow: reports.cashFlow,
  generalLedger: reports.generalLedger,
  arAging: (ctx, i) => reports.aging(ctx, i, "receivable"),
  apAging: (ctx, i) => reports.aging(ctx, i, "payable"),

  listTaxPeriods: tax.listTaxPeriods,
  getTaxReturn: tax.getTaxReturn,
  listTaxFilings: tax.listTaxFilings,
  listPeriods: tax.listPeriods,

  listFxRates: misc.listFxRates,

  listDimensions: dimensions.listDimensions,
  listDimensionValues: dimensions.listDimensionValues,
  dimensionProfitAndLoss: dimensions.dimensionProfitAndLoss,

  listDocuments: documents.listDocuments,

  listCredentials: credentials.listCredentials,
  getDocument: documents.getDocument,
  getDocumentContent: documents.getDocumentContent,
  listAuditLog: misc.listAuditLog,

  getStatus: status.getStatus,
  listThreads: threads.listThreads,
  getThread: threads.getThread,
  listAgentSessions: sessions.listAgentSessions,
  getAgentSession: sessions.getAgentSession,
  getEntityDoc: status.getEntityDoc,
  listEntityDocVersions: status.listEntityDocVersions,
  ...PAYROLL_QUERY_OPS, // payroll module
};

export const MUTATION_OPS: Record<string, MutationOp> = {
  bootstrapOrganization: misc.bootstrapOrganization,
  createApiKey: misc.createApiKey,
  revokeApiKey: misc.revokeApiKey,

  createEntity: entities.createEntity,
  updateEntity: entities.updateEntity,

  createAccount: accounts.createAccount,
  updateAccount: accounts.updateAccount,
  createTaxCode: accounts.createTaxCode,
  updateTaxCode: accounts.updateTaxCode,

  createParty: accounts.createParty,
  updateParty: accounts.updateParty,

  createInvoice: (ctx, i) => trade.createTradeDocument(ctx, i, "invoice"),
  postInvoice: (ctx, i) => trade.postTradeDocumentOp(ctx, i, "invoice"),
  voidInvoice: (ctx, i) => trade.voidTradeDocument(ctx, i, "invoice"),
  writeOffInvoice: (ctx, i) => trade.writeOffTradeDocument(ctx, i, "invoice"),
  createBill: (ctx, i) => trade.createTradeDocument(ctx, i, "bill"),
  postBill: (ctx, i) => trade.postTradeDocumentOp(ctx, i, "bill"),
  voidBill: (ctx, i) => trade.voidTradeDocument(ctx, i, "bill"),
  writeOffBill: (ctx, i) => trade.writeOffTradeDocument(ctx, i, "bill"),

  createCreditNote: creditNotes.createCreditNote,
  applyCreditNote: creditNotes.applyCreditNoteOp,

  createPayment: payments.createPayment,
  voidPayment: payments.voidPayment,

  createExpense: expenses.createExpense,
  voidExpense: expenses.voidExpense,

  createJournalEntry: expenses.createJournalEntry,
  voidJournalEntry: expenses.voidJournalEntry,

  createBankAccount: bank.createBankAccount,
  importBankTransactions: bank.importBankTransactions,
  matchBankTransaction: bank.matchBankTransaction,
  unmatchBankTransaction: bank.unmatchBankTransaction,
  categorizeBankTransaction: bank.categorizeBankTransaction,
  reconcileBankAccount: bank.reconcileBankAccount,

  fileTaxReturn: tax.fileTaxReturn,
  closePeriod: tax.closePeriod,
  reopenPeriod: tax.reopenPeriod,

  createFxRates: misc.createFxRates,

  createDimensionAxis: dimensions.createDimensionAxis,
  updateDimensionAxis: dimensions.updateDimensionAxis,
  createDimensionValue: dimensions.createDimensionValue,
  updateDimensionValue: dimensions.updateDimensionValue,

  createDocument: documents.createDocument,
  updateDocument: documents.updateDocument,
  deleteDocument: documents.deleteDocument,

  createCredential: credentials.createCredential,
  // A GET that runs as a mutation: revealing a secret stamps the row and writes
  // an audit entry. See the header of ops/credentials.ts.
  revealCredential: credentials.revealCredential,
  deleteCredential: credentials.deleteCredential,

  updateStatus: status.updateStatus,
  createThread: threads.createThread,
  postThreadMessage: threads.postThreadMessage,
  updateThread: threads.updateThread,
  openAgentSession: sessions.openAgentSession,
  askAgentSession: sessions.askAgentSession,
  recordAgentSession: sessions.recordAgentSession,
  updateEntityDoc: status.updateEntityDoc,
  ...PAYROLL_MUTATION_OPS, // payroll module
};
