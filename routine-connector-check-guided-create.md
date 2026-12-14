## What
Creating a routine now starts in the bot's chat: "Create a routine" (web) and "Add routine" (mobile) pre-fill the composer with "Set up a routine to " for the user to finish and send. Before an active routine is saved, the connectors it needs are checked, and a routine that needs a Mac or phone that is offline pauses and says why.

## Why
Routines that name an app, trigger or device that isn't connected used to save fine and then fail silently at run time. Starting from chat lets the bot walk the user through connecting what is missing.

## Changes
- One compact connector check (`routine-connectors.ts`) built on the existing catalog and connection helpers. It covers messaging, MCP and tool triggers, plus apps named in the routine's name or prompt.
- A webhook routine needs GitHub only when its prompt asks it to act there (comment, label, close, merge, open an issue or PR, and similar). A prompt that only describes the GitHub event, or acts in another app, saves without it.
- Chat `create_routine` / `update_routine` refuse to save an active routine with a missing connector and point the bot at `connect_app` or Integrations. The API `routines.create` / `routines.update` apply the same check to active routines; inactive drafts still save.
- Web and mobile create buttons pre-fill the chat composer. The existing routine editor stays reachable by opening an existing routine.
- A short inline check in `wakeRoutine` pauses a routine and posts an explanation when its Mac or phone isn't available.
- Web E2E specs updated for the new create flow; they now open routines through an `openRoutineEditor` helper.

## Risk
Active routines that name a disconnected app can no longer be saved until it is connected or the routine is saved inactive. The name matching only covers known apps and is deliberately conservative. The GitHub-write detection relies on English wording: a webhook routine written in another language that acts on GitHub is not asked to connect it before saving, and fails at run time as before.

## Tested
Unit tests for the connector check, chat tool refusals, API create/update and the wake-time pause; composer, editor and mobile screen suites; `pnpm lint`, `pnpm check` and `pnpm checks` pass locally. Web E2E specs were updated but not run locally; CI covers them. No eval was run (`pnpm test:evals:compare` needs live model keys); no prompt files changed.
