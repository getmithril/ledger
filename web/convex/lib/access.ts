// Who may do what, in one place.
//
// Three roles, and the mapping from a role to Ledger's own scopes is the point
// of the table: a `viewer`'s membership is issued a key that Ledger itself will
// refuse a write with, so "read only" is enforced in the ledger and not by a
// hidden button in this app. Change a row here and the guarantee changes; there
// is nowhere else to look.

export type Role = "admin" | "member" | "viewer";

export const ROLE_META: Record<Role, { label: string; blurb: string; scopes: string[] }> = {
  admin: {
    label: "Admin",
    blurb: "Full access, and can invite or remove people.",
    // `admin` is needed to mint further keys, which is what inviting does.
    scopes: ["read", "write", "admin"],
  },
  member: {
    label: "Member",
    blurb: "Can read and record entries in the entities they're given.",
    scopes: ["read", "write"],
  },
  viewer: {
    label: "Viewer",
    blurb: "Read only — reports and records, no changes.",
    scopes: ["read"],
  },
};

export const ROLES: Role[] = ["admin", "member", "viewer"];

/**
 * Whether a membership may reach one entity.
 *
 * `undefined` means every entity in the organization, including ones created
 * after the membership was — the right default for whoever connected the
 * deployment. An EMPTY ARRAY is a different answer and means none: it is what
 * an admin gets by inviting somebody and then clearing every checkbox, and
 * collapsing the two (with `?.length ? … : true`) would turn that into full
 * access, which is the one mistake in this file that would not be visible.
 */
export function mayReachEntity(entityIds: string[] | undefined, entityId: string): boolean {
  return entityIds === undefined || entityIds.includes(entityId);
}
