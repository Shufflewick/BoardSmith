# Design Review — Screenshot-Armed Adversarial UI Audit (UIQ-04)

Referenced by `build/audit.md`'s "Three Lenses" section as a 4th lens, dispatched only for
chunks whose `## ui:` tag is `touches` or `major` (`state-machine.md` "Session Handoff Seams" —
this step lives inside the `{audit, repair}` session group, it is not a top-level dispatch-table
entry of its own). `build/test.md`'s a11y floor already proves the UI is operable
(keyboard-only completion, axe-core, aria-labels); none of that catches whether the UI actually
*looks right* — matches `DESIGN.md`'s token contract, stays visually cohesive with the chunks
built before it, and holds up across breakpoints and themes. `design-review` is the first point
in the pipeline where a lifecycle agent can fail a chunk for exactly that class of defect.

## Single Fresh-Context Adversarial Dispatch

Same independence discipline as `build/redteam.md`'s "Independence: Fresh-Context, No-Framing
Dispatch", scaled to one dispatch instead of three: this is a SEPARATE dispatch of the `review`
role's agent (`npx boardsmith-pipeline agent review`, `routing.md`), sent in the same audit round as the
lenses and so only after that round's `npx boardsmith-pipeline review-gate <slug>` is open
(`build/audit.md` "Gate Before Dispatch"), with no inherited conversation: never the orchestrator's running conversation, never
`build/investigate.md`'s or `build/ask.md`'s framing, and never CHUNK.md's `## Interpretation`.
The agent reads `DESIGN.md` and the chunk's own built code fresh, takes its own screenshots, and
returns findings independently. Its findings land in the SAME `## Findings Ledger`
(`templates/CHUNK.template.md`) the fidelity/visibility/undo lenses write to — through the
orchestrator, never a separate track. This is the same repair loop `build/repair.md` already
governs; a design-review finding is fixed or refuted exactly like any other Findings Ledger
entry, bounded by the same `state-machine.md` "Repair Loop Bound".

## Dispatch Template

Parity with `build/audit.md`'s three lens "Dispatch Templates" (fidelity/visibility/undo): the
orchestrator cannot read code or docs itself (`build-chunk.md` Context-Economics rule), so it
must hand this agent a fully self-contained, copy-paste prompt — never synthesize one ad-hoc
from this prose, which risks dropping the independence framing. Use exactly this, filling the
`{...}` slots:

```
Work package: {slug}

You are the DESIGN-REVIEW lens auditing the built UI for {gameName}, chunk "{slug}". This is a
SEPARATE dispatch with NO inherited conversation: do NOT read the orchestrator's running
conversation, any prior agent's framing, or CHUNK.md's "## Interpretation". You take your own
screenshots and judge the UI independently. The fast checks are done. This is what
`boardsmith verify --chunk` found for the commit under review:

{verifyResult}

Read fresh: DESIGN.md (its "## Chosen Design", "## Theme File", "## Component Recipes" and
"## Do / Don't" sections), the theme file `src/ui/theme.css`, the signed-off mocks in
`design/gallery/` it names, and this chunk's own built UI code at {codeFilePaths}.

Serve → capture → kill: follow this file's "Dev-Host Lifecycle" sequence exactly — start the dev
host with `npx boardsmith dev --no-open`, wait for `Ready! Press Ctrl+C to stop.` (never
`networkidle`), run the breakpoint × theme capture loop (6 screenshots into a temporary directory
outside the project, never committed), then kill the dev server before returning.

Judgement checks (the only ones you make): (1) token/craft against DESIGN.md plus portrait
one-thumb phone ergonomics at 390×844 (designed portrait-first rather than a shrunken desktop
layout, zero horizontal overflow, thumb-sized controls meeting `--bsg-tap-min`, interactive
tap-to-zoom card/component inspection verified by tapping a card/component with text during the
390×844 pass rather than judging from static screenshots alone, and a clean Turn 1 `firstTurnTip`
banner when the installed BoardSmith renders it); (2) cohesion diff against the most recently
verified UI chunk, re-rendered from its `## Verified Commit Hash` (or establish the baseline if
this is the first UI chunk). Delete every screenshot before returning, and cite no screenshot path
in a finding.

