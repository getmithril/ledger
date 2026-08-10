// Who may do what.
//
// TWO ORTHOGONAL AXES, and conflating them is the mistake this file exists to
// prevent:
//
//   1. ORGANIZATION ROLE — the customer's own hierarchy over their books.
//      Owner / admin / bookkeeper / viewer. This decides what someone may do
//      with entities, documents, periods, credentials and other people.
//
//   2. PLATFORM ROLE — whether the person works for *us*. It grants operational
//      visibility and nothing a customer would ever want. An organization's
//      admin is the customer's admin; they must not see our infrastructure, and
//      no amount of seniority over one set of books should grant it.
//
// Roles are not hard-coded behaviour. "May a bookkeeper close a period" is a
// question about how a firm divides its work, not about this product, so a role
// maps to a CAPABILITY SET the organization can edit and the code checks
// capabilities — never `role === "admin"`.
//
// THIS IS NOT THE SCOPE SYSTEM, and the two must not be merged. An API key's
// `read`/`write`/`admin` scope narrows what THAT KEY may do with its holder's
// permissions; capabilities are what the holder has at all. A bookkeeper's key
// minted at `read` can only read — but an admin's key minted at `admin` still
// cannot do something the admin's role does not carry. The scope is a ceiling
// the caller chooses; the capability set is the floor the organization sets.
//
// Pure, and deliberately so: the API enforces it, the UI greys out what a role
// cannot reach, and the consent screen for an OAuth grant describes it. Three
// readers that must reach the same verdict.

export const ORGANIZATION_ROLES = ["owner", "admin", "bookkeeper", "viewer"] as const;
export type OrganizationRole = (typeof ORGANIZATION_ROLES)[number];

export const ROLE_META: Record<OrganizationRole, { label: string; blurb: string }> = {
  owner: {
    label: "Owner",
    blurb: "Everything, always. Cannot be restricted, and an organization must keep at least one.",
  },
  admin: {
    label: "Admin",
    blurb: "Runs the organization: people, keys, credentials, which books exist.",
  },
  bookkeeper: {
    label: "Bookkeeper",
    blurb: "Keeps the books: raises documents, posts entries, closes periods, files returns.",
  },
  viewer: {
    label: "Viewer",
    blurb: "Reads the books and the reports. Changes nothing.",
  },
};

export const CAPABILITIES = [
  "books.read",
  "books.write",
  "periods.close",
  "tax.file",
  "entities.create",
  "entities.manage",
  "credentials.manage",
  "members.invite",
  "members.manage",
  "keys.manage",
  "organization.settings",
] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const CAPABILITY_META: Record<Capability, { label: string; hint: string }> = {
  "books.read": {
    label: "Read the books",
    hint: "Open documents, journal entries and reports for the entities this person can reach.",
  },
  "books.write": {
    label: "Keep the books",
    hint:
      "Raise invoices and bills, record payments, post journal entries, reconcile bank accounts. " +
      "Nothing here deletes: a mistake is corrected by a reversing entry that stays on the record.",
  },
  "periods.close": {
    label: "Close and reopen periods",
    hint:
      "Seal a month or a quarter so nothing further can be posted into it — and unseal one. Reopening " +
      "a closed period changes numbers somebody may already have filed or reported, which is why it " +
      "sits with closing rather than with ordinary bookkeeping.",
  },
  "tax.file": {
    label: "File tax returns",
    hint:
      "Mark a VAT or sales-tax return as filed. It is a statement to an authority about a period, so it " +
      "is separated from computing the return, which anyone who can read the books may do.",
  },
  "entities.create": {
    label: "Open new books",
    hint: "Create a set of books for another company, seeded with its jurisdiction's chart of accounts.",
  },
  "entities.manage": {
    label: "Configure books",
    hint:
      "Rename an entity, archive it, and change the chart of accounts, tax codes and dimensions behind it. " +
      "Editing an account that already has postings changes how past entries read.",
  },
  "credentials.manage": {
    label: "Manage connected accounts",
    hint:
      "Store and replace the tokens this organization holds for other people's systems, and read one back " +
      "out. Whoever holds this can act as the client against their own accounting system, so keep it with " +
      "the people who own that relationship.",
  },
  "members.invite": { label: "Invite people", hint: "Send an invitation to join this organization." },
  "members.manage": {
    label: "Manage people",
    hint: "Change roles, restrict who reaches which books, and remove people.",
  },
  "keys.manage": {
    label: "Manage the organization's API keys",
    hint:
      "See and revoke every key in the organization, not only your own. Minting a key for YOURSELF needs " +
      "nothing — a key cannot exceed what its holder already has, and gating that would mean a bookkeeper " +
      "could never point an agent at the books they were hired to keep.",
  },
  "organization.settings": {
    label: "Organization settings",
    hint: "Name, defaults, and the role permissions on this page.",
  },
};

