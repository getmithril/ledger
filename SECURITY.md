# Security Policy

## Reporting a vulnerability

**Do not open a public issue.**

Report privately via GitHub's [Report a
vulnerability](https://github.com/getmithril/ledger/security/advisories/new) button on
the Security tab, or email **maxmartinezruts@gmail.com**.

Please include the request and response that demonstrate the issue, the
deployment you saw it on, and the impact as you understand it. A proof of
concept against your own dev deployment is ideal — please do not test against
someone else's data.

You can expect an acknowledgement within 3 business days and an assessment
within 10. We will tell you when a fix ships and credit you in the advisory
unless you would rather stay anonymous.

## Scope

Ledger stores financial records, so the issues that matter most are:

- **Cross-tenant access** — any path where an API key reaches an entity or
  organization it does not own. Every index in `convex/schema.ts` leads with
  `entityId` for this reason; a query that does not scope by it is a finding.
- **Authentication** — API key generation, hashing, or comparison weaknesses
  (`convex/lib/ids.ts`).
- **Ledger integrity** — any way to post an unbalanced entry, mutate a posted
  entry, or produce a trial balance that does not net to zero.
- **Idempotency** — any way to make a retried `Idempotency-Key` book twice.
- **Audit trail** — any way to write without leaving an audit row, or to alter
  one.

## Out of scope

- Vulnerabilities in Convex itself — report those to
  [Convex](https://convex.dev/security).
- Findings that require an attacker to already hold a valid API key for the
  affected organization.
- Rate limiting and denial of service against a self-hosted deployment.
- Missing hardening headers on `/v1` responses that carry no browser-rendered
  content.

## Supported versions

Ledger is pre-1.0. Only `main` receives security fixes.

## Operating your own deployment

If you self-host, note that:

- API keys are shown **once**, at creation. They are stored hashed; a lost key
  must be rotated, not recovered.
- `.env.local` holds deployment credentials and is gitignored. Do not commit it.
- Nothing in Ledger is deleted, by design. Records you would be obliged to erase
  on request must be handled at the deployment level, not by calling the API.
