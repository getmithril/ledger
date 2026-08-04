"use client";

import { useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api as convexApi } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { ROLES, ROLE_META, type Role } from "@/convex/lib/access";
import { useConnection, useEntities, useEntityId } from "@/lib/ledger/client";
import { href, joinHref } from "@/lib/ledger/paths";
import { humanize, instant } from "@/lib/ledger/format";
import { errorMessage } from "@/lib/ledger/errors";
import { SOLO } from "@/lib/ledger/mode";
import { Button, Chip, Empty, Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Table, TableSkeleton, Td, Th, Tr } from "@/components/ledger/Table";
import { BackLink } from "@/components/ledger/DocumentDetail";
import { useConfirm } from "@/components/shell/Confirm";

/**
 * Who can see these books.
 *
 * THIS IS THE PAGE WHERE THE USER↔ENTITY LINK LIVES, and it is worth being
 * precise about what it does. Ledger's API keys are organization-scoped by
 * design — there is no per-entity key to mint — so the entity allowlist is
 * enforced by this app's proxy (`convex/ledger.ts`), which refuses a request
 * whose path names an entity outside it. The ROLE, by contrast, is enforced by
 * Ledger itself: each member holds a key issued at their role's scopes, so a
 * viewer's key is one Ledger will not accept a write with.
 *
 * Invitations are codes rather than emails so that adding a colleague needs no
 * mail provider — see `convex/invites.ts`.
 */
export default function MembersPage() {
  // Solo mode has no memberships and no Convex deployment to ask about them.
  // The route is unreachable from the UI, so this is only for a pasted URL.
  if (SOLO) {
    return (
      <Page title="People" icon={SECTION_ICONS.parties}>
        <Empty
          title="No accounts in this mode"
          hint="This deployment runs in solo mode: one ledger, one person, configured in the environment. Run with accounts to invite people."
        />
      </Page>
    );
  }
  return <Members />;
}

function Members() {
  const connection = useConnection();
  const entityId = useEntityId();
  const { entities } = useEntities();
  const confirm = useConfirm();

  const members = useQuery(
    convexApi.connections.members,
    connection ? { connectionId: connection._id } : "skip",
  );
  const invitations = useQuery(
    convexApi.invites.listOpen,
    connection ? { connectionId: connection._id } : "skip",
  );
  const createInvite = useMutation(convexApi.invites.create);
  const revokeInvite = useMutation(convexApi.invites.revoke);
  const setEntities = useMutation(convexApi.members.setEntities);
  const removeMember = useAction(convexApi.members.remove);

  const [role, setRole] = useState<Role>("member");
  const [error, setError] = useState<string | null>(null);

  const scope = connection && entityId ? { connectionId: connection._id, entityId } : null;

  // `members` returns null for anyone who is not an admin of this connection —
  // the list of who can see a firm's books is itself something only an admin
  // should read. Distinguished from `undefined`, which is "still loading".
  if (members === null) {
    return (
      <Page title="People" icon={SECTION_ICONS.parties}>
        <Empty title="Not yours to see" hint="Only an admin of this ledger can manage access." />
      </Page>
    );
  }

  async function invite() {
    if (!connection) return;
    setError(null);
    try {
      await createInvite({ connectionId: connection._id, role });
    } catch (thrown) {
      setError(errorMessage(thrown, "Couldn't create that invitation."));
    }
  }

  return (
    <Page
      title="People with access"
      icon={SECTION_ICONS.parties}
      description={connection?.name}
      width="full"
    >
      {scope && <BackLink href={href(scope, "/settings")}>Settings</BackLink>}

      <div className="flex flex-col gap-6">
        <section>
          <h2 className="eyebrow mb-2">Members</h2>
          {members === undefined ? (
            <TableSkeleton cols={4} rows={3} />
          ) : (
            <Table
              head={
                <>
                  <Th>Person</Th>
                  <Th width={110}>Role</Th>
                  <Th>Entities</Th>
                  <Th width={160}>Joined</Th>
                  <Th width={100} />
                </>
              }
            >
              {members.map((member, i) => (
                <Tr key={member._id} index={i}>
                  <Td>
                    {member.name ?? member.email ?? "Unknown"}
                    {member.isSelf && <span className="ml-2 text-[var(--steel)]">(you)</span>}
                    {member.name && member.email && (
                      <span className="block subtle text-[12px]">{member.email}</span>
                    )}
                  </Td>
                  <Td muted>{ROLE_META[member.role as Role].label}</Td>
                  <Td>
                    <EntityScope
                      current={member.entityIds}
                      entities={entities ?? []}
                      onChange={(next) =>
                        void setEntities({ membershipId: member._id, entityIds: next })
                      }
                    />
                  </Td>
                  <Td muted>{instant(new Date(member.createdAt).toISOString())}</Td>
                  <Td>
                    <span className="flex justify-end">
                      {!member.isSelf && (
                        <Button
                          variant="danger"
                          label={`Remove ${member.email ?? "member"}`}
                          onClick={async () => {
                            const ok = await confirm({
                              title: "Remove their access?",
                              body: `${member.email ?? "This person"} will lose access to ${connection?.name}, and the API key this app issued them will be revoked.`,
                              confirmLabel: "Remove",
                              danger: true,
                            });
                            if (!ok) return;
                            try {
                              await removeMember({ membershipId: member._id });
                            } catch (thrown) {
                              setError(errorMessage(thrown, "Couldn't remove them."));
                            }
                          }}
                        >
                          Remove
                        </Button>
                      )}
                    </span>
                  </Td>
                </Tr>
              ))}
            </Table>
          )}
        </section>

        <section>
          <h2 className="eyebrow mb-2">Invite someone</h2>
          <div className="surface px-4 py-3.5 flex flex-wrap items-end gap-3">
            <label className="block">
              <span className="eyebrow">Role</span>
              <select
                className="mt-1.5"
                value={role}
                onChange={(e) => setRole(e.target.value as Role)}
              >
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_META[r].label} — {ROLE_META[r].blurb}
                  </option>
                ))}
              </select>
            </label>
            <Button variant="primary" onClick={invite} label="Create invitation link">
              Create link
            </Button>
            <p className="subtle m-0 basis-full">
              You&rsquo;ll get a single-use link to send them yourself — no email is sent from here.
              They pick which entities after you invite them.
            </p>
          </div>
        </section>

        {(invitations?.length ?? 0) > 0 && (
          <section>
            <h2 className="eyebrow mb-2">Unused invitations</h2>
            <Table
              head={
                <>
                  <Th>Link</Th>
                  <Th width={110}>Role</Th>
                  <Th width={160}>Expires</Th>
                  <Th width={100} />
                </>
              }
            >
              {(invitations ?? []).map((invitation, i) => (
                <Tr key={invitation._id} index={i}>
                  <Td>
                    <InviteLink code={invitation.code} />
                  </Td>
                  <Td muted>{ROLE_META[invitation.role as Role].label}</Td>
                  <Td muted>{instant(new Date(invitation.expiresAt).toISOString())}</Td>
                  <Td>
                    <span className="flex justify-end">
                      <Button
                        variant="danger"
                        label="Revoke invitation"
                        onClick={() => void revokeInvite({ inviteId: invitation._id })}
                      >
                        Revoke
                      </Button>
                    </span>
                  </Td>
                </Tr>
              ))}
            </Table>
          </section>
        )}

        {error && (
          <p role="alert" className="m-0 text-[13px] text-[var(--red)]">
            {error}
          </p>
        )}
      </div>
    </Page>
  );
}

