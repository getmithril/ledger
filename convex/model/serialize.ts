// Wire representations.
//
// One place decides what a resource looks like on the way out. Internal ids,
// tenancy columns and denormalized report keys never leave here; public ids and
// snake_case field names always do. Amounts go out as integer minor units with
// the currency beside them, and where a number is likely to be read by a human
// (report output, error details) a pre-formatted string rides along so nobody
// has to guess the decimal placement.

import type { Doc } from "../_generated/dataModel";
import { formatMinor, ppmToPercent } from "../lib/money";
import type { StoredAddress } from "../lib/request";

import { debitCredit } from "./posting";

/** Addresses go out the way they come in: snake_case, like every other field. */
function addressOut(a: StoredAddress | undefined) {
  if (!a) return undefined;
  return {
    ...(a.line1 === undefined ? {} : { line1: a.line1 }),
    ...(a.line2 === undefined ? {} : { line2: a.line2 }),
    ...(a.city === undefined ? {} : { city: a.city }),
    ...(a.region === undefined ? {} : { region: a.region }),
    ...(a.postalCode === undefined ? {} : { postal_code: a.postalCode }),
    ...(a.country === undefined ? {} : { country: a.country }),
  };
}

export function entityOut(e: Doc<"entities">) {
  return {
    id: e.publicId,
    object: "entity",
    name: e.name,
    legal_name: e.legalName,
    jurisdiction: e.jurisdiction,
    subdivision: e.subdivision,
    functional_currency: e.functionalCurrency,
    fiscal_year_end: `${String(e.fiscalYearEndMonth).padStart(2, "0")}-${String(e.fiscalYearEndDay).padStart(2, "0")}`,
    accounting_basis: e.accountingBasis,
    tax_id: e.taxId,
    tax_registered: e.taxRegistered,
    tax_filing_frequency: e.taxFilingFrequency,
    tax_scheme: e.taxScheme,
    mandate_start_date: e.mandateStartDate,
    address: addressOut(e.address),
    status: e.status,
    external_id: e.externalId,
    created_at: new Date(e.createdAt).toISOString(),
  };
}

export function accountOut(a: Doc<"accounts">) {
  return {
    id: a.publicId,
    object: "account",
    code: a.code,
    name: a.name,
    type: a.type,
    subtype: a.subtype,
    role: a.role,
    parent_code: a.parentCode,
    currency: a.currency,
    description: a.description,
    default_tax_code: a.defaultTaxCode,
    is_active: a.isActive,
    system_locked: a.systemLocked,
    external_id: a.externalId,
  };
}

export function taxCodeOut(t: Doc<"taxCodes">) {
  return {
    id: t.publicId,
    object: "tax_code",
    code: t.code,
    name: t.name,
    rate_ppm: t.ratePpm,
    rate_bp: t.ratePpm % 100 === 0 ? t.ratePpm / 100 : undefined,
    rate_percent: ppmToPercent(t.ratePpm),
    kind: t.kind,
    applies_to: t.appliesTo,
    reclaimable: t.reclaimable,
    output_account_role: t.outputAccountRole,
    input_account_role: t.inputAccountRole,
    report_box: t.reportBox,
    subdivision: t.subdivision,
    note: t.note,
    is_active: t.isActive,
    system_locked: t.systemLocked,
  };
}

export function partyOut(p: Doc<"parties">) {
  return {
    id: p.publicId,
    object: "party",
    name: p.name,
    kind: p.kind,
    email: p.email,
    phone: p.phone,
    tax_id: p.taxId,
    address: addressOut(p.address),
    currency: p.currency,
    payment_terms_days: p.paymentTermsDays,
    default_account_code: p.defaultAccountCode,
    default_tax_code: p.defaultTaxCode,
    notes: p.notes,
    is_active: p.isActive,
    external_id: p.externalId,
    created_at: new Date(p.createdAt).toISOString(),
  };
}

export function journalLineOut(l: Doc<"journalLines">) {
  const { debit, credit } = debitCredit(l.baseAmount);
  return {
    line_no: l.lineNo,
    // Accounts are addressed by code (or role) everywhere else in the API, so
    // that is what a line reports. No internal document ids cross the wire.
    account_code: l.accountCode,
    account_role: l.accountRole,
    description: l.description,
    // Signed is the canonical form; debit/credit are rendered for readers.
    amount: l.amount,
    currency: l.currency,
    base_amount: l.baseAmount,
    debit,
    credit,
    fx_rate: l.fxRate,
    tax_code: l.taxCode,
    taxable_base: l.taxableBase,
    tax_direction: l.taxDirection,
    party: l.partyPublicId ? { id: l.partyPublicId, name: l.partyName } : undefined,
    dimensions: l.dimensions,
  };
}

