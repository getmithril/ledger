"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { useOrganization, useEntityId, useLedger, qs } from "@/lib/ledger/client";
import { api, fileUrl, href } from "@/lib/ledger/paths";
import type { LedgerDocument, Page as PageEnvelope } from "@/lib/ledger/types";
import { count, fileSize, humanize, instant } from "@/lib/ledger/format";
import { Chip, Empty, Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { Table, TableSkeleton, Td, Th, Tr } from "@/components/ledger/Table";

const LINKED_ROUTES: Record<string, string> = {
  invoice: "invoices",
  bill: "bills",
  payment: "payments",
  expense: "expenses",
};

/**
 * The evidence behind the books.
 *
 * `Linked to` is the column this screen exists for. A document floating free is
 * a receipt somebody uploaded and never attached, and it is exactly what an
 * auditor asks about — so the unattached ones are findable rather than buried
 * among the ones that are fine.
 */
export default function DocumentsPage() {
  const entityId = useEntityId();
  const organization = useOrganization();
  const [search, setSearch] = useState("");

  const result = useLedger<PageEnvelope<LedgerDocument>>(
    entityId
      ? api(entityId, `/documents${qs({ limit: 200, search: search.trim() || undefined })}`)
      : null,
  );
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;

  return (
    <Page
      title="Documents"
      icon={SECTION_ICONS.documents}
      description={result.data ? count(result.data.page.count, "document") : undefined}
    >
      <div className="field mb-4">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by filename"
          aria-label="Search documents"
        />
      </div>

      <Loaded result={result} skeleton={<TableSkeleton cols={4} />}>
        {(data) =>
          data.data.length === 0 ? (
            <Empty
              title={search ? "Nothing matches" : "No documents yet"}
              hint={
                search
                  ? "Try a different filename."
                  : "Receipts, invoices and statements uploaded alongside the entries they support."
              }
            />
          ) : (
            <Table
              head={
                <>
                  <Th>Name</Th>
                  <Th width={110}>Kind</Th>
                  <Th width={180}>Linked to</Th>
                  <Th num width={90}>
                    Size
                  </Th>
                  <Th width={160}>Uploaded</Th>
                  <Th width={110} />
                </>
              }
            >
              {data.data.map((file, i) => {
                const route = file.linked ? LINKED_ROUTES[file.linked.type] : undefined;
                return (
                  <Tr key={file.id} index={i}>
                    <Td title={file.mime_type}>{file.name}</Td>
                    <Td muted>{humanize(file.kind)}</Td>
                    <Td muted>
                      {!file.linked ? (
                        <span className="text-[var(--amber)]">Not attached</span>
                      ) : route && scope ? (
                        <Link
                          href={href(scope, `/${route}/${file.linked.id}`)}
                          className="link underline underline-offset-2"
                        >
                          {humanize(file.linked.type)} {file.linked.id}
                        </Link>
                      ) : (
                        `${humanize(file.linked.type)} ${file.linked.id}`
                      )}
                    </Td>
                    <Td num muted>
                      {fileSize(file.size)}
                    </Td>
                    <Td muted>{instant(file.uploaded_at)}</Td>
                    <Td>
                      <span className="flex justify-end">
                        {/* A row with no bytes is a metadata record pointing at
                            a file kept somewhere else. The reader needs to know
                            that before wondering why nothing downloads. */}
                        {!file.has_content ? (
                          <Chip>Metadata only</Chip>
                        ) : (
                          scope && (
                            // A new tab rather than a viewer on this screen:
                            // this is the list of everything, and the place a
                            // file is READ is the document it belongs to.
                            <a
                              href={fileUrl(scope, file.id)}
                              target="_blank"
                              rel="noreferrer"
                              className="link inline-flex items-center gap-1 text-[12px] font-medium text-[var(--steel)]"
                            >
                              Open
                              <ArrowUpRight className="w-3 h-3" />
                            </a>
                          )
                        )}
                      </span>
                    </Td>
                  </Tr>
                );
              })}
            </Table>
          )
        }
      </Loaded>
    </Page>
  );
}
