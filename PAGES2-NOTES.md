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

| Script                    | Size      | gzip    | brotli  | Loaded                           |
| ------------------------- | --------- | ------- | ------- | -------------------------------- |
| page runtime (every page) | 643,334 B | 193,454 | 163,075 | always                           |
| d3                        | 283,813   | 96,473  | 81,278  | only a page that imports d3      |
| three                     | 749,813   | 192,249 | 155,871 | only a page that imports three   |
| font-serif                | 24,354    | 18,409  |         | only a page with `font: "serif"` |
| font-grotesk              | 17,943    | 13,577  |         | likewise                         |
| font-mono                 | 29,380    | 22,186  |         | likewise                         |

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
  d3 and three 0.187.0.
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

# Pages 2.0, Phase 3: page generation quality

Scope is Phase 3 only: rewrite the bot-facing guide, add only the missing primitives, add rendered
page-quality evals, and show the variety. Phase 4 is not started. Local commits only, nothing pushed.

## What was built

- **Guide rewrite** (`packages/page-kit/src/guide.prompt.ts`, 26,404 bytes). The old "Design rules"
  list is now `## Design`: ten numbered principles (open with one statement; a metaphor chooses the
  layout; one accent on a calm base; fit the chart to the data; one to three signature blocks; every
  control works; be honest about example data and sources; keep it updatable; write like a person;
  give charts a frame), then `## Contrasts` (weak next to strong). It adds a `### Signature blocks`
  reference and a new `## Example` (a spending page: Statement, Status, Gauge, a Segmented Section,
  Bars). The run instructions and the `save_page` tool definition only point at the guide, so
  nothing else changed.
- **Five new kit blocks**, only where the new principles had no block to use:
  `Statement` (the opening line, with an optional big figure and tone), `Gauge` (one measure against
  its limit), `Timeline` (work over dates: spans, milestones, a today line), `Countdown` and `Clock`
  (live, tick once a second, bare day means local midnight, a bad zone falls back).
- **Rendered page-quality evals.** `renderPage` (testkit) draws a page's source in the real page
  runtime with Playwright, at 1280x900 and 390x844, returns JPEG shots plus facts (draw error,
  heights, sideways scroll on a phone, and which buttons did nothing when pressed). The judge now
  takes images. `suites/page-quality.ts` adds eight request cases and one batch case
  (`page-variety`) to the `pages` suite. `PAGES_FIXTURE_VERSION` is now `pages-v3`.
- **Proof** in `proof/phase3/` (see below).

## Files

New: `kit/signature.tsx`, `kit/live-time.tsx`, `kit/signature-styles.ts`, `kit/signature.test.tsx`
(page-kit); `evals/page-render.ts`, `evals/page-render.test.ts`, `evals/suites/page-quality.ts`,
`evals/suites/page-quality.test.ts` (testkit); `proof/phase3/` (render script, 8 sources, 9 images).
Changed: `guide.prompt.ts`, `components.ts`, `kit/index.ts`, `kit/styles.ts`, `kit/brand.ts`,
`kit/data.tsx` (exports `toneClass`), `kit/hostile.test.tsx`; testkit `judge.ts`, `judge.test.ts`,
`cases.ts`, `runner.ts`, `suites/pages.ts`; `vitest.processes.json`.

## Decisions and why

- **The guide is the lever.** Pages came out samey because the guide listed components and gave
  rules, not a way to choose. Principle 2 (a metaphor picks the layout) and the contrasts carry that.
  The guide stays in one file the bot already reads; no second prompt.
- **Five blocks, not more.** Each fills a gap a principle needs and nothing in the kit covered:
  an opening, one-measure-vs-limit, work over dates, and two time-driven blocks for start pages and
  events. Everything else in the proof pages is existing kit.
- **The guide example has no accent hex.** A page-kit test forbids colour literals in any source
  file, guide included, so the text says "a hex colour that suits the subject" instead.
- **Images go to the judge as images.** They travel on the judge's existing `currentTurnImages`
  path, and the prompt stays `JSON.stringify({rubric, evidence})`, so reports keep plain JSON.
- **Facts are graded without a model.** Draw error, sideways scroll on a phone, page count and (for
  the batch) distinct openings, accents and block overlap are deterministic. Only fit, hierarchy,
  honesty and distinctness go to the judge, which is unqualified until a judge is configured.
