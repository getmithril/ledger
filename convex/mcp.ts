// The MCP server. One tool.
//
// DELIBERATELY NOT THE WHOLE API. Ledger publishes over a hundred endpoints,
// and a tool per endpoint is a tool list most clients handle badly and a model
// has to read before it can do anything. So this exposes one tool, and what it
// returns is a credential: the agent then drives the REST API it can discover
// for itself at `/v1/discover`, which is written for exactly that reader.
//
// WHAT IT HANDS OVER, and the honest cost. The credential reaches the model,
// which means it reaches transcripts and logs, and calls made with it are
// attributed to the person but not visible as tool calls to whoever is watching
// the session. That is the trade this shape makes in exchange for not needing a
// tool per endpoint. It is bounded three ways rather than left open:
//
//   - The key is minted fresh and lives fifteen minutes, not the hour the
//     session's own token lives. What leaks is worth little by the time anyone
//     reads it.
//   - It is never the session's own token. The token the MCP client holds stays
//     in the client; the model only ever sees a derived, shorter-lived one.
//   - It carries the person's own permissions and nothing more, resolved live
//     on every call. Demote them and the key follows within the minute.
//
// The tool is deliberately explicit about all of that in its description,
// because a model that knows a credential is short-lived handles the expiry
// correctly instead of treating a 401 as a permissions problem.

import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { hashApiKey, keyPrefix, newApiKey, newId } from "./lib/ids";
import { capabilitiesForKey, CAPABILITY_META, type Capability } from "./lib/permissions";
import type { Id } from "./_generated/dataModel";

/** Fifteen minutes. Long enough for a bookkeeping task to run without a
 *  refresh; short enough that a key scraped out of a transcript is usually
 *  already dead. Agents are told to call the tool again rather than to hold
 *  one — see the tool description. */
const AGENT_KEY_SECONDS = 15 * 60;

export const mintAgentKey = internalMutation({
  args: {
    organizationId: v.string(),
    userId: v.string(),
    scopes: v.array(v.string()),
    clientName: v.string(),
  },
  handler: async (ctx, args) => {
    const organizationId = args.organizationId as Id<"organizations">;
    const userId = args.userId as Id<"users">;

    const organization = await ctx.db.get(organizationId);
    if (!organization) return null;

    // Read live rather than trusted from the session: the point of a key that
    // is a person is that their permissions are asked for again every time.
    const member = await ctx.db
      .query("members")
      .withIndex("by_organization_user", (q) =>
        q.eq("organizationId", organizationId).eq("userId", userId),
      )
      .unique();
    if (!member) return null;

    const key = newApiKey("live");
    const expiresAt = Date.now() + AGENT_KEY_SECONDS * 1000;
    await ctx.db.insert("apiKeys", {
      publicId: newId("apiKey"),
      organizationId,
      userId,
      name: `${args.clientName} (agent)`,
      keyHash: await hashApiKey(key),
      prefix: keyPrefix(key),
      scopes: args.scopes,
      createdAt: Date.now(),
      expiresAt,
    });

    const capabilities = [...capabilitiesForKey(member.role, args.scopes, organization.rolePermissions)];

    await ctx.db.insert("auditLog", {
      publicId: newId("audit"),
      organizationId,
      at: Date.now(),
      actor: `user ${userId}`,
      action: "api_key.create",
      resourceType: "api_key",
      summary: `Issued a ${AGENT_KEY_SECONDS / 60}-minute key to ${args.clientName}.`,
    });

    return {
      apiKey: key,
      expiresAt,
      expiresInSeconds: AGENT_KEY_SECONDS,
      organization: { id: organization.publicId, name: organization.name },
      role: member.role,
      scopes: args.scopes,
      capabilities,
      // Named, because "you may not do that" is a better answer before the call
      // than after it, and the model is about to decide what to attempt.
      capabilityLabels: capabilities.map((c) => CAPABILITY_META[c as Capability]?.label ?? c),
      entityIds: member.entityIds ?? null,
    };
  },
});

// ------------------------------------------------------------ the protocol

/** The one tool. */
export const TOOL = {
  name: "get_ledger_access",
  title: "Get Ledger access",
  description:
    "Returns a short-lived API key for Ledger's REST API, plus the base URL and what this key may " +
    "do. Call this FIRST, then drive the API directly with `Authorization: Bearer <api_key>`.\n\n" +
    "GET {base_url}/v1/discover lists every endpoint with its parameters — read it once and you " +
    "have the whole surface. There is no other tool on this server; bookkeeping happens over HTTP.\n\n" +
    "The key expires in 15 minutes. When a call answers 401 with `expired_api_key`, call this tool " +
    "again for a new one rather than treating it as a permissions problem. The key carries the " +
    "permissions of the person who authorized this connection and nothing more, resolved fresh on " +
    "every request — so what it can do may change mid-session if their access does.\n\n" +
    "Amounts are integers in the currency's minor units (1 234.56 USD is 123456). Tax rates are " +
    "parts per million (8.1% is 81000). Dates are YYYY-MM-DD.",
  inputSchema: {
    type: "object",
    properties: {
      scopes: {
        type: "array",
        items: { type: "string", enum: ["read", "write", "admin"] },
        description:
          "What the key should be able to do, defaulting to read and write. Never widens what the " +
          "authorizing person holds — it is a ceiling, not a grant.",
      },
    },
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
} as const;

export const PROTOCOL_VERSION = "2025-06-18";

export const SERVER_INFO = { name: "ledger", version: "0.1.0" } as const;

export const INSTRUCTIONS =
  "Ledger is double-entry bookkeeping as an API. This server hands you a short-lived key; " +
  "everything else happens over the REST API at the base URL it returns. Start with " +
  "`get_ledger_access`, then GET /v1/discover.";
