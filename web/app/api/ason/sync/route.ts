// The sync button, and it runs the connector.
//
// Not a second implementation of it — THE connector, the same
// `connectors/ason/sync.mjs` the cron runs, imported and called with a
// different pair of clients. That is the whole reason this file is an adapter
// rather than four hundred lines of import logic: the rules about which wage
// types are bases, how a period becomes an external id, and what makes a second
// sync a no-op are decisions that must not have two answers.
//
// The connector was already written against an interface without knowing it. It
// takes an `ason` with the GETs it needs and a `ledger` with four methods, and
// it never asks either of them where they get their credentials. So the CLI
// hands it a `LedgerClient` holding a long-lived key from `.env.local`, and
// this hands it an object that calls Ledger with the SIGNED-IN PERSON'S session
// key — which means a sync started from a screen is attributed to whoever
// pressed the button, and a person who may not write these books cannot press
// it, without either fact being this file's to enforce.
//
// TWO THINGS IT DOES, and they are separate on purpose:
//
//   REFRESH        who is on the payroll and what each of them is missing.
//                  Cheap, safe, and the thing a screen does often.
//   IMPORT A MONTH post the journal entry for one period. Rare, consequential,
//                  and never a side effect of the first — `employeesOnly` is
//                  the default here, and a period has to be named.

import { NextResponse } from "next/server";
import { callLedger, failure } from "@/lib/ledger/server";
import { asonConnection } from "@/lib/ason/server";
import { AsonClient } from "../../../../../connectors/ason/client.mjs";
import { sync } from "../../../../../connectors/ason/sync.mjs";
import type { ApiErrorBody } from "@/lib/ledger/types";

export const dynamic = "force-dynamic";

/** What `LedgerClient` throws, and what the connector reads off a refusal:
 *  `body.details.unmapped` is how it names the wage types Ledger did not
 *  recognise. An adapter that flattened this to a string would post the run and
 *  lose the diagnosis. */
class SessionLedgerError extends Error {
  readonly status: number;
  readonly body: ApiErrorBody;
  constructor(status: number, body: ApiErrorBody) {
    super(body.hint ? `${body.message} — ${body.hint}` : body.message);
    this.name = "LedgerError";
    this.status = status;
    this.body = body;
  }
}

/** Ledger, in the four methods the connector asks for. */
class SessionLedger {
  constructor(
    private readonly organizationId: string | undefined,
    private readonly entityId: string,
  ) {}

  private async request(
    method: string,
    path: string,
    body?: unknown,
    options: { idempotencyKey?: string } = {},
  ): Promise<unknown> {
    const result = await callLedger({
      organizationId: this.organizationId,
      path: `/v1/entities/${encodeURIComponent(this.entityId)}${path}`,
      method,
      body,
      idempotencyKey: options.idempotencyKey,
    });
    if (result.status >= 300) {
      const error = (result.body as { error?: ApiErrorBody } | null)?.error ?? {
        code: "unexpected",
        message: `The ledger answered HTTP ${result.status}.`,
      };
      throw new SessionLedgerError(result.status, error);
    }
    return result.body;
  }

  wageTypes() {
    return this.request("GET", "/payroll/wage-types");
  }

  upsertEmployee(employee: unknown) {
    return this.request("POST", "/payroll/employees", employee);
  }

  runs(query = "") {
    return this.request("GET", `/payroll/runs${query}`);
  }

  createRun(run: unknown, { idempotencyKey }: { idempotencyKey?: string } = {}) {
    return this.request("POST", "/payroll/runs", run, { idempotencyKey });
  }
}

type SyncRequest = {
  organizationId?: unknown;
  entityId?: unknown;
  period?: unknown;
  employeesOnly?: unknown;
  dryRun?: unknown;
};

export async function POST(request: Request) {
  let payload: SyncRequest;
  try {
    payload = (await request.json()) as SyncRequest;
  } catch {
    return json(failure("invalid_request", "Body must be JSON.", 400));
  }

  const entityId = typeof payload.entityId === "string" ? payload.entityId : "";
  if (!entityId) return json(failure("invalid_request", "`entityId` is required.", 400));

  const organizationId =
    typeof payload.organizationId === "string" ? payload.organizationId : undefined;

  // A period, or none. `"2026-01"` imports that month and nothing else; omitting
  // it with `employeesOnly: false` is the cron's behaviour — every period the
  // engine has computed that is not already in the books.
  const period = typeof payload.period === "string" ? payload.period : undefined;
  if (period !== undefined && !/^\d{4}-\d{2}$/.test(period)) {
    return json(
      failure("invalid_field", "`period` is a month, as YYYY-MM.", 400, { field: "period" }),
    );
  }
  const employeesOnly = payload.employeesOnly !== false && period === undefined;

  const resolved = await asonConnection(organizationId, entityId);
  if (!resolved.ok) return json(resolved.failure);
  const { connection } = resolved;

  const ason = new AsonClient({ token: connection.token, baseUrl: connection.baseUrl });
  const ledger = new SessionLedger(organizationId, entityId);

  const lines: string[] = [];
  try {
    const report = (await sync({
      ason,
      ledger,
      tenantId: connection.tenantId,
      payrollId: connection.payrollId,
      only: period ? [period] : undefined,
      employeesOnly,
      dryRun: payload.dryRun === true,
      log: (line: string) => lines.push(line),
    })) as Record<string, unknown>;
    return NextResponse.json({ ...report, log: lines }, { status: 200 });
  } catch (thrown) {
    // A throw here is the connector giving up before it posted anything — no
    // tenant, no payroll, Ason unreachable. A period that Ledger REFUSED does
    // not land here; it is on `report.failed` with the reason, because one
    // month failing is not the sync failing.
    return json(
      failure(
        "sync_failed",
        thrown instanceof Error ? thrown.message : "The payroll sync stopped.",
        502,
        { hint: "Nothing was posted for the period that failed.", details: { log: lines } },
      ),
    );
  }
}

function json({ status, body }: { status: number; body: unknown }) {
  return NextResponse.json(body, { status });
}
