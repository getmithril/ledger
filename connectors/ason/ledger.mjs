// The Ledger side of the connector — the same public HTTP API anybody else
// would integrate against.
//
// Deliberately not an import from `convex/`. The connector is a THIRD PARTY to
// the ledger: it holds its own key, it can run on another machine, on a cron,
// in someone else's infrastructure, and if it were coupled to the engine's
// internals none of that would be true. It also means this file is a working
// demonstration of what integrating with Ledger looks like.

export class LedgerError extends Error {
  constructor(status, path, body) {
    const error = body?.error;
    super(
      error
        ? `${error.code}: ${error.message}${error.hint ? ` — ${error.hint}` : ""}`
        : `Ledger answered ${status} for ${path}`,
    );
    this.name = "LedgerError";
    this.status = status;
    this.path = path;
    this.body = error ?? body;
  }
}

export class LedgerClient {
  constructor({ baseUrl, apiKey, entityId, fetch: fetchImpl = globalThis.fetch }) {
    if (!baseUrl) throw new Error("A Ledger base URL is required (its CONVEX_SITE_URL).");
    if (!apiKey) throw new Error("A Ledger API key is required.");
    if (!entityId) throw new Error("A Ledger entity id is required.");
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.apiKey = apiKey;
    this.entityId = entityId;
    this.fetch = fetchImpl;
  }

  async request(method, path, body, { idempotencyKey } = {}) {
    const headers = {
      Authorization: `Bearer ${this.apiKey}`,
      "Content-Type": "application/json",
    };
    // Every write this connector makes is a retry waiting to happen — a sync
    // that dies half way is the normal failure, not the exotic one.
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

    const response = await this.fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let json;
    try {
      json = text === "" ? null : JSON.parse(text);
    } catch {
      json = { raw: text };
    }
    if (!response.ok) throw new LedgerError(response.status, path, json);
    return json;
  }

  entity(path) {
    return `/v1/entities/${this.entityId}${path}`;
  }

  wageTypes() {
    return this.request("GET", this.entity("/payroll/wage-types"));
  }

  upsertEmployee(employee) {
    return this.request("POST", this.entity("/payroll/employees"), employee);
  }

  runs(query = "") {
    return this.request("GET", this.entity(`/payroll/runs${query}`));
  }

  createRun(run, { idempotencyKey } = {}) {
    return this.request("POST", this.entity("/payroll/runs"), run, { idempotencyKey });
  }
}
