"use client";

import { useOrganization, useEntityId, useLedger } from "@/lib/ledger/client";
import { api, href } from "@/lib/ledger/paths";
import type { JournalEntry, LedgerDocument, TradeDocument } from "@/lib/ledger/types";
import { day, money, overdueBy, today } from "@/lib/ledger/format";
import { Page } from "@/components/shell/Page";
import type { PhosphorIcon } from "@/components/shell/sections";
import { Attachments } from "./Attachments";
import { Loaded } from "./Loaded";
import { OverdueChip, StatusChip } from "./Status";
import { TableSkeleton } from "./Table";
import {
  BackLink,
  DocumentLines,
  Fact,
  Facts,
  PostedEntry,
  WithAttachments,
} from "./DocumentDetail";

/** `GET /invoices/:id` and `GET /bills/:id` return the document plus the entry
 *  it posted and any evidence attached to it. */
type TradeDocumentFull = TradeDocument & {
  journal_entry: JournalEntry | null;
  documents?: LedgerDocument[];
};

/** One invoice or bill. Shared for the same reason the lists are — see
 *  `TradeDocuments.tsx`. */
export function TradeDocumentDetail({
  kind,
  docId,
  icon,
  partyLabel,
  backLabel,
}: {
  kind: "invoices" | "bills";
  docId: string;
  icon: PhosphorIcon;
  partyLabel: string;
  backLabel: string;
}) {
  const entityId = useEntityId();
  const organization = useOrganization();
  const result = useLedger<TradeDocumentFull>(
    entityId ? api(entityId, `/${kind}/${docId}`) : null,
  );
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;
  const now = today();
  // Two columns, so the page has to be wide enough for both. Decided from the
  // response rather than fixed, because a document with nothing attached is one
  // column and would otherwise be a column of figures adrift in white space.
  const attached = result.data?.documents ?? [];

  return (
    <Page
      width={attached.length > 0 ? "wide" : "column"}
      title={result.data ? result.data.number : "…"}
      icon={icon}
      description={
        result.data ? (result.data.customer ?? result.data.vendor)?.name : undefined
      }
      actions={
        result.data && (
          <span className="flex items-center gap-1.5">
            <OverdueChip
              days={
                result.data.amount_due > 0 &&
                result.data.status !== "void" &&
                result.data.status !== "draft"
                  ? overdueBy(result.data.due_date, now)
                  : 0
              }
            />
            <StatusChip status={result.data.status} />
          </span>
        )
      }
    >
      {scope && <BackLink href={href(scope, `/${kind}`)}>{backLabel}</BackLink>}

      <Loaded result={result} skeleton={<TableSkeleton cols={6} />}>
        {(doc) => (
          <WithAttachments
            aside={
              doc.documents && doc.documents.length > 0 ? (
                <Attachments files={doc.documents} scope={scope} />
              ) : null
            }
          >
            <Facts>
              <Fact label={partyLabel}>{(doc.customer ?? doc.vendor)?.name}</Fact>
              <Fact label="Issued">{day(doc.issue_date)}</Fact>
              <Fact label="Due">{day(doc.due_date)}</Fact>
              <Fact label="Currency">
                {doc.currency}
                {/* The rate only appears when there IS one — a document in the
                    entity's own currency has no fx_rate, and printing "1" would
                    imply a conversion happened. */}
                {doc.fx_rate !== undefined && (
                  <span className="text-[var(--steel)]"> · rate {doc.fx_rate / 1e8}</span>
                )}
              </Fact>
              <Fact label="Paid">{money(doc.amount_paid, doc.currency)}</Fact>
              <Fact label="Credited">{money(doc.amount_credited, doc.currency)}</Fact>
              <Fact label="Outstanding">
                <strong className="tnum">{money(doc.amount_due, doc.currency)}</strong>
              </Fact>
              {doc.reference && <Fact label="Reference">{doc.reference}</Fact>}
              {doc.memo && <Fact label="Memo">{doc.memo}</Fact>}
              {doc.terms && <Fact label="Terms">{doc.terms}</Fact>}
            </Facts>

            <section>
              <h2 className="eyebrow mb-2">Lines</h2>
              <DocumentLines
                lines={doc.lines}
                currency={doc.currency}
                totals={{ subtotal: doc.subtotal, tax_total: doc.tax_total, total: doc.total }}
              />
            </section>

            {doc.journal_entry ? (
              <section>
                <h2 className="eyebrow mb-2">What it posted</h2>
                <PostedEntry
                  entry={doc.journal_entry}
                  entryHref={scope ? href(scope, `/journal/${doc.journal_entry.id}`) : undefined}
                />
              </section>
            ) : (
              <p className="subtle m-0">
                {/* A draft has deliberately not touched the ledger. Saying so is
                    better than an empty panel, because "no entry" and "we
                    couldn't load the entry" look identical otherwise. */}
                This is still a draft, so it has not posted to the ledger yet.
              </p>
            )}
          </WithAttachments>
        )}
      </Loaded>
    </Page>
  );
}
