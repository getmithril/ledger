// A `fetch` that answers from recorded Ason responses instead of the network.
//
// The fixtures in `fixtures/` are REAL — recorded from an Ason sandbox tenant
// with four employees and a computed January 2026, byte for byte as their API
// returned them. That is what makes them worth having: they carry the things
// nobody would have invented, and every one of those cost a design change.
//
//   117 wage types per employee, of which ~8 are amounts
//   AhvWage, AlvWage and UvgWage all equal to gross — bases, not figures
//   SVDays = 30, reported with valueType "Money"
//   NetWage 7 199.80 where gross minus deductions is 7 199.78
//   a QueryResult envelope whose `count` is 0 while `items` has four entries
//
// A hand-written mock would have had none of them, and the module would have
// been confidently wrong. So the offline test runs on these, and the same
// connector code runs against the live API with only the transport swapped.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));

/** URL path → fixture file. Query strings are ignored: a filter that narrows a
 *  result set on the server is not something a recording can reproduce, and the
 *  recorded set is the whole tenant anyway. */
const ROUTES = [
  [/^\/api\/tenants$/, "tenants.json"],
  [/^\/api\/tenants\/[^/]+\/payrolls$/, "payrolls.json"],
  [/^\/api\/tenants\/[^/]+\/employees$/, "employees.json"],
  [/^\/api\/tenants\/[^/]+\/divisions$/, "divisions.json"],
  [/^\/api\/tenants\/[^/]+\/payrolls\/[^/]+\/payrunperiods$/, "payrunperiods.json"],
  [/^\/api\/tenants\/[^/]+\/payrolls\/[^/]+\/wagetypemaster$/, "wagetypemaster.json"],
  [/^\/api\/tenants\/[^/]+\/payrolls\/[^/]+\/missingdata\/employees$/, "missingdata-employees.json"],
  [/^\/api\/tenants\/[^/]+\/payrollresults\/sets$/, "payrollresult-sets.json"],
];

/**
 * @param {object} [options]
 * @param {string} [options.dir]    Where the fixtures live.
 * @param {string} [options.token]  Required, so the offline test still exercises
 *                                  the auth header the real client sends — a
 *                                  connector that forgot it would pass here and
 *                                  401 in production.
 */
export function fixtureFetch({ dir = join(here, "fixtures"), token = "test-token" } = {}) {
  return async function fetchFromDisk(url, init = {}) {
    const { pathname } = new URL(url);

    const auth = init.headers?.Authorization ?? init.headers?.authorization;
    if (auth !== `Bearer ${token}`) {
      return response(401, { error: "unauthorized", sent: auth ?? null });
    }

    const match = ROUTES.find(([pattern]) => pattern.test(pathname));
    if (!match) return response(404, { error: `No fixture for ${pathname}` });

    return response(200, JSON.parse(readFileSync(join(dir, match[1]), "utf8")));
  };
}

function response(status, body) {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return text;
    },
  };
}
