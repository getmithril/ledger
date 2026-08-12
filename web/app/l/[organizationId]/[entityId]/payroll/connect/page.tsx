"use client";

// Which payroll engine these books are about.
//
// Three questions, in the order they can be answered: a TOKEN, then the TENANT
// it can see, then the PAYROLL on that tenant. Each answer is what makes the
// next question askable — you cannot list tenants without a token, and you
// cannot list payrolls without a tenant — so the form is a sequence rather than
// three boxes to fill in before pressing something.
//
// THE TOKEN IS CHECKED BEFORE IT IS STORED. `app/api/ason/connect` calls
// `GET /api/tenants` with it once, so a wrong token fails here, on the form, in
// front of the person who can fix it, rather than at 3am inside a sync nobody
// is watching. The tenants that come back are also the next question, so the
// check costs no extra round trip.
//
// WHERE IT ENDS UP is Ledger's credentials table, against this entity, under
// the provider slug `ason` — the same place the bexio token goes. The ledger
// stores the string and never calls Ason; the calling is this app's job
// (`app/api/ason`). What is NOT secret — the tenant and payroll ids and names —
// goes in the credential's metadata, which any reader may see, so every payroll
// screen can say what it is connected to without anybody reading a token.
//
// STORING ONE NEEDS `credentials.manage`, which owners and admins have and
// bookkeepers do not. That is the permission model's answer, not this screen's,
// and the screen says so rather than hiding the form.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plugs, PlugsConnected } from "@phosphor-icons/react";
import {
  LedgerError,
  useCan,
  useEntityId,
  useLedgerWrite,
  useOrganization,
} from "@/lib/ledger/client";
import { api, href } from "@/lib/ledger/paths";
import { instant } from "@/lib/ledger/format";
import type { ApiErrorBody } from "@/lib/ledger/types";
import { Button, Empty, Field, Page, TextInput } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { ApiError } from "@/components/ledger/ApiError";
import { BackLink, Fact, Facts } from "@/components/ledger/DocumentDetail";
import { useAsonConnection, useAsonProbe, useAsonSync } from "@/lib/ason/client";
import type { AsonPayroll, AsonTenant } from "@/lib/ason/types";

export default function ConnectAsonPage() {
  const entityId = useEntityId();
  const organization = useOrganization();
  const can = useCan();
  const connection = useAsonConnection();
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;
  const [changing, setChanging] = useState(false);

  const connected = connection.connected === true && !changing;

  return (
    <Page
      title="Connect Ason"
      icon={SECTION_ICONS.payroll}
      description="Where the wages are computed. These books record what it produced."
    >
      {scope && <BackLink href={href(scope, "/payroll")}>All payroll runs</BackLink>}

      {!can("credentials.manage") ? (
        <Empty
          title="This needs an owner or an admin"
          hint={
            "Holding a payroll token is `credentials.manage`, and the bookkeeper role does not carry it — " +
            "the same token can read every payslip in the company. Ask somebody who has it to connect Ason; " +
            "everything else on these screens works once it is connected."
          }
        />
      ) : connected ? (
        <Connected connection={connection} onChange={() => setChanging(true)} />
      ) : (
        <ConnectForm
          replacing={connection.connected === true}
          onDone={() => {
            setChanging(false);
            connection.reload();
          }}
          onCancel={connection.connected === true ? () => setChanging(false) : undefined}
        />
      )}
    </Page>
  );
}

// ------------------------------------------------------------------ connected

