/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as agent from "../agent.js";
import type * as api_discover from "../api/discover.js";
import type * as api_registry from "../api/registry.js";
import type * as api_routes from "../api/routes.js";
import type * as auth from "../auth.js";
import type * as crons from "../crons.js";
import type * as dispatch from "../dispatch.js";
import type * as http from "../http.js";
import type * as invitations from "../invitations.js";
import type * as jurisdictions_ch from "../jurisdictions/ch.js";
import type * as jurisdictions_index from "../jurisdictions/index.js";
import type * as jurisdictions_types from "../jurisdictions/types.js";
import type * as jurisdictions_us from "../jurisdictions/us.js";
import type * as lib_dates from "../lib/dates.js";
import type * as lib_errors from "../lib/errors.js";
import type * as lib_ids from "../lib/ids.js";
import type * as lib_money from "../lib/money.js";
import type * as lib_permissions from "../lib/permissions.js";
import type * as lib_request from "../lib/request.js";
import type * as lib_transcript from "../lib/transcript.js";
import type * as mcp from "../mcp.js";
import type * as migrations from "../migrations.js";
import type * as model_audit from "../model/audit.js";
import type * as model_context from "../model/context.js";
import type * as model_dimensions from "../model/dimensions.js";
import type * as model_fx from "../model/fx.js";
import type * as model_paginate from "../model/paginate.js";
import type * as model_posting from "../model/posting.js";
import type * as model_resolve from "../model/resolve.js";
import type * as model_serialize from "../model/serialize.js";
import type * as model_session from "../model/session.js";
import type * as model_units from "../model/units.js";
import type * as oauth from "../oauth.js";
import type * as ops_accounts from "../ops/accounts.js";
import type * as ops_bank from "../ops/bank.js";
import type * as ops_credentials from "../ops/credentials.js";
import type * as ops_creditNotes from "../ops/creditNotes.js";
import type * as ops_dimensions from "../ops/dimensions.js";
import type * as ops_documents from "../ops/documents.js";
import type * as ops_entities from "../ops/entities.js";
import type * as ops_expenses from "../ops/expenses.js";
import type * as ops_lines from "../ops/lines.js";
import type * as ops_misc from "../ops/misc.js";
import type * as ops_payments from "../ops/payments.js";
import type * as ops_reports from "../ops/reports.js";
import type * as ops_sessions from "../ops/sessions.js";
import type * as ops_status from "../ops/status.js";
import type * as ops_tax from "../ops/tax.js";
import type * as ops_threads from "../ops/threads.js";
import type * as ops_trade from "../ops/trade.js";
import type * as ops_types from "../ops/types.js";
import type * as organizations from "../organizations.js";
import type * as payroll_employees from "../payroll/employees.js";
import type * as payroll_index from "../payroll/index.js";
import type * as payroll_ops from "../payroll/ops.js";
import type * as payroll_routes from "../payroll/routes.js";
import type * as payroll_swissdec from "../payroll/swissdec.js";
import type * as users from "../users.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  agent: typeof agent;
  "api/discover": typeof api_discover;
  "api/registry": typeof api_registry;
  "api/routes": typeof api_routes;
  auth: typeof auth;
  crons: typeof crons;
  dispatch: typeof dispatch;
  http: typeof http;
  invitations: typeof invitations;
  "jurisdictions/ch": typeof jurisdictions_ch;
  "jurisdictions/index": typeof jurisdictions_index;
  "jurisdictions/types": typeof jurisdictions_types;
  "jurisdictions/us": typeof jurisdictions_us;
  "lib/dates": typeof lib_dates;
  "lib/errors": typeof lib_errors;
  "lib/ids": typeof lib_ids;
  "lib/money": typeof lib_money;
  "lib/permissions": typeof lib_permissions;
  "lib/request": typeof lib_request;
  "lib/transcript": typeof lib_transcript;
  mcp: typeof mcp;
  migrations: typeof migrations;
  "model/audit": typeof model_audit;
  "model/context": typeof model_context;
  "model/dimensions": typeof model_dimensions;
  "model/fx": typeof model_fx;
  "model/paginate": typeof model_paginate;
  "model/posting": typeof model_posting;
  "model/resolve": typeof model_resolve;
  "model/serialize": typeof model_serialize;
  "model/session": typeof model_session;
  "model/units": typeof model_units;
  oauth: typeof oauth;
  "ops/accounts": typeof ops_accounts;
  "ops/bank": typeof ops_bank;
  "ops/credentials": typeof ops_credentials;
  "ops/creditNotes": typeof ops_creditNotes;
  "ops/dimensions": typeof ops_dimensions;
  "ops/documents": typeof ops_documents;
  "ops/entities": typeof ops_entities;
  "ops/expenses": typeof ops_expenses;
  "ops/lines": typeof ops_lines;
  "ops/misc": typeof ops_misc;
  "ops/payments": typeof ops_payments;
  "ops/reports": typeof ops_reports;
  "ops/sessions": typeof ops_sessions;
  "ops/status": typeof ops_status;
  "ops/tax": typeof ops_tax;
  "ops/threads": typeof ops_threads;
  "ops/trade": typeof ops_trade;
  "ops/types": typeof ops_types;
  organizations: typeof organizations;
  "payroll/employees": typeof payroll_employees;
  "payroll/index": typeof payroll_index;
  "payroll/ops": typeof payroll_ops;
  "payroll/routes": typeof payroll_routes;
  "payroll/swissdec": typeof payroll_swissdec;
  users: typeof users;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  brain: import("@brain/convex/_generated/component.js").ComponentApi<"brain">;
};