- **Playwright loads lazily** inside `renderPage`, and its test is in `vitest.processes.json`
  because it starts a browser. `renderPage` adds the libraries and display faces the page imports
  (`pageLibraries`), the way the app does, so a `three` or `font: "serif"` page draws as a reader
  sees it.

## Proof: eight pages, desktop and phone, side by side (`proof/phase3/`, not committed)

`00-contact-sheet.png` shows all eight; `01-...` to `08-...` show each with desktop and phone side
by side. The eight pages are written by Pi from the guide alone, as the bot would, for eight
different requests: mission control (dark, mono, orange), morning brief (serif, crimson, day view),
spending report (Gauge and ledger, teal), reading tracker (filters, serif, gold), sprint board
(board, burndown, Timeline, grotesk, indigo), memo, start page (clocks, countdown, notes, violet),
and a 3D heat pump (three, dark, blue). Each passed `checkPageSource` (what `save_page` runs) and
drew with no error. `render.mts` rebuilds the images:
`LD_LIBRARY_PATH=... pnpm exec tsx proof/phase3/render.mts`.

Rendering found three real problems that no test caught, all fixed:
the `Timeline` plot covered one row (`grid-row: 1 / -1` spans only explicit rows), so labels, bars
and the today line did not line up; display fonts were not loaded in my first render because the
script skipped `pageLibraries`; and a fleet `Table` clipped its last column on a phone, so that page
uses `Rows`. The 3D scene was cropped on a phone until the camera backed off with the aspect ratio.

## Tests (real output)

New tests fail on the base sources and pass with the change (new tests kept, sources stashed):

```
FAIL |isolated| packages/page-kit/src/kit/signature.test.tsx
  Error: Failed to resolve import "./live-time.js" from "packages/page-kit/src/kit/signature.test.tsx"
FAIL |shared| packages/page-kit/src/kit/hostile.test.tsx
  Error: Cannot find module './live-time.js'
FAIL |shared| packages/testkit/src/evals/judge.test.ts > semantic judge boundary > shows the judge a rendered picture as an image, not as text in the prompt
FAIL |shared| packages/testkit/src/evals/suites/page-quality.test.ts
  Error: Cannot find module './page-quality.js'
FAIL |processes| packages/testkit/src/evals/page-render.test.ts
  Error: Cannot find module './page-render.js'
Test Files  5 failed (5)
```

With the change (`LD_LIBRARY_PATH` set so Chromium starts):

```
pnpm exec vitest run --root . packages/page-kit packages/testkit/src/evals packages/core/src/computers
 Test Files  68 passed (68)
      Tests  1023 passed (1023)
```

`pnpm checks` (includes the file-length and unreferenced-export ratchets): `ℹ tests 380  ℹ pass 380  ℹ fail 0`, exit 0.

`pnpm lint`: the 55 warnings and 48 infos are not from this phase. The only error left before this
file was formatted was the phase 2 table in these notes. After formatting: exit 0.

`tsrs --noEmit -p tsconfig.json` in `packages/page-kit` and `packages/testkit`: exit 0.

Runtime size (`buildPageRuntime`): 652,286 B raw, 195,868 gzip, 165,059 brotli, up from 643,334 /
193,454 / 163,075 (+8.9 KB, +2.4 KB gzip) for the five blocks. d3, three and fonts are unchanged.

`pnpm exec tsx packages/testkit/src/cli/evals.ts --suite pages --list` lists the nine new cases.

## Not verified

- **No eval was run against a model.** The nine new cases are listed and their graders tested on
  fabricated evidence, but no subject or judge model was called, so the guide's effect on real Pi
  output is shown only by the eight pages I wrote, not measured. Run `pnpm test:evals:compare`
  with a judge connection before relying on the rubrics. The judge rubrics have never met a model.
- The proof pages were written by Pi in this session, not by the product's bot in a chat, and I
  fixed what the renders showed. They show the guide and kit can produce this range, not that a
  given model will.
- `ReplyButton`s are disabled outside a chat, so the proof shows them greyed; the dead-button probe
  in `renderPage` skips disabled buttons for the same reason.
- The `Timeline` layout bug was a CSS layout problem jsdom cannot see. The proof renders and the
  eval's phone-width check cover it; no test pins the layout.
- The 3D scene is deliberately simple and drawn with software WebGL.
- `runtime.test.tsx` failed once in a parallel full run (a frame-timing assertion) and passed in
  isolation three times. I did not touch it.
