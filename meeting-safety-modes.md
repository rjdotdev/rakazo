## What

Adds meeting controls to the upcoming-meeting row menu: "Disable interactivity" keeps the Bot listening and taking notes without answering, posting or speaking, and the row shows "Muted". "Enable interactivity" works while the meeting is still scheduled; once the Bot is joining or in the call, the user must quit and add it again. "Turn Off Camera" hides the Bot's camera. Large or external calls join listen-only and ask whether the meeting is trusted. A Bot sent by a routine takes notes but does not answer in meeting chat.

## Why

Users need to keep a meeting Bot quiet and unobtrusive in calls they do not fully control, and to avoid it speaking in larger or external meetings by default.

## Changes

- One additive column, `meeting_sessions.safety` (JSONB, nullable), holding four booleans: muted, camera off, awaiting trust confirmation, initiated by routine. The migration is `20270214000000_meeting_safety_modes`, after main's newest.
- One RPC, `meetings.control({ id, action })`, with actions disable/enable interactivity, turn off camera, confirm trust. Returns the new state and whether a rejoin is required.
- Extends the existing meeting session, service and media-grant code; enforcement stays in the backend. Joins are gated by the session's capabilities.
- Calendar occurrences carry the session id and safety state; a meeting is treated as large at 10 or more attendees, or external. Pasted links are never downgraded.
- Shared action and label helpers are used by the web meetings dialog (per-row menu plus a rejoin notice) and the mobile meetings screens. On mobile both meeting screens use the shared `RowMenu`, which gains a `disabled` flag, so Android rows keep their full width.
- No new settings UI, allowlists or separate safety modules.

## Risk

Migration is additive and backward compatible with the previous release.

## Tested

- `pnpm checks`, lint, typecheck, and targeted unit tests for the contracts, adapters, media bridge, web dialog and mobile screen.
- Postgres integration specs: meeting service, calendar service, meeting allowance, row-security, authorization.
- Mobile screens were not tried on a device.
- Prompt evals were not run; no prompt text changed.
