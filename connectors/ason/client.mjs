// Ason's REST API, as much of it as a bookkeeping sync needs.
//
// Written against their published OpenAPI documents, which are public and
// unauthenticated even though the API behind them is not:
//
//   https://sandbox-api.asonpayroll.com/swagger/Integration/swagger.json
//   https://sandbox-api.asonpayroll.com/swagger/Regulation/swagger.json
//
// Every field name below comes from those schemas — `wageTypeNumber`,
// `periodStatus`, `EmployeeMissingDataRecord.cases` — rather than from a guess
// about what a payroll API probably calls things. The two documents are one
// service on one host and one bearer token; the split is theirs (Integration is
// the runtime plane, Regulation the configuration plane) and both live under
// `/api`, so it does not surface here.
//
// PARTLY PROVEN AGAINST THE REAL ASON, and it is worth being exact about which
// parts. `GET /api/tenants` and `missingdata/employees` have now been called
// against their live sandbox with a real token and answered as typed here. The
// rest — payrolls, wagetypemaster, employees, payrunperiods, payrollresults —
// has only ever run against the recorded fixtures, which were themselves taken
// from that sandbox. Read that as: the wire format is as documented and the
// auth handshake works, and a tenant configured differently is still unproven.
//
// Their spec is not always right about their API, so trust a call over a
// schema. Two found the hard way, both from the payroll screens rather than
// from here: `lookups/values` documents `lookupNames` as optional and answers
// 400 without it, and a date sent as `2026-07-29` is refused for not being UTC
// where `2026-07-29T00:00:00Z` is accepted.

const DEFAULT_BASE = "https://sandbox-api.asonpayroll.com";

export class AsonError extends Error {
  constructor(status, path, body) {
    super(`Ason answered ${status} for ${path}: ${typeof body === "string" ? body.slice(0, 300) : JSON.stringify(body).slice(0, 300)}`);
    this.name = "AsonError";
    this.status = status;
    this.path = path;
    this.body = body;
  }
}

export class AsonClient {
  /**
   * @param {object} options
   * @param {string} options.token   The bearer token, with or without the word
   *                                 "Bearer" on the front. Their Swagger UI asks
   *                                 you to type the VALUE as `Bearer <token>`,
   *                                 so half the tokens anybody copies out of
   *                                 that box already carry the prefix and the
   *                                 other half do not. Sending it twice is a 401
   *                                 that looks exactly like a wrong token, so it
   *                                 is normalized here rather than debugged
   *                                 later.
   * @param {string} [options.baseUrl]
   * @param {typeof fetch} [options.fetch]
   */
  constructor({ token, baseUrl = DEFAULT_BASE, fetch: fetchImpl = globalThis.fetch }) {
    if (!token) throw new Error("An Ason API token is required.");
    this.token = String(token).trim().replace(/^Bearer\s+/i, "");
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.fetch = fetchImpl;
  }

  async get(path, query = {}) {
    const search = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === "") continue;
      search.set(k, String(v));
    }
    const rendered = search.toString();
    const url = `${this.baseUrl}${path}${rendered ? `?${rendered}` : ""}`;

    const response = await this.fetch(url, {
      headers: { Authorization: `Bearer ${this.token}`, Accept: "application/json" },
    });
    const text = await response.text();
    let body;
    try {
      body = text === "" ? null : JSON.parse(text);
    } catch {
      body = text;
    }
    if (!response.ok) throw new AsonError(response.status, path, body);
    return body;
  }

  /**
   * Their list endpoints answer `{count, items}` (QueryResult*) and their
   * single-purpose ones answer a bare array. Both are unwrapped here so callers
   * never have to remember which is which — a distinction that is theirs to
   * make and nobody else's to carry around.
   */
  async list(path, query) {
    const body = await this.get(path, query);
    if (Array.isArray(body)) return body;
    return body?.items ?? [];
  }

  // ------------------------------------------------------------- discovery

  listTenants() {
    return this.list("/api/tenants");
  }

  listPayrolls(tenantId) {
    return this.list(`/api/tenants/${tenantId}/payrolls`);
  }

  // -------------------------------------------------------- configuration

  /** The wage types actually switched on for this payroll, which is the list
   *  worth mapping — the full regulation carries hundreds nobody uses. */
  wageTypeMaster(tenantId, payrollId) {
    return this.list(`/api/tenants/${tenantId}/payrolls/${payrollId}/wagetypemaster`);
  }

  // -------------------------------------------------------------- people

  listEmployees(tenantId) {
    return this.list(`/api/tenants/${tenantId}/employees`);
  }

  /** Why each person cannot be paid. The best endpoint in their API for a
   *  product like this: it is the work, per person, already assembled. */
  missingData(tenantId, payrollId) {
    return this.list(`/api/tenants/${tenantId}/payrolls/${payrollId}/missingdata/employees`);
  }

  // --------------------------------------------------------------- periods

  listPayrunPeriods(tenantId, payrollId) {
    return this.list(`/api/tenants/${tenantId}/payrolls/${payrollId}/payrunperiods`);
  }

  /**
   * Every employee's results for a period, WITH their wage type figures inline.
   *
   * `/payrollresults/sets` rather than `/payrollresults` followed by a
   * `/wagetypes` call per person: the set endpoint returns `wageTypeResults`
   * nested, so a hundred-employee month is one request instead of a hundred and
   * one. The filter is OData, which is what their `filter` parameter documents
   * itself as.
   */
  payrollResultSets(tenantId, { periodStart, periodEnd, payrollId } = {}) {
    const clauses = [];
    if (payrollId) clauses.push(`payrollId eq '${payrollId}'`);
    if (periodStart) clauses.push(`periodStart ge ${periodStart}`);
    if (periodEnd) clauses.push(`periodEnd le ${periodEnd}`);
    return this.list(`/api/tenants/${tenantId}/payrollresults/sets`, {
      filter: clauses.length > 0 ? clauses.join(" and ") : undefined,
      top: 5000,
    });
  }
}
