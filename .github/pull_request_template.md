<!--
Thanks for the PR. Keep it to one concern, and see CONTRIBUTING.md if you
haven't already.
-->

## What this changes

<!-- One or two sentences. Link the issue if there is one. -->

## Accounting reasoning

<!--
Required if this touches posting, tax, FX, or a jurisdiction pack.
What debits what, and why? If it changes an existing posting, say what the
entry looked like before and what it looks like now.
Delete this section if the change is not accounting-related.
-->

## Checklist

- [ ] `npm run typecheck` passes
- [ ] `npm test` passes
- [ ] New behaviour has a test; accounting behaviour asserts on the **journal
      entry produced**, not on the document that produced it
- [ ] No country-specific logic outside `convex/jurisdictions/`
- [ ] No floats — amounts in minor units, rates in basis points
- [ ] New error paths carry a stable `code`, a `message`, a `hint`, and a `field`
- [ ] New endpoints are in `convex/api/routes.ts` and `convex/api/registry.ts`
- [ ] `npm run e2e` run against a dev deployment, if this touches posting
