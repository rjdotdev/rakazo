## What
The Bot now refuses to phone a number on the user's Do Not Call list, and when the person on a call asks not to be called again, their number goes on that list and the Bot ends the call politely.

## Why
People who say "stop calling me" must not be called again by any of the user's bots, in any Space.

## Changes
- New `phone_do_not_call` table (per user, E.164 number, optional reason, source call), row-level security on, added to `ROW_SECURITY_MODELS`. Additive migration `20270215000000_phone_do_not_call`, after main's newest.
- Pre-dial refusal in `preparePlaceCall` (before the Call / Cancel approval card) and again in `PhoneCallService.place`, before buying a line and inside the locked transaction before dialing. The refusal tells the bot to tell the user that person asked not to be called, and not to retry.
- Call agent gets a `record_do_not_call` tool plus a prompt line. A small deterministic phrase fallback (`detectCallOptOut`) in the bridge covers a missed tool call or an instant hang-up.
- On opt-out the bridge stores the number, saves a factual outcome with the existing `saveOutcome`, lets the goodbye play via `abortableDelay`, and hangs up. The call ends as `completed`.
- When the far end hangs up, the realtime session's new `finishInput` hands over what the caller said last before the opt-out check runs. For OpenAI and xAI it commits the input buffer in the shared `openOpenAiStyleRealtimeSession` and waits for its transcript, with a timeout. Gemini already transcribes as audio streams in, so it hands over its partial transcript. `app-live-voice` forwards the call.
- No new screens, RPC routes, call-card statuses or end reasons. A smaller change would not do: the refusal has to live on the backend, so it needs a store.

## Risk
Prompt and tool text changed (call agent, `place_call` description). The phrase fallback is English only; other languages rely on the tool. Migration only adds a table, so the previous release is unaffected.

## Tested
- `pnpm checks`, `pnpm lint`, `pnpm check` pass.
- Unit tests for the matcher; prompt-version tests.
- Unit tests for the Gemini partial-transcript handover on hang-up.
- Real Postgres: phone-call service (refusal before approval, before line purchase and dialing), bridge (tool and transcript opt-out), row-level security.
- Not run: live evals (`pnpm test:evals:compare`), because no model keys are configured here. No UI changes, so no screenshots.
