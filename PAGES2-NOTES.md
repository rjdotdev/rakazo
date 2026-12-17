# Pages 2.0, Phase 1: owner comment mode, targeted edits, in-place update

Branch `pages-comment-edit` (from upstream main `3d0bb3e38`). Local commits only, nothing pushed.
Scope is Phase 1 of the brief. Phases 2 to 4 are not started.

## What it does

On a page you own, **Comment** in the page header turns on comment mode (shown as **Commenting**,
Esc leaves it).

- Hover outlines the nearest meaningful block: card, metric, chart, table row or cell, image, list
  item, section, heading. Selecting words in a paragraph anchors the comment to that text.
- A click pins a one-line note field to the block. **Change now** sends that single comment
  (a queue of one); **Add** queues it. Queued blocks get numbered markers, and a "N comments" pill
  above the docked composer lists them (edit, remove, **Send N comments**). The queue is kept per
  page on the device and capped at 64.
- Send is one `pages.sendComments` turn through the existing page-ask path. The server re-resolves
  each anchor against the current source (range and hash, then the same hash elsewhere, then the
  smallest element holding the quoted text), tells the bot each excerpt, note and anchor, asks for
  one `save_page` edits call touching only those spots (or spots a comment explicitly asks for), and
  reports lost anchors. The expected version is checked; nothing is sent when every anchor is lost.
