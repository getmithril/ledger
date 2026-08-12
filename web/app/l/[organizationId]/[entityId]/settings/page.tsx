"use client";

import Link from "next/link";
import { useOrganization, useEntityId, useLedger } from "@/lib/ledger/client";
import { api, href } from "@/lib/ledger/paths";
import type { Entity } from "@/lib/ledger/types";
import { day, humanize } from "@/lib/ledger/format";
import { Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Loaded } from "@/components/ledger/Loaded";
import { TableSkeleton } from "@/components/ledger/Table";
import { Fact, Facts } from "@/components/ledger/DocumentDetail";
import { ThemeToggle } from "@/components/shell/ThemeToggle";
import { SOLO } from "@/lib/ledger/mode";
import { SoloExposureBanner } from "@/components/SoloExposureBanner";

/**
 * What this entity is, and how this app is pointed at it.
 *
 * READ-ONLY on the Ledger side, deliberately. Changing an entity's
 * jurisdiction, fiscal year or tax scheme reaches back through every report
 * already issued, and Ledger's own `PATCH /entities/{id}` is the right place
 * for that with its validation and its audit trail. What this page owns is the
 * part Ledger has no opinion about: the label on the connection, who may see
 * it, and what the app looks like.
 */
export default function SettingsPage() {
  const entityId = useEntityId();
  const organization = useOrganization();
  const result = useLedger<Entity>(entityId ? api(entityId) : null);
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;

  return (
    <Page title="Settings" icon={SECTION_ICONS.records} description="This entity, and this app.">
      <div className="flex flex-col gap-6">
        <SoloExposureBanner />

        <section>
          <h2 className="eyebrow mb-2">Entity</h2>
          <Loaded result={result} skeleton={<TableSkeleton cols={2} rows={4} />}>
            {(entity) => (
              <Facts>
                <Fact label="Name">{entity.name}</Fact>
                <Fact label="Legal name">{entity.legal_name}</Fact>
                <Fact label="Id">
                  <code className="text-[12px]">{entity.id}</code>
                </Fact>
                <Fact label="Jurisdiction">
                  {entity.jurisdiction}
                  {entity.subdivision && ` · ${entity.subdivision}`}
                </Fact>
                <Fact label="Currency">{entity.functional_currency}</Fact>
                <Fact label="Basis">{humanize(entity.accounting_basis)}</Fact>
                <Fact label="Year end">{entity.fiscal_year_end}</Fact>
                <Fact label="Tax id">{entity.tax_id}</Fact>
                <Fact label="Tax registered">{entity.tax_registered ? "Yes" : "No"}</Fact>
                <Fact label="Filing frequency">{humanize(entity.tax_filing_frequency)}</Fact>
                {entity.tax_scheme && <Fact label="Tax scheme">{humanize(entity.tax_scheme)}</Fact>}
                {/* Beside "Opened", because the two dates are constantly
                    mistaken for each other and the difference is the whole
                    question: one is when this software started, the other is
                    when the responsibility did. */}
                <Fact label="Mandate starts">
                  {entity.mandate_start_date ? day(entity.mandate_start_date) : undefined}
                </Fact>
                <Fact label="Opened">{day(entity.created_at.slice(0, 10))}</Fact>
              </Facts>
            )}
          </Loaded>
          <p className="subtle mt-2 mb-0">
            Changing any of these reaches back through reports already issued, so it is done through
            the API — <code className="text-[12px]">PATCH /v1/entities/{entityId}</code> — where it
            is validated and logged.
          </p>
        </section>

        {/* In SOLO there is one ledger, configured in the environment rather
            than here, and one person — so a panel about "your role" and "your
            entities" would be four rows all saying "everything". */}
        {SOLO ? (
          <section>
            <h2 className="eyebrow mb-2">Organization</h2>
            <p className="surface px-4 py-3.5 m-0 subtle">
              This deployment runs in solo mode: one ledger, no accounts, configured with the{" "}
              <code className="text-[12px]">LEDGER_URL</code> and{" "}
              <code className="text-[12px]">LEDGER_API_KEY</code> environment variables on the
              server. The key is never sent to the browser.
            </p>
          </section>
        ) : (
          <section>
            <h2 className="eyebrow mb-2">Organization</h2>
            <Facts>
              <Fact label="Name">{organization?.name}</Fact>
              <Fact label="Your role">{organization ? humanize(organization.role) : "—"}</Fact>
              <Fact label="Your entities">
                {/* `undefined` is every entity, now and in future — not the same
                    as an empty list, which is none. */}
                {organization?.entityIds === undefined
                  ? "Every entity in this organization"
                  : `${organization.entityIds.length} of them`}
              </Fact>
            </Facts>
            {organization?.capabilities.includes("members.manage") && scope && (
              <p className="mt-2 mb-0">
                <Link
                  href={href(scope, "/settings/members")}
                  className="link text-[13px] font-medium underline underline-offset-2"
                >
                  People with access
                </Link>
              </p>
            )}
          </section>
        )}

        <section>
          <h2 className="eyebrow mb-2">Appearance</h2>
          <ThemeToggle />
        </section>
      </div>
    </Page>
  );
}