export function journalEntryOut(e: Doc<"journalEntries">, lines: Doc<"journalLines">[]) {
  return {
    id: e.publicId,
    object: "journal_entry",
    date: e.date,
    period: e.periodKey,
    memo: e.memo,
    status: e.status,
    source: { type: e.sourceType, id: e.sourceId },
    currency: e.currency,
    total: e.totalBase,
    total_formatted: formatMinor(e.totalBase, e.currency),
    reversal_of: e.reversalOf,
    reversed_by: e.reversedBy,
    external_id: e.externalId,
    lines: lines.sort((a, b) => a.lineNo - b.lineNo).map(journalLineOut),
    created_by: e.createdBy,
    created_at: new Date(e.createdAt).toISOString(),
    posted_at: e.postedAt ? new Date(e.postedAt).toISOString() : undefined,
  };
}

function documentLineOut(l: Doc<"invoices">["lines"][number]) {
  return {
    line_no: l.lineNo,
    description: l.description,
    account_code: l.accountCode,
    quantity: l.quantity === undefined ? undefined : l.quantity / 1000,
    unit_amount: l.unitAmount,
    net_amount: l.netAmount,
    tax_code: l.taxCode,
    tax_rate_ppm: l.taxRatePpm,
    tax_amount: l.taxAmount,
    gross_amount: l.grossAmount,
    dimensions: l.dimensions,
  };
}

export function invoiceOut(i: Doc<"invoices">) {
  return {
    id: i.publicId,
    object: "invoice",
    number: i.number,
    customer: { id: i.partyPublicId, name: i.partyName },
    issue_date: i.issueDate,
    due_date: i.dueDate,
    currency: i.currency,
    fx_rate: i.fxRate,
    lines: i.lines.map(documentLineOut),
    subtotal: i.subtotal,
    tax_total: i.taxTotal,
    total: i.total,
    total_formatted: formatMinor(i.total, i.currency),
    amount_paid: i.amountPaid,
    amount_credited: i.amountCredited,
    amount_written_off: i.amountWrittenOff ?? 0,
    amount_due: i.amountDue,
    status: i.status,
    memo: i.memo,
    terms: i.terms,
    reference: i.reference,
    external_id: i.externalId,
    created_at: new Date(i.createdAt).toISOString(),
    updated_at: new Date(i.updatedAt).toISOString(),
  };
}

export function billOut(b: Doc<"bills">) {
  return {
    id: b.publicId,
    object: "bill",
    number: b.number,
    vendor: { id: b.partyPublicId, name: b.partyName },
    issue_date: b.issueDate,
    due_date: b.dueDate,
    currency: b.currency,
    fx_rate: b.fxRate,
    lines: b.lines.map(documentLineOut),
    subtotal: b.subtotal,
    tax_total: b.taxTotal,
    total: b.total,
    total_formatted: formatMinor(b.total, b.currency),
    amount_paid: b.amountPaid,
    amount_credited: b.amountCredited,
    amount_written_off: b.amountWrittenOff ?? 0,
    amount_due: b.amountDue,
    status: b.status,
    memo: b.memo,
    reference: b.reference,
    external_id: b.externalId,
    created_at: new Date(b.createdAt).toISOString(),
    updated_at: new Date(b.updatedAt).toISOString(),
  };
}

export function creditNoteOut(c: Doc<"creditNotes">) {
  return {
    id: c.publicId,
    object: "credit_note",
    number: c.number,
    direction: c.direction,
    party: { id: c.partyPublicId, name: c.partyName },
    date: c.date,
    currency: c.currency,
    lines: c.lines.map(documentLineOut),
    subtotal: c.subtotal,
    tax_total: c.taxTotal,
    total: c.total,
    amount_applied: c.amountApplied,
    amount_remaining: c.amountRemaining,
    allocations: c.allocations.map((a) => ({
      document_type: a.documentType,
      document_id: a.documentId,
      amount: a.amount,
    })),
    status: c.status,
    reason: c.reason,
    external_id: c.externalId,
    created_at: new Date(c.createdAt).toISOString(),
  };
}

