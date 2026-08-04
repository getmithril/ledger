// Audit trail.
//
// Every mutation records what it did. This is not optional bookkeeping hygiene
// — an agent-driven ledger has no human who remembers making a change, so the
// log is the only account of why the books look the way they do. It is written
// inside the same transaction as the change, so a rolled-back mutation (a
// failed post, a dry run) leaves no entry claiming otherwise.

import type { Id } from "../_generated/dataModel";
import { newId } from "../lib/ids";
import type { WriteCtx } from "./context";

export async function audit(
  ctx: WriteCtx,
  input: {
    entityId?: Id<"entities">;
    action: string;
    resourceType: string;
    resourceId?: string;
    summary: string;
    metadata?: Record<string, string>;
  },
): Promise<void> {
  await ctx.db.insert("auditLog", {
    publicId: newId("audit"),
    organizationId: ctx.auth.organizationId,
    entityId: input.entityId,
    at: ctx.now,
    actor: ctx.actor,
    action: input.action,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    summary: input.summary,
    metadata: input.metadata,
  });
}
