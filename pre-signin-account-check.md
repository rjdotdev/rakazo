## What
Before a bot signs in to or signs up on a site for the first time, it now checks whether a login for that site is already saved. If one is, it asks the user whether to use that account or create a new one.

## Why
Bots sometimes created a duplicate account on a site where the user already had one. The order stays the same as before: a login saved in the vault first, then a connected password manager, then the secure form. The bot sees which logins are saved, never their values.

## Changes
- `list_secrets` takes an optional `site`. With it, the tool lists only usable saved logins whose origin or "also on" sites match that HTTPS origin, the site's own logins first. It returns no secret values, and calling it without `site` behaves as before.
- Site normalization reuses the existing `otherSiteOrigin` helper, and the existing row filter and formatter are shared with the plain listing.
- `list_secrets` refreshes connected password managers before it looks up logins, the same way `request_secret` already does.
- Adds one static sentence to the run instructions, shown only when `list_secrets` is offered: check for a saved login before a first sign-in or sign-up, and ask whether to use it or sign up when that isn't clear. Nothing per-run was added to the cached prefix.
- The eval harness can seed saved logins. Adds four `sign-in-accounts` tool-choice cases, graded by an LLM judge with a versioned rubric (fixture `tool-choice-v10`, judge `tool-choice-meaning-v6`).

## Risk
Low. The new argument is optional, and the prompt change is one gated sentence. No schema or UI changes.

## Tested
- Unit test: `findSiteLogins` and `list_secrets({ site })` match by origin and "also on", and never leak values.
- Updated the prompt and tool-schema assertions.
- `pnpm checks`, lint, typecheck, and the targeted vitest suites pass locally.
- Evals were not run: there are no model credentials in this environment. To run them: `pnpm test:evals --suite tool-choice` with the four new cases, then `pnpm test:evals:compare`.