- Mobile and desktop apps were not opened; Statement, Gauge and Timeline are plain DOM and CSS, and
  Countdown and Clock use `Intl` and a timer.

## Risks

- A longer guide costs tokens on every page-making run. It is 26.4 KB; the principles replaced a
  shorter rules list. Measure before shipping.
- The eight request cases each take a Chromium launch per page, about 4 s; the batch case renders
  eight pages. The suite needs a browser where it runs.
- The variety grader's thresholds (four openings, four accents, overlap at most 0.6) were chosen
  from fabricated pages, not from model output; they may need tuning after a first real run.
- A bot that copies the guide example will make every page a spending page. The contrasts and the
  "a metaphor chooses the layout" principle are the guard, and the batch case checks for it.

## What Phase 4 must know

- `renderPage(source)` is the way to see a page as a reader does: use it for any page screenshot
  or check instead of mounting the runtime again. It needs `LD_LIBRARY_PATH` for Chromium in this
  environment and the page's libraries (`pageLibraries`) loaded, which it does.
- `Evidence.pages[].render` exists only for cases with `renderPages: true`.
- `JudgeInput.images` is how any case shows the judge a picture.
- A new kit block needs: `components.ts`, a module in `kit/` (plus `kit/index.ts` for a new module),
  a guide entry under `## Components`, a `hostile.test.tsx` entry, and CSS in a `*-styles.ts` file.
- pnpm rewrites `pnpm-lock.yaml` here when it self-bootstraps (adds `@pnpm/exe`). That is not part
  of this work; revert it before committing.

---

# Phase 4: mobile, final review, final proof

## Summary

- **Mobile** now has the same comment flow as the web: a header "Comment on this page" toggle, tap a
  block to add a note, a queue bar ("N comments", "Send N comments"), "Change now" on one note
  (same send path), in-place update of the open page with the changed blocks highlighted and a short
  "Changed the page" confirmation, and the consent order for page write actions (allow, then confirm
  the run) through native alerts.
- The comment state machine, the frame-side message handling and the action consent order were
  moved into `@rakazo/chat-ui` (`page-comments`, `page-frame-comments`, `page-actions`) and the web
  uses the same code, so mobile did not get a second copy.
- Review fixes from Phase 1: old pages are stamped on read (`getPage`), the working state is a light
  shimmer over the block only, the page keeps a bottom clearance equal to the composer, the
  "N comments" pill is a tab attached to the composer, failures show a short reason with the bot's
  reply behind "See reply", and the proof notes read like a person wrote them (e2e helper
  `scriptCommentEdits`).
- Final pass: unused exports removed, a silent `.catch` replaced by `bestEffort`, unused import
  dropped.

## Files (Phase 4 only, see `git diff --stat HEAD~1`)

- API: `apps/api/src/content/pages.ts` (+test) stamp on read.
- chat-ui: `page-comments.ts` (+test), `page-frame-comments.ts`, `page-actions.ts` (+test), `package.json` exports.
- Web: `PageFrame.tsx`, `PageCommentLayer.tsx`, `PageCommentPill.tsx`, `PageViewHost.tsx`,
  `use-page-actions.tsx`, `lib/pages/use-page-commenting.ts` (thin wrapper), `lib/pages/page-comments.ts`,
  e2e `pages/page-comments.spec.ts` and `helpers/page-comment-script.ts`.
- Mobile: `app/page.tsx`, `lib/pages/{page-comment-layer.tsx,use-page-commenting.ts,page-actions.ts,page-ask.ts,pages.ts}`,
  `lib/api/api-live.ts` (`sendPageComments`), `lib/pages/page-screen.test.tsx`.

## Tests (real output)