function Connected({
  connection,
  onChange,
}: {
  connection: ReturnType<typeof useAsonConnection>;
  onChange: () => void;
}) {
  const entityId = useEntityId();
  const organization = useOrganization();
  const write = useLedgerWrite();
  const runSync = useAsonSync();
  const router = useRouter();
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;

  const [busy, setBusy] = useState<"sync" | "forget" | null>(null);
  const [failure, setFailure] = useState<ApiErrorBody | undefined>();
  const [note, setNote] = useState<string | null>(null);

  const credential = connection.credential;

  async function refresh() {
    setBusy("sync");
    setFailure(undefined);
    setNote(null);
    try {
      const report = await runSync({ employeesOnly: true });
      setNote(
        `${report.employees.seen} on the payroll, ${report.employees.blocked} of them blocked.`,
      );
    } catch (thrown) {
      setFailure(asError(thrown, "Couldn't reach Ason."));
    }
    setBusy(null);
  }

  async function forget() {
    if (!credential || !entityId) return;
    setBusy("forget");
    setFailure(undefined);
    try {
      await write(api(entityId, `/credentials/${credential.id}`), "DELETE");
      connection.reload();
      router.refresh();
    } catch (thrown) {
      setFailure(asError(thrown, "Couldn't remove the token."));
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {failure && <ApiError error={failure} />}

      <div className="surface px-4 py-3.5 flex items-start gap-3">
        <PlugsConnected weight="duotone" className="w-[18px] h-[18px] shrink-0 mt-0.5 text-[var(--green)]" />
        <div className="min-w-0 flex-1">
          <p className="m-0 text-[14px] font-medium">
            Connected to {connection.tenantName ?? "Ason"}
            {connection.payrollName ? ` · ${connection.payrollName}` : ""}
          </p>
          <p className="subtle m-0 mt-1">
            {connection.incomplete
              ? "A token is held, but no payroll is chosen on it — nothing can be read or posted until one is."
              : "Wage types, people and periods on these screens are read live from Ason. Runs post to these books when you import a month."}
          </p>
          {note && <p className="subtle m-0 mt-1">{note}</p>}
        </div>
      </div>

      <Facts>
        <Fact label="Tenant">{connection.tenantName ?? "—"}</Fact>
        <Fact label="Payroll">{connection.payrollName ?? "not chosen"}</Fact>
        <Fact label="Token">
          <code className="text-[12px]">{credential?.hint ?? "…"}</code>
        </Fact>
        <Fact label="Stored">{instant(credential?.created_at)}</Fact>
        <Fact label="Last read">
          {credential?.last_used_at ? instant(credential.last_used_at) : "never"}
        </Fact>
      </Facts>

      <p className="subtle m-0">
        Every read of the token itself is written to the audit log as
        {" "}<code className="text-[12px]">credential.reveal</code>, naming the key that did it. A screen
        holds one for ten minutes rather than asking each time, so the log stays a record of who
        worked in payroll and not a page-view counter.
      </p>

      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => void refresh()} disabled={busy !== null}>
          {busy === "sync" ? "Refreshing…" : "Refresh people from Ason"}
        </Button>
        {scope && (
          <Button onClick={() => router.push(href(scope, "/payroll/periods"))}>Open periods</Button>
        )}
        <Button onClick={onChange} disabled={busy !== null}>
          Change token or payroll
        </Button>
        <span className="flex-1" />
        <Button variant="danger" onClick={() => void forget()} disabled={busy !== null}>
          {busy === "forget" ? "Removing…" : "Disconnect"}
        </Button>
      </div>

      <p className="subtle m-0">
        Disconnecting forgets the token. It changes nothing in Ason and nothing in these books —
        runs already imported stay posted, and the people already synced stay listed with the date
        they were last refreshed.
      </p>
    </div>
  );
}

// ----------------------------------------------------------------- the form