export function paymentOut(p: Doc<"payments">) {
  return {
    id: p.publicId,
    object: "payment",
    direction: p.direction,
    party: p.partyId ? { id: p.partyPublicId, name: p.partyName } : undefined,
    date: p.date,
    currency: p.currency,
    fx_rate: p.fxRate,
    amount: p.amount,
    amount_formatted: formatMinor(p.amount, p.currency),
    account_code: p.accountCode,
    allocations: p.allocations.map((a) => ({
      document_type: a.documentType,
      document_id: a.documentId,
      amount: a.amount,
    })),
    unapplied_amount: p.unappliedAmount,
    method: p.method,
    reference: p.reference,
    memo: p.memo,
    status: p.status,
    external_id: p.externalId,
    created_at: new Date(p.createdAt).toISOString(),
  };
}

export function expenseOut(e: Doc<"expenses">) {
  return {
    id: e.publicId,
    object: "expense",
    date: e.date,
    vendor: e.partyId ? { id: e.partyPublicId, name: e.partyName } : undefined,
    paid_from: e.paymentAccountCode,
    currency: e.currency,
    lines: e.lines.map(documentLineOut),
    subtotal: e.subtotal,
    tax_total: e.taxTotal,
    total: e.total,
    total_formatted: formatMinor(e.total, e.currency),
    memo: e.memo,
    reference: e.reference,
    status: e.status,
    external_id: e.externalId,
    created_at: new Date(e.createdAt).toISOString(),
  };
}

export function bankAccountOut(b: Doc<"bankAccounts">) {
  return {
    id: b.publicId,
    object: "bank_account",
    name: b.name,
    account_code: b.accountCode,
    currency: b.currency,
    institution: b.institution,
    identifier: b.identifier,
    opening_balance: b.openingBalance,
    is_active: b.isActive,
    external_id: b.externalId,
  };
}

export function bankTransactionOut(t: Doc<"bankTransactions">) {
  return {
    id: t.publicId,
    object: "bank_transaction",
    bank_account_id: t.bankAccountId as unknown as string,
    date: t.date,
    amount: t.amount,
    amount_formatted: formatMinor(t.amount, t.currency),
    currency: t.currency,
    direction: t.amount >= 0 ? "in" : "out",
    description: t.description,
    counterparty: t.counterparty,
    balance_after: t.balanceAfter,
    status: t.status,
    matched: t.matchedType ? { type: t.matchedType, id: t.matchedId } : undefined,
    external_id: t.externalId,
    imported_at: new Date(t.importedAt).toISOString(),
  };
}

/** A thread without its messages — what a list returns. `last_message` is the
 *  preview carried on the row, so a list of forty threads is one read. */
export function threadOut(t: Doc<"threads">) {
  return {
    id: t.publicId,
    object: "thread",
    subject: t.subject,
    status: t.status,
    /** Whose move it is. The field to filter a work queue on, for either side. */
    waiting_on: t.waitingOn,
    category: t.category,
    priority: t.priority,
    due_date: t.dueDate,
    related: t.relatedType ? { type: t.relatedType, id: t.relatedId } : undefined,
    message_count: t.messageCount,
    last_message: {
      author: t.lastAuthor,
      preview: t.lastMessagePreview,
      at: new Date(t.lastMessageAt).toISOString(),
    },
    created_date: t.createdDate,
    resolved_date: t.resolvedDate,
    resolution_note: t.resolutionNote,
  };
}

export function threadMessageOut(m: Doc<"threadMessages">) {
  return {
    id: m.publicId,
    object: "thread_message",
    author: m.author,
    author_name: m.authorName,
    body: m.body,
    documents: m.documents?.length ? m.documents : undefined,
    created_date: m.createdDate,
    created_at: new Date(m.createdAt).toISOString(),
  };
}

/** A session in a list: what it was asked and how it came out, and nothing that
 *  would make a list of fifty of them a page of transcripts. */
export function agentSessionOut(s: Doc<"agentSessions">) {
  return {
    id: s.publicId,
    object: "agent_session",
    title: s.title,
    status: s.status,
    /** Present on every row so a list can show what came back without a second
     *  call, and truncated for the same reason `threads` denormalizes a
     *  preview: a list that ships whole answers is not a list. */
    answer_preview: s.answer ? preview(s.answer) : undefined,
    error: s.error,
    cost_usd: s.costUsd,
    opened_by: s.openedBy,
    created_date: s.createdDate,
    created_at: new Date(s.createdAt).toISOString(),
    /** When anything about this session last changed. On a session that is
     *  still `running` it is how long ago somebody last touched it — which is
     *  what tells a caller apart a turn in flight from one that was dropped by
     *  whatever was carrying it. */
    updated_at: new Date(s.updatedAt).toISOString(),
    finished_at: s.finishedAt ? new Date(s.finishedAt).toISOString() : undefined,
  };
}