- `pnpm lint`: exit 0 (existing warnings only; none in the files of this work).
- `pnpm checks`: exit 0 (`logs/checks-final.log`, 310 script tests pass).
- `cd apps/api && pnpm exec vitest run src/content/pages.test.ts`: 17 passed.
- `pnpm exec vitest run --root . packages/chat-ui/src apps/web/src/components/pages apps/web/src/lib/pages apps/mobile/lib/pages apps/mobile/lib/api`: 68 files, 814 tests passed.
- New tests fail without the change: the stamp-on-read tests fail with `pages.ts` stashed.
- Web e2e (`WEB_PORT=5480 API_PORT=3410`): `pages/page-comments` 2 passed, `pages/page-phase2` 5 passed,
  `pages/page-gallery` 10 passed, `pages/page-chip` 1 passed.
  `pages/pages.spec` 13 passed, 1 failed (`pages.spec.ts:305`, "a Page preview grows when an absolute
  item overflows"): the same failure occurs on upstream `3d0bb3e38` and on the stashed base, so it is
  not caused by this work.
- Typecheck (`tsrs --noEmit`) passes in `apps/mobile`, `apps/web`, `packages/chat-ui`.

## Screenshots (`proof/final/`, not committed)

- `proof/final/web/`: real Chromium, real web app and API, scripted bot. Comment mode and hover
  (`page-comments-01/02`), note field and typing (`02/05`), queued markers and queue list
  (`04/05/07`), sent all and working shimmer (`06/07/08-working-skeletons`), applied in place with
  highlight (`03`, `08-table-row-changed`, `09-result-highlights`), no change stays queued and
  "See reply" (`10`, `10b`), lost anchor (`11`), Escape (`12`), action allow, confirm, run and done
  (`page-phase2-02…06`), gallery, brand, chart and 3D pages.
- `proof/final/mobile/`: **not a simulator.** The real mobile comment layer, `usePageCommenting` and
  the shared frame hook are bundled for react-native-web and run in headless Chromium at 390×844
  (DPR 2, touch) with the real page runtime in the frame; only the Lingui, native-token and native
  button modules are replaced by small shims, and the bot is scripted. Shots: `01-page`,
  `02-comment-mode-on`, `03-note-sheet`, `04-two-queued`, `05-working`, `06-changed-with-highlight`,
  `07-changed-settled`, `08-unchanged-stays-queued`. Harness: `proof/final/mobile/run.mts`.

## Not verified

- No iOS or Android device or simulator; native `Alert` consent dialogs and the native header button
  are covered by vitest only, not by a screenshot.
- Desktop installed page apps and Exact were not changed (see below); the desktop shell was never run.
- No model-backed run: the bot is scripted in e2e and in the mobile harness.
- i18n catalogs were not regenerated for the new strings.
- `runtime.test.tsx` has a timing-sensitive frame assertion that can flake.

## Gaps against the addendum and what was left out on purpose

- **Desktop installed page apps** (`apps/desktop/src/main/page-apps/app/frame-requests.ts`): the frame
  request list does not include comment or action messages and the app owns no chat to send comments
  to, so comment mode does not fit cheaply. Left as is; pages there stay read-only apart from the
  existing ask/notify requests.
- **Exact** (`apps/exact/logic/pages/page-view.ts`) already confirms actions through its own native
  flow (`confirmActions`) and has its own comments; not touched (alpha).
- **Action done state linking to the result**: buttons show in-button progress and end in a done
  state (4 s), but the done state does not link to a result, because a run returns only `{ok: true}`
  and no result address. Filling that needs a server change in `page-actions`, so it is left.
- **Live-data change note on mobile**: mobile has no live-data diff note or highlight; only the
  comment-driven change is confirmed and highlighted there.

## Risks

- The mobile queue lives in memory for the app's lifetime, not in secure storage; a cold start drops
  unsent notes.
- `routineVersion` no longer remounts the frame (Phase 2 decision); a host that relied on the remount
  must send `pageSwap`.
- Stamp on read writes once per old page through `runAsSystem`; a page whose source no longer compiles
  is returned unstamped and shows no Comment button.

# Phase 5: make it feel like the reference

Work on `pages-comment-edit`, commits from `e946e131c` to the last one in `git log`. Nothing pushed.

## What changed

**Comment loop (sections A, D.1, D.2)**
- Comment mode is drawn by the page frame itself, in the page's own accent: hover outline with a faint
  tint and a 120 ms fade, the pinned outline, numbered badges, skeleton bars over blocks the bot is
  changing, and a flash on what changed. The outline also leaves with the pointer. The host owns only
  the floating input bar (avatar dot, one-line field, round send button; Enter queues and closes,
  Esc cancels) and the answer cards. The header button reads "Comment" / "Commenting".
- The count pill is in the docked composer (a `commentSlot` portal); the composer's send button sends
  the queue. Typed composer text with comment mode on becomes a whole-page note.
- Anchors resolve through one fallback chain shared by frame and server (`text-similarity.ts`,
  `resolveAnchor`): same text, then the same-section sibling, then the section. A moved table row or
  metric card is followed by its own text, not its index.
- The server asks the bot for `N: changed|answered|could not` per comment and returns outcomes.
  "Answered" shows as a card with "Make the change"; "could not" shows "Try again"; a removed spot offers
  "Send for page" / "Discard"; a moved block keeps its badge.
- Mobile (D.1): the queue is persisted per server and page (`page-comment-queue.ts`, atomic write)
  and the same frame handles the live-data highlight. This replaces the earlier Risks note that said
  the mobile queue lived only in memory.
- D.2: a page action that made something with a web address ends as "Done · Open".

**Page look (section C)** in `packages/page-kit`: wide page width and one `--rk-pad-x`, card metrics,
`Statement band="tint"|"solid"`, `Page look="dark"`, link buttons that share a row, a heatmap that scales
with its card, a week view that scrolls on phones. `guide.prompt.ts` documents each, tightly. The
page-quality rubric is now `page-quality-v2` with a sixth "Presence" criterion (C.6).

**D.3** `pnpm intl:extract` ran; its catalog output was reverted, as CONTRIBUTING.md asks feature PRs to.
**D.4** Desktop installed page apps: no new features. `apps/desktop` page-app and preload unit tests:
14 files, 76 tests pass. The only `apps/desktop` diff on this branch is from Phase 2.

## Proof (`proof/phase5/`, not committed)

- `before-after.png`, `vs-reference.png`, `pairs/NN-*.png`: the eight Phase 3 requests re-rendered with the
  new kit, plus four more (09 decision board with reply buttons, 10 bot kanban, 11 training log with
  filters, 12 week plan with calendar and timeline). All data and words are invented. I viewed every
  pair at full size and changed pages until they read at least as clear and dense as the reference
  (the kanban page was sparse on the first pass and was reworked with a statement band, bot roster and
  stage cards).
- `comments/01..14.png`: the web e2e, real Chromium, real API, scripted bot, one shot per reference
  key state in order; `comments/side-by-side.png` and `comments/pairs/NN.png` set each beside its
  reference frame (reference 01 is a video still of a person, so ours shows the page as it opens).
  `extra-*.png`: answered, badge moved with its row, spot removed, could not, Esc, queue list.

## Tests (real output)

- Vitest over page-kit, chat-ui, core computers, contracts artifacts, api content, web pages/composer/lib,
  mobile pages, adapters runtime and testkit evals: **232 files, 4105 passed, 10 skipped, 0 failed**.
- `node --test scripts/checks/*.test.mjs`: **380 pass, 0 fail**.
- `tsc --noEmit` per package: clean for contracts, core, page-kit, chat-ui, web, mobile. adapters, testkit
  and api show only the Stripe `BillingInvoiceRefund.state` error, which is in the base commit.
- `pnpm lint` exit 0 with the base's warnings only (none in files I added; the `columns-density.test.tsx`
  and `page-render.ts` findings are older).