Return exactly: a list of { findingId, lens: 'design', description, citation, severity } — one
entry per defect found (empty array if none). Use the same stable-ID shape (F1, F2, ...) the
fidelity/visibility/undo lenses use; these findings land in the same ## Findings Ledger.
```

## Dev-Host Lifecycle: Serve → Capture → Kill

Copy the exact numbered serve-check-kill sequence `ingest/scaffold.md`'s "Verification
Sequence" steps 2-3 establish (NOT `build/test.md`, which never starts a server) — a single
sequence, never split across steps, never a footnote:

1. **Serve** — `cd` into the generated game project and start the dev host in non-interactive
   mode:

   ```bash
   npx boardsmith dev --no-open
   ```

   `--no-open` is required, not optional: without it the machine's real browser steals seat 1
   (the same footgun `scaffold.md` documents), which would silently hand this design-review
   session's screenshots the wrong seat's view.

2. **Wait for ready, never `networkidle`** — wait for the exact ready-state line
   `Ready! Press Ctrl+C to stop.` and/or a specific board/seat selector before driving the
   browser. Explicitly wait on `domcontentloaded`, the `load` event, or a selector — **never**
   `networkidle`. The dev host holds an open WebSocket connection for real-time play and never
   reaches network idle; a `networkidle` wait on this page hangs forever and is not evidence the
   page failed to render.

3. **Capture** — run the tier × theme capture loop (below).

4. **Kill** — an explicit, numbered step in this SAME sequence, never a footnote left for later:
   kill the dev server process started in step 1 before this agent returns. Leaving a dev server
   running is a repo-wide hard rule violation (`CLAUDE.md`: "Don't leave a dev server running
   that you start.") and independently required here: this agent must never return with the
   server still up.

## Capture Loop: 3 Tiers × 2 Themes = 6 Screenshots

Cite `src/ui/theme.ts`'s `BREAKPOINTS` constant by exact name and value — do not re-derive or
guess these numbers:

- `compact: 640`
- `medium: 1024`
- `wide: 1440`

**These are tier boundaries, NOT capture widths.** `theme.ts:18` defines the tiers as
`compact ≤639px · medium 640–1023px · wide ≥1024px`. `BREAKPOINTS.compact` (640) and
`BREAKPOINTS.medium` (1024) are the *ceilings of the tier below* (640 = phone ceiling → at/above
it is medium; 1024 = tablet ceiling → at/above it is wide), and `BREAKPOINTS.wide` (1440) is the
wide-tier max-width cap, not a tier boundary at all. So driving `iframe.style.width` to a raw
`BREAKPOINTS` value renders the tier *above* the one you meant to capture (640 → medium, 1024 →
wide) — the compact/phone tier would never actually be screenshotted and a broken phone layout
would pass review unseen. Capture at a representative width that falls clearly *inside* each
tier, and label each file by the tier NAME that actually renders at that width:

| Tier (name) | Tier range (theme.ts:18) | Capture width | Why this width lands in-tier |
| --- | --- | --- | --- |
| `compact` | ≤639px | **390×844** (portrait) | below `BREAKPOINTS.compact` (640) — portrait one-thumb phone layout |
| `medium`  | 640–1023px | **800** | between `BREAKPOINTS.compact` (640) and `BREAKPOINTS.medium` (1024) — tablet layout |
| `wide`    | ≥1024px | **1440** | ≥ `BREAKPOINTS.medium` (1024); equals `BREAKPOINTS.wide` (1440), also exercising the max-width cap |

For each of the 3 tiers, capture both themes (light and dark), for 6 screenshots total. Save
them in a temporary directory outside the project (the session scratchpad, or `$TMPDIR` when
the session has none), with filenames labelled by tier NAME — `compact-light.png` through
`wide-dark.png` — so the filename matches the tier that actually rendered at its capture width,
never the raw `BREAKPOINTS` number. Screenshots are verification files: never committed, never
written into the project, and gone when the review ends. Delete every screenshot before
returning, the cohesion baseline's included. The next UI chunk's cohesion diff does not read
them; it re-renders this chunk from its `## Verified Commit Hash` (below).