function ConnectForm({
  replacing,
  onDone,
  onCancel,
}: {
  replacing: boolean;
  onDone: () => void;
  onCancel?: () => void;
}) {
  const entityId = useEntityId();
  const write = useLedgerWrite();
  const probe = useAsonProbe();
  const runSync = useAsonSync();

  const [token, setToken] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [tenants, setTenants] = useState<AsonTenant[] | null>(null);
  const [tenantId, setTenantId] = useState("");
  const [payrolls, setPayrolls] = useState<AsonPayroll[] | null>(null);
  const [payrollId, setPayrollId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<ApiErrorBody | undefined>();

  async function checkToken() {
    setBusy(true);
    setError(null);
    setTenants(null);
    setPayrolls(null);
    setTenantId("");
    setPayrollId("");

    const verdict = await probe(token.trim(), { baseUrl: baseUrl.trim() || undefined });
    if (!verdict.ok) {
      setError(verdict.error ?? "Ason didn't accept that token.");
      setBusy(false);
      return;
    }
    const found = (verdict.items ?? []) as AsonTenant[];
    setTenants(found);
    if (found.length === 0) {
      setError("That token works, but it can see no tenants. Ask Ason which tenant it is for.");
    } else if (found.length === 1) {
      // One tenant is the ordinary case, and making somebody choose from a list
      // of one is a step that only exists to be got past.
      await chooseTenant(found[0].id);
    }
    setBusy(false);
  }

  async function chooseTenant(id: string) {
    setTenantId(id);
    setPayrolls(null);
    setPayrollId("");
    if (!id) return;

    setBusy(true);
    setError(null);
    const verdict = await probe(token.trim(), {
      baseUrl: baseUrl.trim() || undefined,
      path: `/api/tenants/${encodeURIComponent(id)}/payrolls`,
    });
    if (!verdict.ok) {
      setError(verdict.error ?? "Couldn't read that tenant's payrolls.");
      setBusy(false);
      return;
    }
    const found = (verdict.items ?? []) as AsonPayroll[];
    setPayrolls(found);
    if (found.length === 1) setPayrollId(found[0].id);
    if (found.length === 0) {
      setError(
        "That tenant has no payroll. Create one in Ason first — these books record payroll, they do not set it up.",
      );
    }
    setBusy(false);
  }

  async function store() {
    if (!entityId) return;
    setBusy(true);
    setError(null);
    setFailure(undefined);

    const tenant = tenants?.find((t) => t.id === tenantId);
    const payroll = payrolls?.find((p) => p.id === payrollId);

    try {
      await write(api(entityId, "/credentials"), "POST", {
        provider: "ason",
        secret: token.trim(),
        name: payroll?.name ? `Ason · ${payroll.name}` : "Ason payroll",
        metadata: {
          tenant_id: tenantId,
          tenant_name: tenant?.identifier ?? tenantId,
          payroll_id: payrollId,
          payroll_name: payroll?.name ?? payrollId,
          ...(baseUrl.trim() ? { base_url: baseUrl.trim() } : {}),
        },
        // One credential per provider, so reconnecting is a rotation rather
        // than a second token nobody can tell apart from the first.
        replace: true,
      });
    } catch (thrown) {
      setFailure(asError(thrown, "Couldn't store the token."));
      setBusy(false);
      return;
    }

    // The first sync, immediately, and its failure is NOT the connection's
    // failure: the token is stored either way, and a person who has just
    // connected should see the people appear rather than be told to press a
    // second button to find out whether it worked.
    try {
      await runSync({ employeesOnly: true });
    } catch {
      // Reported on the payroll screens, which is where the people are.
    }
    setBusy(false);
    onDone();
  }

  return (
    <div className="flex flex-col gap-5 max-w-[560px]">
      {failure && <ApiError error={failure} />}

      <div className="surface px-4 py-3.5 flex items-start gap-3">
        <Plugs weight="duotone" className="w-[18px] h-[18px] shrink-0 mt-0.5" />
        <div className="min-w-0">
          <p className="m-0 text-[14px] font-medium">
            {replacing ? "Replace the stored token" : "Paste an Ason API token"}
          </p>
          <p className="subtle m-0 mt-1">
            It is checked against Ason before anything is stored. Their Swagger box asks you to type
            it as <code className="text-[12px]">Bearer …</code>; either form is fine.
          </p>
        </div>
      </div>

      <Field label="API token">
        <TextInput
          value={token}
          onChange={setToken}
          type="password"
          autoFocus
          placeholder="eyJhbGciOi…"
          onEnter={() => void checkToken()}
        />
      </Field>

      <Field
        label="Base URL"
        hint="Leave empty for their sandbox, sandbox-api.asonpayroll.com. Only Ason's own hosts are accepted."
      >
        <TextInput value={baseUrl} onChange={setBaseUrl} type="url" placeholder="https://…" />
      </Field>

      {error && (
        <p className="m-0 text-[13px]" style={{ color: "var(--red)" }}>
          {error}
        </p>
      )}

      {tenants === null ? (
        <div className="flex gap-2">
          <Button variant="primary" onClick={() => void checkToken()} disabled={busy || !token.trim()}>
            {busy ? "Checking…" : "Check this token"}
          </Button>
          {onCancel && (
            <Button onClick={onCancel} disabled={busy}>
              Cancel
            </Button>
          )}
        </div>
      ) : (
        <>
          {tenants.length > 1 && (
            <Field label="Tenant" hint="Which company on this Ason instance.">
              <select
                value={tenantId}
                onChange={(e) => void chooseTenant(e.target.value)}
                className="w-full"
                disabled={busy}
              >
                <option value="">Choose…</option>
                {tenants.map((tenant) => (
                  <option key={tenant.id} value={tenant.id}>
                    {tenant.identifier ?? tenant.id}
                  </option>
                ))}
              </select>
            </Field>
          )}

          {payrolls && payrolls.length > 0 && (
            <Field
              label="Payroll"
              hint="A tenant can run several. The one chosen here is what these books record."
            >
              <select
                value={payrollId}
                onChange={(e) => setPayrollId(e.target.value)}
                className="w-full"
                disabled={busy}
              >
                <option value="">Choose…</option>
                {payrolls.map((payroll) => (
                  <option key={payroll.id} value={payroll.id}>
                    {payroll.name ?? payroll.id}
                  </option>
                ))}
              </select>
            </Field>
          )}

          <div className="flex gap-2">
            <Button
              variant="primary"
              onClick={() => void store()}
              disabled={busy || !tenantId || !payrollId}
            >
              {busy ? "Connecting…" : "Connect"}
            </Button>
            <Button
              onClick={() => {
                setTenants(null);
                setPayrolls(null);
                setError(null);
              }}
              disabled={busy}
            >
              Use a different token
            </Button>
            {onCancel && (
              <Button onClick={onCancel} disabled={busy}>
                Cancel
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** Every write on this screen goes through the same two clients, and both throw
 *  `LedgerError` with the API's own body — so one helper renders either. */
function asError(thrown: unknown, fallback: string): ApiErrorBody {
  return thrown instanceof LedgerError ? thrown.body : { code: "unexpected", message: fallback };
}