// Capabilities an admin must never be able to hand to a lower role, because
// doing so is indistinguishable from making that role an admin — and would let
// a bookkeeper quietly grant themselves the rest.
export const RESTRICTED_TO_ADMIN: Capability[] = [
  "members.manage",
  "organization.settings",
  // Escalation wearing a mundane name. Minting a key is minting an actor, and a
  // key minted at `admin` scope by someone who should not have had the button
  // is indistinguishable afterwards from an admin who meant it.
  "keys.manage",
  // Same shape. Replacing a stored token points every agent in the organization
  // at a different account without changing a single entry, and the audit log
  // would read as ordinary work. If a firm wants its bookkeepers installing the
  // tokens for accounts they own, that is a conversation about making them
  // admins — not an override that quietly redefines "bookkeeper".
  "credentials.manage",
];

/**
 * The out-of-the-box grants.
 *
 * Deliberately NOT generous at the bottom, which is where this departs from the
 * file-system products this model is otherwise borrowed from. There, the worst
 * case of a too-wide default is a document somebody has to restore from history.
 * Here it is a posted journal entry: it cannot be deleted, only reversed, and
 * the reversal is permanently on the record. So `viewer` is a real floor — it
 * reads and nothing else — and writing is a decision somebody makes about a
 * person rather than the default they arrive with.
 *
 * `bookkeeper` is the working tier and holds everything the day's work needs,
 * including closing periods and filing returns. Those two are separable for a
 * firm that wants a second pair of eyes before a period is sealed, which is why
 * they are capabilities rather than baked into the role.
 */
export const DEFAULT_PERMISSIONS: Record<OrganizationRole, Capability[]> = {
  owner: [...CAPABILITIES],
  admin: [...CAPABILITIES],
  bookkeeper: [
    "books.read",
    "books.write",
    "periods.close",
    "tax.file",
    "entities.create",
    "entities.manage",
  ],
  viewer: ["books.read"],
};

export type PermissionOverrides = Partial<Record<OrganizationRole, string[]>>;

/**
 * What a role may actually do, given the organization's overrides.
 *
 * Three invariants, each of which is a way a permission system gets someone
 * locked out or quietly escalated:
 *   - OWNER always holds everything. An owner who can edit themselves into
 *     powerlessness leaves an organization nobody can administer.
 *   - ADMIN always holds everything. "Admin" that can be trimmed is just a
 *     confusingly-named bookkeeper, and the trimming is what strands an
 *     organization whose only owner has left.
 *   - Restricted capabilities never reach bookkeeper or viewer, whatever the
 *     override says — otherwise granting `members.manage` to viewers is a
 *     one-click path to everyone being an admin.
 *
 * An override naming a capability this build does not have simply loses it,
 * which is what makes REMOVING a capability safe. Adding one is the dangerous
 * direction: every route that should be gated on it must be gated in the same
 * release, or the capability exists in the UI and nowhere else.
 */