Real-time game (`boardsmith.json` `backend` is `"realtime"`): there is no GameShell iframe;
`RealtimeShell` draws the chrome and Action Panel on the page itself. The theme injection,
iframe-resize and `page.frames()` steps below do not apply; open the page itself as `realtime.md`
"Running the Game" says, and add a phone viewport to the captures.

**Theme injection — no toggle UI exists.** There is no button to click. Set the theme by
injecting it onto the **GameShell iframe's own document**, not by clicking anything:
`iframe.contentDocument.documentElement.dataset.theme = 'dark'` (or `'light'`). The iframe
renders the seat view, so its *own* document — NOT the outer page's
`document.documentElement` — is where `applyTheme` reads `html[data-theme]`
(`src/ui/theme.ts:204,209,239-244`). Setting `data-theme` on the outer page does NOT re-theme
the iframe content and silently yields same-theme screenshots for both the light and dark
passes — a broken dark layout would then pass review unseen.

**Iframe-resize caveat.** After setting `iframe.style.width` (and `iframe.style.height = '844px'`
for the `compact` 390×844 portrait pass), clear `iframe.style.height = ''` when switching to the
`medium` (800) and `wide` (1440) passes so they render at the host's normal height, and call
`iframe.contentWindow.location.reload()` after each resize so the board remeasures.
`ResizeObserver` does not fire on a programmatic iframe resize — skipping the reload captures a
stale, un-remeasured layout that looks wrong for reasons that have nothing to do with the
chunk's actual code.