/**
 * Which entities one member may open.
 *
 * `null` means every entity in the organization, INCLUDING ones created later,
 * and it is a genuinely different answer from listing them all — a firm that
 * takes on a new client should not have to revisit this screen. An empty
 * selection is also a real answer and means none, which is how an admin
 * suspends somebody without removing them.
 */
function EntityScope({
  current,
  entities,
  onChange,
}: {
  current: string[] | null;
  entities: { id: string; name: string }[];
  onChange: (next: string[] | null) => void;
}) {
  const [open, setOpen] = useState(false);

  if (!open) {
    return (
      <span className="flex items-center gap-2 flex-wrap">
        {current === null ? (
          <Chip tone="accent">All entities</Chip>
        ) : current.length === 0 ? (
          <Chip tone="warn">None</Chip>
        ) : (
          current.map((id) => (
            <Chip key={id}>{entities.find((e) => e.id === id)?.name ?? id}</Chip>
          ))
        )}
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="link text-[12px] font-medium underline underline-offset-2 bg-transparent border-none p-0 cursor-pointer"
        >
          Change
        </button>
      </span>
    );
  }

  return (
    <div className="flex flex-col gap-1.5 py-1">
      <label className="flex items-center gap-2 text-[12.5px]">
        <input
          type="checkbox"
          checked={current === null}
          onChange={(e) => onChange(e.target.checked ? null : [])}
        />
        Every entity, including new ones
      </label>
      {current !== null &&
        entities.map((entity) => (
          <label key={entity.id} className="flex items-center gap-2 text-[12.5px]">
            <input
              type="checkbox"
              checked={current.includes(entity.id)}
              onChange={(e) =>
                onChange(
                  e.target.checked
                    ? [...current, entity.id]
                    : current.filter((id) => id !== entity.id),
                )
              }
            />
            {entity.name}
          </label>
        ))}
      <button
        type="button"
        onClick={() => setOpen(false)}
        className="link text-[12px] font-medium underline underline-offset-2 bg-transparent border-none p-0 cursor-pointer self-start mt-1"
      >
        Done
      </button>
    </div>
  );
}

/** The link to send. Built in the browser from `window.location.origin`, so it
 *  is right whatever host this deployment answers on — a self-hoster's domain,
 *  a preview URL, localhost — without a configured base URL to get wrong. */
function InviteLink({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const url = typeof window === "undefined" ? joinHref(code) : `${window.location.origin}${joinHref(code)}`;
  return (
    <span className="flex items-center gap-2 min-w-0">
      <code className="text-[11.5px] truncate">{url}</code>
      <Button
        label="Copy invitation link"
        onClick={async () => {
          await navigator.clipboard.writeText(url);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? "Copied" : "Copy"}
      </Button>
    </span>
  );
}
