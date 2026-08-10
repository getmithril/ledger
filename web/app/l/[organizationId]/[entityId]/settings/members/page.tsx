"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api as convexApi } from "@ledger/_generated/api";
import { ORGANIZATION_ROLES, ROLE_META, type OrganizationRole } from "@ledger/lib/permissions";
import { useOrganization, useEntities, useEntityId } from "@/lib/ledger/client";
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
  const organization = useOrganization();
  const entityId = useEntityId();
  const { entities } = useEntities();
  const confirm = useConfirm();

  const members = useQuery(
    convexApi.organizations.members,
    organization ? { organizationId: organization.id } : "skip",
  );
  const invitations = useQuery(
    convexApi.invitations.listOpen,
    organization ? { organizationId: organization.id } : "skip",
  );
  const createInvite = useMutation(convexApi.invitations.create);
  const revokeInvite = useMutation(convexApi.invitations.revoke);
  const setAccess = useMutation(convexApi.organizations.setMemberAccess);
  const removeMember = useMutation(convexApi.invitations.removeMember);
  const me = useQuery(convexApi.users.me, {});

  const [role, setRole] = useState<OrganizationRole>("bookkeeper");
  const [email, setEmail] = useState("");
  // Shown once, because only its hash is stored. A code that could be re-read
  // from the list would be a list worth stealing.
  const [issued, setIssued] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;

  // Every member may read the roster — knowing who else keeps the books is not
  // privileged, and hiding it makes "who changed this" unanswerable from the
  // audit log. Changing it is what needs `members.manage`.
  const mayManage = organization?.capabilities.includes("members.manage") ?? false;
  const mayInvite = organization?.capabilities.includes("members.invite") ?? false;

  async function invite() {
    if (!organization) return;
    setError(null);
    setIssued(null);
    try {
      const created = await createInvite({ organizationId: organization.id, email, role });
      setIssued(created.code);
      setEmail("");
    } catch (thrown) {
      setError(errorMessage(thrown, "Couldn't create that invitation."));
    }
  }

  return (
    <Page
      title="People with access"
      icon={SECTION_ICONS.parties}
      description={organization?.name}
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
                  <Th width={100} />
                </>
              }
            >
              {members.map((member, i) => (
                <Tr key={member.userId} index={i}>
                  <Td>
                    {member.name ?? member.email ?? "Unknown"}
                    {me?._id === member.userId && <span className="ml-2 text-[var(--steel)]">(you)</span>}
                    {member.name && member.email && (
                      <span className="block subtle text-[12px]">{member.email}</span>
                    )}
                  </Td>
                  <Td muted>{ROLE_META[member.role].label}</Td>
                  <Td>
                    <EntityScope
                      current={member.entityIds ?? null}
                      entities={entities ?? []}
                      onChange={(next) =>
                        void setAccess({
                          organizationId: organization!.id,
                          userId: member.userId,
                          entityIds: next ?? undefined,
                        })
                      }
                    />
                  </Td>
                  <Td>
                    <span className="flex justify-end">
                      {mayManage && me?._id !== member.userId && (
                        <Button
                          variant="danger"
                          label={`Remove ${member.email ?? "member"}`}
                          onClick={async () => {
                            const ok = await confirm({
                              title: "Remove their access?",
                              body: `${member.email ?? "This person"} will lose access to ${organization?.name}, and every API key they hold there will be revoked.`,
                              confirmLabel: "Remove",
                              danger: true,
                            });
                            if (!ok) return;
                            try {
                              await removeMember({ organizationId: organization!.id, userId: member.userId });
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

        {mayInvite && (
        <section>
          <h2 className="eyebrow mb-2">Invite someone</h2>
          <div className="surface px-4 py-3.5 flex flex-wrap items-end gap-3">
            <label className="block">
              <span className="eyebrow">Email</span>
              <input
                type="email"
                className="mt-1.5"
                value={email}
                placeholder="them@example.com"
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            <label className="block">
              <span className="eyebrow">Role</span>
              <select
                className="mt-1.5"
                value={role}
                onChange={(e) => setRole(e.target.value as OrganizationRole)}
              >
                {ORGANIZATION_ROLES.filter((r) => r !== "owner").map((r) => (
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
              The address is binding: they have to sign in as it to accept.
            </p>
            {issued && (
              <div className="basis-full">
                <InviteLink code={issued} />
                <p className="subtle m-0 mt-1.5">
                  Copy it now — only a hash is stored, so this cannot be shown again.
                </p>
              </div>
            )}
          </div>
        </section>
        )}

        {mayInvite && (invitations?.length ?? 0) > 0 && (
          <section>
            <h2 className="eyebrow mb-2">Unused invitations</h2>
            <Table
              head={
                <>
                  <Th>Invited</Th>
                  <Th width={110}>Role</Th>
                  <Th width={160}>Expires</Th>
                  <Th width={100} />
                </>
              }
            >
              {(invitations ?? []).map((invitation, i) => (
                <Tr key={invitation.id} index={i}>
                  <Td>{invitation.email}</Td>
                  <Td muted>{ROLE_META[invitation.role].label}</Td>
                  <Td muted>{instant(new Date(invitation.expiresAt).toISOString())}</Td>
                  <Td>
                    <span className="flex justify-end">
                      <Button
                        variant="danger"
                        label="Revoke invitation"
                        onClick={() =>
                          void revokeInvite({
                            organizationId: organization!.id,
                            invitationId: invitation.id,
                          })
                        }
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