- E2E `e2e/pages/`: **35 passed, 8 failed**. Six are `page-browser.spec.ts` (`launchPersistentContext`,
  no `libatk-bridge`, environment). `pages.spec.ts:305` fails on the base commit too. `pages.spec.ts:569`
  failed once under four parallel workers (the reload with a 503 runtime did not show the alert in 20 s)
  and **passes alone** (1 passed, 33 s); I did not find a cause in my changes and treat it as load-sensitive.
- `page-comments.spec.ts` (both tests) passed on each of the last four runs.
- Two tests are new for behaviour no test caught: a moved row keeps its badge (fails without the fix),
  only the changed rows flash.

## Not verified

- `page-ask.postgres.test.ts` was updated for `PAGE_ASK_STILL_WORKING` but not run here (needs the
  Postgres harness).
- No iOS or Android device or simulator: mobile is covered by unit tests (`page-screen.test.tsx`,
  queue tests) and the shared frame. CI runs the suites.
- The bot in the comment e2e is the scripted runtime, so edits and the "could not" line are fixtures,
  not a model's work; the new prompt text and the v2 rubric were not run against a model (no paid calls).
- Lingui catalogs are not regenerated in this branch (repo policy); new strings are extracted at release.

## Risks

- Comment mode now relies on the page frame drawing its own marks, so the frame runtime and the host
  must ship together; I did not test a host talking to an older cached runtime.
- The per-comment outcomes depend on the bot following the `N: changed|answered|could not` format. A
  comment with no such line gets no state of its own: the turn is reported as `edited` when the page
  version moved and `unchanged` when it did not, and the host then shows the generic result.