- `save_page` now returns the changed source ranges. The open page does not reload: the frame
  boots once and newer versions arrive as a `rakazo-page:swap` message, so scroll and reader state
  stay. Each commented block shows a skeleton while the turn runs, then the changed blocks flash.
  A "Changed the page" confirmation (with the bot's own short account) shows near the header.
- Failure paths keep the old content and the comment queued, with a short reason on the comment:
  the bot made no change, compile or turn failed, the page changed first, or the block is gone
  (including when someone else's change swaps in while you watch).

Addendum coverage: queued send-all and per-comment "Change now" (same send path); confirmation
plus changed-block highlight after each applied change (reuses the changed-ranges result); the
send button shows a spinner and the blocks show skeletons while working. Routine-run and page
write-action buttons (addendum bullet 3) and live-data diff confirmations (bullet 2, live data) are
NOT done here: Phase 2 and Phase 4 must cover them.

## How it fits the existing owners

- Compile step (`packages/page-kit/src/anchors.ts`, `compile.ts`) stamps each rendered element with
  `data-rk="start:end:hash:name"`. React keeps the stamp on the fiber, so the frame resolves a pick
  from fibers (`comment-mode.ts`) and the host only ever receives a structured anchor, a short
  label and a rectangle, never markup. Host validates every frame message with strict schemas that
  live in `@rakazo/contracts` (`page-comments.ts`) and `@rakazo/core` (`page-comment-messages.ts`).
- The frame stays `allow-scripts` with no network. A page cannot run a write; the write is the
  owner's `pages.sendComments`, which is owner-scoped on the server (`ownPageChat`).
- `page-ask.ts` was split into `ownPageChat` / `askFromPage` / `askPageChat` so comments reuse the
  ask turn (consent, destination, follow the run). Prompt text is in `page-comments.prompt.ts`.
- No new env vars, settings screens, tables or migrations.

## Files (39 files, +2346 / -76, excluding these notes)

New: `apps/api/src/content/page-comments.ts`, `page-comments.prompt.ts`;
`apps/web/src/components/pages/PageCommentLayer.tsx`, `PageCommentPill.tsx`, `PageCommentToggle.tsx`;
`apps/web/src/lib/pages/page-comments.ts` (+test), `use-page-commenting.ts`;
`packages/contracts/src/artifacts/page-comments.ts`;
`packages/core/src/computers/page-comment-messages.ts` (+test);
`packages/page-kit/src/anchors.ts` (+test), `comment-mode.ts` (+test);
`packages/adapters/src/runtime/scripted-page-script.ts` (extracted so `scripted-runtime.ts` shrinks);
`apps/web/e2e/pages/page-comments.spec.ts`.

Changed: `page-ask.ts`, `routes/pages.ts`, `html-viewer.html` (relays comment messages),
`PageFrame/PageView/PageDrawing/PageViewHost.tsx`, `lib/pages/pages.ts`, `run-tools-pages.ts`,
`scripted-runtime.ts` (+test), `artifacts-rpc.ts`, contracts/core `index.ts`, page-kit
`compile.ts`, `runtime.tsx`, `package.json`, `pages.postgres.test.ts`, `pages.spec.ts` (tab order
gained the Comment button), `docs/pages.md` (new "Comment on a page" section), and
`max-file-lines.baseline.json` (only tightened: `scripted-runtime.ts` 66 to 54).

Diff stat: `git diff --stat 3d0bb3e38 HEAD` (feature commit).

## Tests

- page-kit: `anchors.test.ts` (7), `comment-mode.test.tsx` (one test: click to anchor, table row
  path, tracked rects and a lost anchor, a selection's click is skipped, flash after a swap); whole
  page-kit suite 21 files / 367 tests pass.
- core `page-comment-messages.test.ts` (rejects markup, extra fields, oversized labels, non-finite
  boxes); web `page-comments.test.ts` (per-page device queue, an unreadable queue is dropped; the 64 cap is
  enforced in the hook and is not unit tested);
  `scripted-runtime.test.ts` "inferScript page comments" (55 pass).
- Postgres: `pnpm test:integration --spec=page-ask --spec=product/pages.postgres` exit 0
  (page-ask 5 tests: the 3 existing ask tests plus "changes only the found blocks, reports lost ones,
  ends with the new version" and "sends nothing when the page moved on or every block is gone";
  `pages.postgres` 30/30 incl. the changed ranges). Not-owner rejection comes from the shared
  `ownPageChat` lookup and has no test of its own.
- Unit sweep over web, page-kit, core, contracts, adapters runtime/runs: 796 of 798 files pass.
  The 11 failing tests are all in `packages/core/src/node/desktop-runtime.test.ts` and
  `terminal-server.test.ts` and fail writing `/tmp/rakazo/control-token-*` (directory owned by
  another user on this machine). Environment, unrelated; not re-run on base.
- New unit tests exercise modules that do not exist at base, so they cannot pass there; the
  changed behavior in existing suites (`pages.postgres`, `scripted-runtime`) was updated with the
  change and fails on base without it. I did not run a before/after on each one.
- Real Chromium e2e (`apps/web/e2e/pages/page-comments.spec.ts`, 2 tests, passed twice in a row):
  an owner comment applied in place with the frame's document preserved, queue and send-all, slow
  send with skeletons (a Playwright route holds `pages/sendComments` for 2.5 s), table cell; and a
  finance page covering metric, text selection, chart, no-change turn, other-person change with a
  lost anchor, Esc. Bot turns use the repo's scripted bot: a comment note may carry
  `call save_page with {...}`, which the scripted runtime executes. So the bot's edits in the
  screenshots are fixture-driven, not a model's.
- `pages/` e2e folder: 31 passed, 7 failed. 6 are `page-browser.spec.ts` failing at
  `launchPersistentContext` (no headed browser here, environment). 1 is `pages.spec.ts:305`
  "Page preview grows when an absolute item overflows", which fails identically on the untouched
  base commit (Esc does not close the preview, line 347). I fixed the one `pages.spec.ts` test my
  change did break (Tab order now includes the Comment button).

Bugs the e2e found and fixed on the way: the note-field layer was scrollable and focus scrolled
every marker away from its block; the field could sit under the docked composer; markers for
off-screen blocks stuck to the top edge; a selection left behind swallowed the next click; a stale
send problem hid the "block is gone" reason.

## Screenshots (real Chromium, Rakazo's look, made-up data)

`proof/phase1/` (kept out of git via `.git/info/exclude`; regenerate with
`pnpm test:e2e --spec=pages/page-comments`):

| File                              | State                                                                                             |
| --------------------------------- | ------------------------------------------------------------------------------------------------- |
| 01-open                           | finance page open                                                                                 |
| 02-comment-mode-on                | **Commenting** active                                                                             |
| 03-hover-metric                   | hover outline on a metric row                                                                     |
| 04-pinned-input                   | note field pinned to the block                                                                    |
| 05-typing                         | typing a note                                                                                     |
| 06-three-queued                   | markers on a metric, selected text and a chart, "3 comments" pill                                 |
| 07-queue-list                     | queue list popover                                                                                |
| 08-working-skeletons              | send in progress: skeletons on blocks, spinner on the button                                      |
| 09-result-highlights              | in-place result, changed blocks highlighted, "Changed the page"                                   |
| 10-no-change-stays-queued         | bot did not change the page; comment stays with the reason (fixture: the scripted bot's own text) |
| 11-lost-anchor-after-other-change | someone else removed the table: page swapped in place, comment says its block is gone             |
| 12-escape-leaves-comment-mode     | Esc leaves comment mode, page stays open                                                          |

`proof/phase1/simple-page/` is the first, smaller spec's run of the same loop.

## Not verified / not done

- Desktop app shell: Electron hosts this same web UI and the changes are in shared web code and the
  shared viewer page, but I did not run the desktop app. Mobile is not covered (the brief's Phase 1
  is web and desktop).
- No video recording; no model-backed run (no paid calls). A real bot's reply quality, the prompt in
  `page-comments.prompt.ts` and the "only touch the commented spots" instruction are untested with
  a real model (`pnpm test:evals:compare` not run).
- Not captured as screenshots: the "page changed first" (stale version) message and the
  compile-failure-after-retries path. Both are covered by unit/Postgres tests, not by e2e.
- Pages saved before this change have no `data-rk` stamps; they show no Comment button until the
  bot next saves them.
- i18n catalogs were not regenerated (new strings use Lingui macros).

## Risks

- Every compiled page now carries stamps, so compiled code is a little larger and any code that
  compares compiled output must expect them (a few existing assertions were loosened).
- `routineVersion` no longer remounts the frame (needed so the document boots once and swaps in
  place), so a routine's new version also arrives as a swap. Covered by the existing `pages.spec`
  tests that pass, but it is the riskiest host change.
- The frame-to-host message surface grew (pick and rects). Each message is validated with strict
  schemas and carries no markup.
- The comment pill is rendered beside the dock node, not inside `composer.tsx` (999 of 1000 lines).

## `pnpm lint` (exit 0; the 54 warnings and 48 infos are the same count as on the base commit)

```
Diagnostics not shown: 82.
Checked 7440 files in 4s. No fixes applied.
Found 54 warnings.
Found 48 infos.
```

## `pnpm checks` (exit 0)

```
✔ Vitest uses manifest and project paths for POSIX glob results (0.130964ms)
ℹ tests 380
ℹ suites 0
ℹ pass 380
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 5309.727876
```

---

# Pages 2.0, Phase 2: data-only updates, write actions with approval, D3 / three.js, branding

## What it does

1. **Data-only save and in-place refresh.** `save_page` takes `dataOnly: true`. The server checks
   (`dataOnlyProblem`) that only the `/* page-sources */` data block changed (`value`, `snapshot`,
   `asOf`; never a tool, args or how a source is shown) and refuses anything else. A routine or bot
   can refresh the numbers this way. An open page applies the new data to the running frame (state,
   scroll and the reader's values stay), flashes the changed text, and the host shows "Page data
   updated" near the header. A live reading wins over a snapshot.
2. **Write actions with approval.** A page declares actions in a separate `/* page-actions */`
   comment (connector tool, fixed or bounded args), which is blanked out of the viewer code, so the
   page can never read or change the tool or arguments. The frame only sends `pageId`, `version`,
   `actionId` and bounded `values`. The server re-reads the stored source and runs the tool as the
   viewer through `runPageTool` with `write: true`, so the connector approval rules apply (only a
   `deny` rule refuses). Consent is a digest of the whole declared set
   (`page_reader_states.actionsConsent`): asked once, asked again when the declaration changes.
   Every run still needs a click and a confirm. The button shows idle, confirming, running, done and
   failed. Owner-only, as live reads stay per viewer. Read-only live sources keep their rules.
3. **D3 and three.js.** Vendored at pinned versions (d3 and three 0.187.0 in the lockfile). Each is a
   separate script, served at `/api/v1/assets/page-library-<name>.js` and added to the frame only
   when the compiled page does `require('d3')` / `require('three')`. No network.
4. **Branding.** `Page` takes `accent` (one plain hex), `font` (`serif`, `grotesk`, `mono`) and
   `logo` (`image:<name>`). The accent is adjusted per theme so text is at least 4.5:1 and fills at
   least 3:1 against the theme background; anything but a plain hex gives no brand (nothing is
   injected into CSS). Fonts are Fraunces, Space Grotesk and JetBrains Mono (OFL, one weight, Latin),
   embedded as data URLs, loaded only when a page names one as a literal. `useTheme()` follows the
   brand, so a hand-drawn chart matches. The guide's hex ban was relaxed only for `Page accent`.
5. **Addendum.** Confirmation after an applied update (`PageDataNote`, plus the highlight);
   routine-run and action buttons share `HostActionButton` with in-place progress and a done state.

## Load impact (measured with the real build path)

| Script | Size | gzip | brotli | Loaded |
| --- | --- | --- | --- | --- |
| page runtime (every page) | 643,334 B | 193,454 | 163,075 | always |
| d3 | 283,813 | 96,473 | 81,278 | only a page that imports d3 |
| three | 749,813 | 192,249 | 155,871 | only a page that imports three |
| font-serif | 24,354 | 18,409 | | only a page with `font: "serif"` |
| font-grotesk | 17,943 | 13,577 | | likewise |
| font-mono | 29,380 | 22,186 | | likewise |

A page that uses none of them loads only the runtime, which is unchanged by this phase. The first
design put fonts into the runtime (714,676 B, 247,978 gzip); that is why they became separate
scripts. A page with d3 adds about 96 KB gzip once per session (cached by the host), three about
192 KB.

## Files

121 files changed in the branch so far (Phase 1 and 2) against the upstream base. Phase 2 added:
`packages/page-kit/src/{data-only,viewer-code}.ts`, `kit/{actions.tsx,brand.ts,fonts.ts,data-update.ts}`
and `kit/fonts/*` (woff2 + licences); `packages/contracts/src/artifacts/page-actions.ts`;
`apps/api/src/content/page-actions.ts`, `page-tool-call.ts`; the `pages.actionPreview`,
`allowActions`, `runAction` routes; a DB column `PageReaderState.actionsConsent`; web
`use-page-actions.tsx`, `PageDataNote.tsx`; desktop `page-app-api.ts` / `page-app-controller.ts`
(libraries); mobile `page-runtime.ts` / `pages.ts` (libraries); `apps/web/e2e/pages/page-phase2.spec.ts`.

## Decisions and why

- Data-only is a flag on `save_page`, not a new tool, so the version guard and edits stay one path.
- Actions sit in their own comment so the viewer code never contains the tool or arguments.
- Libraries and fonts are separate scripts so a page that does not use them pays nothing.
- Fonts are data URLs, which needs `font-src data:` in the shell CSP (tested in
  `SandboxedHtmlViewer.test.tsx`); the sandbox still has no network.
- The layout used to decide "data only" ignores `data-rk` source positions and blank lines: a longer
  data block moves every stamp, and an earlier version redrew the whole page on every refresh. The
  e2e run found this; `viewer-code.test.ts` has a test that fails on the earlier code
  (verified: 1 failed / 2 passed before, 3 passed after).

## Tests (real output)

- e2e `pages/page-phase2`: 5 passed (write action allowed once, confirmed on every run; routine
  refresh changes numbers in place in the same document; d3 chart; three.js scene; branded light and
  dark). `pages/page-comments` (Phase 1): 2 passed.
- vitest (page-kit, core/computers, contracts/artifacts, api/http and content, web components and
  lib/pages, desktop page-apps): 162 files, 1474 tests passed.
- integration: `product/pages` 35 passed, `product/pages-live` 4 passed, `product/authorization` 40
  passed.
- `pnpm check` exit 0 in page-kit, contracts, core, adapters, api, web, mobile, desktop.
- `pnpm lint` exit 0 (54 warnings, 48 infos), `npx biome check . --diagnostic-level=error` exit 0,
  `pnpm checks` exit 0.

## Screenshots (`proof/phase2/`, not committed)

`action-01-idle` … `action-06-second-run-confirms-only` (consent asked once, confirm, running, done,
a second run asks only to confirm); `routine-01-before`, `-02-confirm-routine`,
`-03-numbers-changed-in-place` (note and highlight), `-04-done`; `d3-d3-chart`; `three-three-scene`;
`brand-branded-light`, `brand-branded-dark`.

## Not verified

- Mobile and desktop pass libraries and fonts through but do not yet pass `actions`, so write
  actions are web-only (the host in the owner's web view). Libraries and fonts were not tried on a
  device; desktop page-app tests pass.
- three.js was rendered only with headless Chromium's software WebGL; a device without WebGL shows
  the page's own error.
- `pnpm install --frozen-lockfile --offline` was not run; the lockfile change is the 11 lines for
  d3, three and `@types/three`-free three 0.187.0.
- No model evals were run for the guide changes (Branding, actions).

## Risks

- A font is detected by the literal `font: "serif"` etc. in compiled code; a computed value does not
  load the face and falls back to the system stack.
- One weight (600) and Latin only for the display fonts; other scripts fall back.
- The accent is adjusted, so the shown colour may differ slightly from the hex the author wrote.
- Actions run only for the owner in the web view; sharing a page does not share its actions.

## For Phase 3 and 4

- A page's viewer code is `layout` + `\n/*rk-data*/` data line. Compare layouts only through
  `splitViewerCode`, which ignores stamp positions and leading blank lines.
- New frame messages: `rakazo-page:data-changed` (`{live}` only), `pageActionRequest` and
  `pageActionState` (structured, no markup). Keep trusting only ids and structured data.
- `HostActionButton` is the shared in-place progress button; use it for new host-run buttons.
- Wire `actions` for mobile and desktop hosts before calling the feature cross-platform.