export function permissionsFor(
  role: OrganizationRole,
  overrides?: PermissionOverrides | null,
): Set<Capability> {
  if (role === "owner" || role === "admin") return new Set(CAPABILITIES);
  const raw = overrides?.[role] ?? DEFAULT_PERMISSIONS[role];
  const allowed = new Set<Capability>();
  for (const c of raw) {
    if (!(CAPABILITIES as readonly string[]).includes(c)) continue;
    const capability = c as Capability;
    if (RESTRICTED_TO_ADMIN.includes(capability)) continue;
    allowed.add(capability);
  }
  return allowed;
}

export const can = (
  role: OrganizationRole,
  capability: Capability,
  overrides?: PermissionOverrides | null,
): boolean => permissionsFor(role, overrides).has(capability);

/** Roles an actor may assign. Nobody can create an owner but an owner, and
 *  nobody can grant a role above their own — the two rules that stop a
 *  privilege ladder. */
export function assignableRoles(actor: OrganizationRole): OrganizationRole[] {
  if (actor === "owner") return [...ORGANIZATION_ROLES];
  if (actor === "admin") return ["admin", "bookkeeper", "viewer"];
  return [];
}

// ---- the scope ceiling -----------------------------------------------------

/**
 * The capabilities a KEY carries: its holder's, narrowed by the scope the key
 * was minted at.
 *
 * A key never widens anybody. A bookkeeper's key minted at `admin` scope holds
 * a bookkeeper's capabilities, because the scope is a ceiling and not a grant —
 * which is the whole reason a compromised minting endpoint cannot manufacture
 * an admin.
 */
export function capabilitiesForKey(
  role: OrganizationRole,
  scopes: readonly string[],
  overrides?: PermissionOverrides | null,
): Set<Capability> {
  const held = permissionsFor(role, overrides);
  if (scopes.includes("admin")) return held;

  const ceiling = new Set<Capability>(["books.read"]);
  if (scopes.includes("write")) {
    for (const c of ["books.write", "periods.close", "tax.file", "entities.create", "entities.manage"] as const) {
      ceiling.add(c);
    }
  }
  return new Set([...held].filter((c) => ceiling.has(c)));
}

// ---- entity access ---------------------------------------------------------

/**
 * Which books a person may reach.
 *
 * The organization is the boundary and stays the default: a member sees every
 * entity in it. `entityIds` on the member row is the ONLY thing finer, and it
 * exists because a firm keeping books for forty companies has bookkeepers who
 * should see four of them.
 *
 * `undefined` means every entity, now and in future — the right default for the
 * person whose organization it is, and a decision somebody has to make for
 * anyone else. An EMPTY ARRAY is not the same thing and means no entity at all;
 * they are distinguished here rather than collapsed, because collapsing them
 * turns "I have not decided yet" into "everything" at exactly the moment
 * somebody is being onboarded.
 *
 * OWNER AND ADMIN ALWAYS REACH EVERYTHING, and that is honesty rather than a
 * limitation: they hold `members.manage`, so they can widen their own row and
 * then read the books. A UI that pretended otherwise would show a lock whose key
 * is one click away.
 */
export function mayReachEntity(
  role: OrganizationRole,
  entityIds: readonly string[] | undefined | null,
  entityId: string,
): boolean {
  if (role === "owner" || role === "admin") return true;
  if (entityIds === undefined || entityIds === null) return true;
  return entityIds.includes(entityId);
}

// ---- platform role ---------------------------------------------------------

/** Our own staff. Grants operational visibility and deliberately not a
 *  super-user over anybody's books. */
export type PlatformRole = "operator";

/**
 * Is this email one of ours?
 *
 * Seeded from an env allowlist rather than only a stored flag, because a flag
 * alone has no bootstrap: the first operator would need an operator to grant it.
 * The allowlist answers that, and a stored field then covers anyone added later
 * without a redeploy.
 */
export function isAllowlistedOperator(
  email: string | null | undefined,
  allowlist: string | undefined,
): boolean {
  if (!email || !allowlist) return false;
  const wanted = email.trim().toLowerCase();
  return allowlist
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
    .some((entry) =>
      // A bare domain entry ("@example.com") covers everyone on it; anything
      // else must match the address exactly.
      entry.startsWith("@") ? wanted.endsWith(entry) : entry === wanted,
    );
}