/** One session in full. The prompt and the transcript are here and only here —
 *  they are why somebody opened the session rather than reading the list. */
export function agentSessionDetailOut(s: Doc<"agentSessions">) {
  return {
    ...agentSessionOut(s),
    prompt: s.prompt,
    /** A question recorded here and not yet put to the agent host. Whoever is
     *  driving the session sends this and clears it in the same PATCH; anybody
     *  else reading it is looking at a turn that has not left the building. */
    pending_prompt: s.pendingPrompt,
    /** Every file this session has been handed, across all its turns. */
    documents: s.documents,
    /** The files belonging to `pending_prompt` — this turn's, not the
     *  conversation's. What the driver has to give the agent host, and what it
     *  clears once it has. */
    pending_documents: s.pendingDocuments,
    answer: s.answer,
    /** Every turn, oldest first — what the agent said AND what it did. `kind`
     *  tells them apart and is absent on prose, so a caller that only wants the
     *  conversation reads the rows where it is missing or `"text"` and gets
     *  exactly what this field returned before the timeline existed. */
    transcript: s.transcript?.map((t) => ({
      role: t.role,
      text: t.text,
      is_error: t.isError,
      at: t.at,
      kind: t.kind,
      tool_name: t.toolName,
      /** Pairs a `tool_use` to the `tool_result` that answered it. */
      tool_use_id: t.toolUseId,
      duration_ms: t.durationMs,
    })),
    /** The conversation on the agent host, for a caller that can still reach it
     *  — to poll a run that had not finished, or to open it where it lives. */
    agent: s.agentChatId || s.agentRunId ? { chat_id: s.agentChatId, run_id: s.agentRunId } : undefined,
  };
}

const PREVIEW_MAX = 240;

function preview(body: string): string {
  const flat = body.replace(/\s+/g, " ").trim();
  return flat.length > PREVIEW_MAX ? `${flat.slice(0, PREVIEW_MAX - 1)}…` : flat;
}

export function documentOut(d: Doc<"documents">, entityPublicId: string) {
  return {
    id: d.publicId,
    object: "document",
    name: d.name,
    mime_type: d.mimeType,
    size: d.size,
    kind: d.kind,
    notes: d.notes,
    linked: d.linkedType ? { type: d.linkedType, id: d.linkedId } : undefined,
    status: d.status,
    // A document either holds bytes here or points at a file kept elsewhere.
    // The caller needs to know which before deciding whether it can fetch it.
    has_content: Boolean(d.storageId),
    content_path: d.storageId
      ? `/v1/entities/${entityPublicId}/documents/${d.publicId}/content`
      : undefined,
    extraction: d.extraction
      ? {
          status: d.extraction.status,
          extracted_by: d.extraction.extractedBy,
          extracted_at: d.extraction.extractedAt ? new Date(d.extraction.extractedAt).toISOString() : undefined,
          fields: d.extraction.fields,
        }
      : undefined,
    external_id: d.externalId,
    uploaded_at: new Date(d.uploadedAt).toISOString(),
    uploaded_by: d.uploadedBy,
    deleted_at: d.deletedAt ? new Date(d.deletedAt).toISOString() : undefined,
  };
}

export function taxFilingOut(f: Doc<"taxFilings">) {
  return {
    id: f.publicId,
    object: "tax_filing",
    period: f.periodKey,
    jurisdiction: f.jurisdiction,
    status: f.status,
    boxes: f.boxes.map((b) => ({
      code: b.code,
      label: b.label,
      amount: b.amount,
      amount_formatted: formatMinor(b.amount, f.currency),
      kind: b.kind,
    })),
    net_payable: f.netPayable,
    net_payable_formatted: formatMinor(f.netPayable, f.currency),
    currency: f.currency,
    computed_at: new Date(f.computedAt).toISOString(),
    filed_at: f.filedAt ? new Date(f.filedAt).toISOString() : undefined,
    reference: f.reference,
    note: f.note,
  };
}

export function auditOut(a: Doc<"auditLog">) {
  return {
    id: a.publicId,
    object: "audit_event",
    at: new Date(a.at).toISOString(),
    actor: a.actor,
    action: a.action,
    resource: { type: a.resourceType, id: a.resourceId },
    summary: a.summary,
    metadata: a.metadata,
  };
}