**Measure compact taps with touch on.** The shell sizes its own controls (the Action Panel
toggle, the phone strip toggle, the controls menu, a pick's clear button, the action help "?") to
44px only under `(pointer: coarse)`, so a shrunken iframe in a mouse browser shows their smaller
mouse sizes (#2034). Judge `--bsg-tap-min` in a fresh browser context at 390×844 with
`hasTouch: true, isMobile: true` (Playwright): save the first context's `storageState`, close
that context so the host frees seat 1, open the touch context with it, and take seat 1 if the
seat picker shows. Measure what a tap hits, not the box: the collapsed bar's controls button
draws a 14px line but takes a 44px tap above it.

**Screenshot mechanism — mechanism-first, never a hardcoded tool name.** Drive whatever
browser-automation tooling this session provides: navigate to the dev host URL, resize/inject as
above, and capture. Do not hardcode a single `mcp__`-prefixed tool name in this file — the exact
Claude-in-Chrome MCP tool names are not stable across sessions. The proven fallback, if no
browser tool is otherwise available: Playwright headless (project memory
`browser-testing-playwright-fallback`) — launch Chromium, `page.goto()` the dev host's
`:5173` URL, use `page.frames()` to reach the GameShell iframe, then screenshot each of the 6
combinations from there.

## Review Against DESIGN.md and Cohesion Drift

Two review passes, both performed fresh (never from `## Interpretation`):

1. **Token/craft and portrait one-thumb review** — read `DESIGN.md`'s `## Chosen Design`, `## Theme File`,
   `## Component Recipes`, and `## Do / Don't` sections and check the 6 screenshots against them
   and against the chosen mocks in `design/gallery/`: no color literal outside the theme file,
   component recipes followed, the screen matches the signed-off design, the Action Panel stays
   visible beside the board on `medium`/`wide` and within one-thumb reach (e.g. below the board)
   on `compact`, and Do/Don't items are honored. During the `compact` 390×844 portrait pass, verify
   the board is designed portrait one-thumb first rather than a shrunken desktop layout: zero
   horizontal overflow (no sideways scroll on the page or board boxes), every interactive control
   meets `--bsg-tap-min` (44px default, never below 24px), tapping a card or text-heavy component
   opens a readable tap-to-zoom inspection view without pinching or sideways scrolling (verify by
   tapping in the browser during the 390×844 pass, not from static captures alone), and the Turn 1
   `firstTurnTip` banner (when the installed BoardSmith renders it) fits without clipping or
   crowding primary controls.
2. **Cohesion diff** — diff the 6 fresh screenshots against a baseline re-rendered from the most
   recently verified UI chunk (a different `<slug>` whose `ui:` is `touches` or `major`), for
   visual drift: does this chunk's UI still look like it belongs to the same game as
   the last one, or has something silently drifted (spacing, type scale, accent color) without a
   corresponding `DESIGN.md` edit? A drift with no `DESIGN.md` edit backing it is itself a
   finding — `DESIGN.md`'s own header note states any re-styling edit to that file is itself a
   chunk (the Restyle Rule), so silent drift with no such edit is a defect, not a style
   choice.

   **Re-rendering the baseline.** Read that chunk's `## Verified Commit Hash` from its CHUNK.md.
   From the project root (the chunk's own worktree, in a parallel batch), with `<slug>` the chunk
   under review:

   1. `git worktree remove --force .boardsmith/worktrees/design-baseline-<slug>` first if an
      earlier review left it, then
      `git worktree add --detach .boardsmith/worktrees/design-baseline-<slug> <hash>`: a
      temporary checkout under the gitignored `.boardsmith/`, so the game's imports resolve the
      project's own `node_modules` and the working tree under review is never touched.
   2. Run the same Serve → Capture → Kill sequence from inside that checkout, starting the host
      with the project's own binary, `../../../node_modules/.bin/boardsmith dev --no-open` (the
      checkout has no `node_modules`, so `npx` there would not find it). One dev host at a time,
      at the same capture widths and themes, the same seat, and a fresh game in both renders.
      Both renders use the project's installed packages, so drift from a dependency change
      between the two commits is not compared; only the game's own code differs.
   3. Kill the baseline dev host by its pid, then
      `git worktree remove --force .boardsmith/worktrees/design-baseline-<slug>` from the project
      root, whether the render worked or not. Then diff the two sets and delete both.

   Record the baseline chunk's slug and commit in the review's result. When the baseline will not
   render (the checkout, the dev host or the capture fails), still run step 3, then say
   "cohesion comparison incomplete" with the command and its error, as a finding; never skip the
   diff silently or compare against anything else.

   **First-UI-chunk branch — no prior UI chunk to diff against.** If no previously-verified UI
   chunk exists (this is the first `ui: touches|major` chunk in the game), the cohesion diff is a
   no-op: do NOT hallucinate a comparison or silently skip with no record. Instead, record
   explicitly — "no prior UI chunk; cohesion baseline established" — and skip the diff. Once this
   chunk is verified, its `## Verified Commit Hash` is the baseline the *next* UI chunk
   re-renders. The token/craft review in pass 1 still runs in full; only the drift comparison is
   skipped.

## Findings Destination

Every finding this agent surfaces — token violation, craft defect, or unexplained cohesion drift
— is appended to CHUNK.md's `## Findings Ledger` (`templates/CHUNK.template.md`) by the
orchestrator, returned in the same flat `{ findingId, lens: 'design', description, citation,
severity }` shape (see "Dispatch Template" above) and carrying the same stable-ID (`F1`, `F2`,
...) and disposition (`fixed` / `deferred` / `refuted`) shape the fidelity/visibility/undo lenses
already use. A finding never cites a screenshot path: the screenshots are deleted, and
`boardsmith-pipeline ledger-check` refuses a cited capture that is not committed (`state-machine.md`).
Cite the `DESIGN.md` section and the code that breaks it, and name the tier and theme the defect
shows at (`compact`, dark). This is not a separate ledger
and not a separate repair track — `build/repair.md`'s fix-or-refute-with-citation loop and
round-bound enforcement apply identically to a design-review finding.
