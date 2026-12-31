# Test — The Verification Sequence + A11y Floor

This step proves the chunk `build` just wrote actually works, in the GENERATED game project (not
BoardSmith's own repo). Its command outputs — pass/fail, violation lists — are what route this
chunk back to `build` if anything fails; this step does not re-read chunk sources to interpret a
failure, only the tool output the commands themselves produce.

## The Ordered Sequence (non-reorderable, stop-on-failure)

Run the following as ONE numbered sequence immediately after `build` completes. Do not skip
steps, do not reorder them, and do not treat an earlier step's pass as license to skip a later
one. The type check is not a step of its own: it is part of the last step, `npx boardsmith verify
--chunk <slug>`, which runs it with the chunk's tests and records the result. The build,
`boardsmith validate` and `boardsmith verify`'s verbs check run when the chunk lands on `main`, not here;
the whole suite runs here once, in item 4, with the engine's own checks. A failure at any step STOPS the sequence with an actionable message (what failed, the exact
error, what to fix) — never proceed past a failing step assuming a later step will "catch it
anyway." A failing step routes this chunk back to `build` ("Failures Loop Back to `build`"
below); it does not get silently worked around here.

1. **Sandbox lint** — `npx boardsmith lint`. Its `error` findings are the hard gate; its warnings are
   informational, not a `test`-step failure.

2. **Chunk unit/integration tests — the red-to-green check.** These tests are NOT authored here:
   they are the files CHUNK.md's `## Spec Manifest` lists. `build/spec.md` wrote most of them from
   the approved interpretation and observed every one of them FAILING before any implementation
   existed, and `build` wrote the code that makes them pass. A row can also come later: a regression
   test `build` wrote and saw fail before its fix, or a measurement test `repair` wrote and saw fail
   before its cap (`build/spec.md` "Persistence"). This step re-runs them and requires them all
   GREEN. Run them with `npx boardsmith test <pattern>`, naming this chunk's test files.
   Generated projects carry no npm scripts on purpose: `npx boardsmith test`
   is the one way to run a game's tests, so `npm test` will fail with "Missing script".

   Two failure modes here are NOT ordinary red-routes-to-`repair` and must be surfaced instead of
   fixed in place:

   (a) **A `spec` test is missing.** Cross-check the run against CHUNK.md's `## Spec Manifest`: a
       claim that had a test at `spec` time and has none now means a test was deleted rather than
       satisfied. That is a `build/build.md` "Never edit a spec test to make it pass" violation —
       restore the test and route the chunk back to `build`, never accept the shorter suite.

   (b) **A `spec` test's assertion changed.** `git diff 'HEAD^{/^chunk-<slug>/step-spec}' -- <test files>`
       shows what `build` did to the tests it was supposed to satisfy. `chunk-<slug>/step-spec` is a
       commit subject, not a ref: `HEAD^{/^...}` names the newest commit on this branch whose message
       starts with it. New tests appended are
       expected and fine; a changed expected value, a loosened matcher, or a removed case in a
       `spec`-authored test is the same violation as (a). Route back to `build`.

   Both checks are cheap and they are the only thing standing between "the tests pass" and "the
   tests still test what `ask` approved."

   (c) **The tests can fail — run `npx --no-install boardsmith-pipeline test-step-check <slug>`.** A green suite says the
       tests pass; it does not say they would catch a regression. Run this command once the chunk's
       tests are green. It exits non-zero on any finding, and a non-zero exit is a failure of this
       step like any other: route the chunk back per "Failures Loop Back to `build`". There is no
       flag that skips part of it, and its findings are never argued away in prose. It checks the
       Spec Manifest against the tests, that every move the chunk adds is
       dispatched through the engine, and, by mutating the chunk's lines, that every test and every claim can fail: write
       the tests to `build/spec.md` "Tests That Can Fail" and its "Persistence" rules. A move the
       chunk adds is a key of `moves` in `rules.game({ ... })` (or `rules.world({ ... })`) that one
       of the chunk's commits added, so list the moves by name in that call. It counts as dispatched
       by `table.play(seat, 'move', picks)` from `@boardsmith/engine/stepped/testing` (`world.play` for a
       world), or by a helper of the project's own under `tests/` that passes the name to one, with
       the name a literal the check can trace: written there, or read from an `it.each` row, a
       `for...of`, `forEach`, `map` or `flatMap` over a literal list, a field of an object literal,
       or either branch of a conditional. It runs one vitest process per mutant, so it takes
       minutes on a large chunk; let it finish.

       A finding here goes back to `build` (or to `spec`, when the fix is a test that pins the claim
       properly), never to an edit of the Spec Manifest that makes the row claim less. The two
       manifest edits a finding asks for are removing a row that names a guard (that row never
       belonged there, and the guard's scans still run in the full suite) and adding a row for a new
       test file that runs the game, with `RED Observed: yes` only once its tests were seen failing.

   (d) **The landing's mutation check — run `npx boardsmith mutate --base main`.** Landing runs it
       too (`state-machine.md` "Branches and Landing"), and it measures something else than (c): it breaks a
       sample of every changed line under `src/`, the board's included, and runs the unit tests that
       import each file. Run it here, once (c) passes, so a chunk never passes this step and then
       fails at landing. A non-zero exit routes the chunk back per "Failures Loop Back to `build`",
       naming each line it lists.

3. **Worked-example tests** — this chunk's cited worked examples become executable
   tests as part of this same build, generated and immediately run, never left as a one-time
   seed for hand-written tests to accumulate by hand. Run these sub-steps in order, citing the
   real commands below — never compose their output by hand:

   (a) Run `npx --no-install boardsmith-pipeline verify-example-replay --project <dir> --chunk <this chunk's slug> --json`
       to enumerate this chunk's cited rulebook slices and obtain each pending slice's
       extraction dispatch payload (`extractionPayload`).

   (b) For each pending slice, dispatch that slice's `extractionPayload` UNCHANGED to a subagent
       of the `judgement` role (`npx --no-install boardsmith-pipeline agent judgement`, `routing.md`; a
       `### Dispatch N` entry, `Work: extract-example <slice>`, in the chunk's run log) carrying
       `${CLAUDE_SKILL_DIR}/../bs-shared/verify/extract-example.md`'s
       `BS-EXAMPLE-EXTRACT-V1` handshake, and save its return to a file UNCHANGED — the one
       `{ "examples": [...] }` object that contract returns. Never unwrap it or rebuild it.

   (c) Run `npx --no-install boardsmith-pipeline verify-example-translate --project <dir> --chunk <this chunk's slug>
       --slice-path <that slice> --extraction <that return file> --json` to obtain one translation
       dispatch payload per extracted example. This command is the ONLY source of those bytes:
       never compose a translation prompt by hand.

   (d) Dispatch each returned `payloads[].translationPayload` UNCHANGED and SEPARATELY to a
       second subagent of the `judgement` role (`npx --no-install boardsmith-pipeline agent judgement`;
       `Work: translate-example <example id>` in the run log) carrying `translate-example.md`'s
       `BS-EXAMPLE-TRANSLATE-V1` handshake.
       Two separate dispatches, never one combined pass — a combined pass would let the model
       work backward from code it can already see, producing agreement with itself rather than a
       real test of the printed example. Save the slice's returns to ONE file: a JSON object
       that files each return, unchanged, under the `exampleId` its payload came with —
       `{ "<exampleId>": <that example's return>, ... }`.

   (e) Record both files through exactly ONE `npx --no-install boardsmith-pipeline verify-example-record --project <dir>
       --chunk <this chunk's slug> --slice-path <p> --extraction <f> --translations <f>` invocation
       per SLICE. It replaces everything the ledger held for that slice, leaving other slices alone.
       It records each example as `example-inconsistent`, `unexecutable` (with the translator's
       named reason — later chunks citing the slice automatically re-evaluate `deferred-to-later-chunk`
       and other build-dependent `unexecutable` verdicts), or `not-run` carrying the test the
       translator wrote.
       A slice whose extraction returned `{ "examples": [] }` is recorded too, with `{}` as its
       translations file (steps (c) and (d) have nothing to do for it): the ledger then records it
       as having no worked examples, and (a) stops reporting it pending until the lines the
       extractor reads change. A slice (a) reports `notDispatchable` has nothing to extract and
       is not pending; skip it.

   (f) Run `npx --no-install boardsmith-pipeline verify-example-emit --project <dir> --chunk <slug>` to write this chunk's
       single generated test file from the ledger, then `npx --no-install boardsmith-pipeline verify-example-run --project
       <dir> --chunk <slug>`, which runs that file with the project's own vitest and records each
       `not-run` example as `agrees` (its test passed) or `disagrees` (it failed, with the failure
       as the observed outcome).
       Both refuse while a recorded example no longer sits on the slice line whose text it
       recorded. When the text only moved, run `npx --no-install boardsmith-pipeline ingest-check`, which moves the
       record to its new line, then emit and run again. When the text is gone, (a) reports that
       slice pending again: record it again from (b).
       The recorded verdict comes from actually running the emitted test,
       never from the translator's own `verdictHint`, which is a model's guess, not an observation. A test that
       is skipped or a file that fails to load is refused, not recorded: re-dispatch that
       example's translator, record again, emit, and run again.

   (g) A `disagrees` result is BUILD-BLOCKING and routes this chunk back to `build`, the same way
       every other step in this ordered sequence does (see "Failures Loop Back to `build`"
       below) — this is deliberately asymmetric with `bs-verify-game`'s own worked-example check,
       which is advisory: in build, the chunk was JUST written to satisfy those exact slices, so a
       mismatch here is precisely the drift this step exists to catch, not a staleness question a
       verify pass has to weigh separately. Once `build` has fixed the code, run
       `npx --no-install boardsmith-pipeline verify-example-run --chunk <slug>` again; the emitted file does not change, so it needs no
       re-emit.

   (h) An `unexecutable` or `example-inconsistent` result is NOT a build failure; the ledger
       keeps its verdict. Put an `example-inconsistent` finding to the designer as a rules
       question. When the answer would change what this chunk builds, send the chunk back to
       `ask`: uncheck `ask`, `spec` and `build` on its Step Checklist and park it there per
       `build/ask.md` "Parking the Chunk on a Rules Question", so the answer goes through `ask`'s
       write sequence, `spec` pins the ruled reading red, and `build` changes the code to it.
       Otherwise queue it as a pending `QUESTIONS.md` entry (`orchestrate/questions.md`) and
       carry on. Record an `unexecutable`
       finding with its own named reason. Never turn either into a passing test.
       An entry `verify-example-translate` reports under `notTranslated[]` was never dispatched
       for translation at all — record it as returned, never re-judge it here.

   (i) A chunk whose cited slices contain zero worked examples SKIPS this step and names the
       exemption explicitly in the generated test file's own comment, never a silent omission.

4. **The engine's checks: `boardsmith test`** — run `npx boardsmith test` with no file patterns,
   against the accumulated game. It runs the whole suite, every earlier chunk's tests with this
   one's, and once every test passes it runs the engine's own checks of the game, one line each:
   the manifest derives from the rules; random games at the fewest and the most seats the game
   takes find no hidden-information leak and no state over the host's size cap; every game saved
   under `tests/recordings/` replays to the position it recorded; the tutorial, when the game has
   one, plays through (`node_modules/@boardsmith/engine/docs/testing.md` "What `boardsmith test` checks by
   itself"). Real-time game (`boardsmith.json` `backend` is `"realtime"`): write the bounded
   input-log playthrough `realtime.md` "Tests" describes as well.

   These checks are the engine's, so write none of them by hand: do not reimplement a hand-rolled
   random-play loop, and do not add a test that only repeats what this run prints. A file pattern,
   `--watch` or `--changed` skips them, so this step always runs the bare command. A failing earlier
   chunk's test is this chunk's regression and routes back like any other failure. A leak names the
   move and the seat: the rules let what a seat cannot see change what it is offered or told, so
   the fix is in the rules (or in the schema's `see`), never in the check. A recording that no
   longer replays means this chunk changed what an earlier game's moves do: if the change is the
   approved interpretation, delete the file and record the game again in `npx boardsmith dev`;
   otherwise it is a regression. A rule that applies only under a game option the random games do
   not choose is covered by the chunk's own tests, started with `table(game, { seats, options })`.

   A random game that reaches a position where no seat has a move it can make, and the rules have
   not called `end`, fails as stuck. While a later chunk still has the next step or the ending to
   build, call `end({ draw: true })` where play runs out, and have that later chunk replace it.

5. **A11y floor (conditional on `ui: touches|major`)** — if this chunk's CHUNK.md `## ui:` tag
   is `touches` or `major`, run all five a11y floor items below as part of this same numbered
   sequence. A `ui: none` chunk skips this item entirely — it has no UI to check.

6. **The done gate: `boardsmith verify`**. Commit the chunk's work (`chunk-<slug>/step-test`,
   `state-machine.md` "Git Protocol"), then run `npx boardsmith verify --chunk <slug>`
   (`state-machine.md` "Git Protocol" says what it measures from). It runs the chunk's fast
   checks: the test files the chunk added or changed since it began, and typecheck. A chunk that
   added or changed no test file fails it, unless its Spec Manifest marks it exempt
   (`build/spec.md` "Exemptions"), which passes on typecheck alone. A real-time game's smoke test,
   the two-page control check `realtime.md` "Tests" describes, is not part of verify: it runs only
   on request, as `npx boardsmith smoke` (a machine without the browser of the game's Playwright runs
   `npx boardsmith install-browser` once). This step is not done until it exits zero on a clean
   tree; a failure routes the chunk back per "Failures Loop Back to
   `build`", using what each failed check names, and the gate runs again on the new commit. Never
   report this step, the chunk, or the suite as done or green without it: `chunk-signoff` refuses a
   chunk whose commit has no passing `verify --chunk <slug>` result, and any later step asks
   `npx boardsmith verify --check --chunk <slug>`.

## The A11y Floor — All Five Items

Real-time game (`boardsmith.json` `backend` is `"realtime"`): its controls are BoardSmith's, which
BoardSmith tests, so its floor is the one `realtime.md` "Tests" lists, in place of the five items
below.

Every `ui: touches|major` chunk's test step runs all five of these, every time, as executable
tests — never a manual visual pass. The Action Panel itself is BoardSmith's and BoardSmith tests
it; these items test what the chunk adds: `src/ui/Board.vue` and anything it imports.

Items 1, 2, 4 and 5 mount the board and assert what it does, so they go in the chunk's own test file
and its Spec Manifest row, where the mutation check shows they can fail. The scans (item 3's colour
grep and contrast assertion, and item 5's motion scan) read source as text, so they are guards
(`build/spec.md` "Tests That Can Fail"). They live in one guard file for the whole game,
`tests/guards/a11y-floor.test.ts`: the first UI chunk writes it, a later chunk extends it when it
adds a token pair, and never list it in the Spec Manifest. A chunk that writes or extends it names
it in its Build Manifest, whichever step made the edit: an earlier chunk's sign-off names the
guard, and `chunk-signoff` refuses a chunk whose commits changed it unnamed, since that edit would
void the earlier sign-off.

Every item that mounts the board mounts it the one way
`node_modules/@boardsmith/engine/docs/testing.md` "Testing a board" shows: `src/ui/Board.vue` beside the
real `ActionPanel`, both under one seat made with `createSeat` and `provideSeat` from
`@boardsmith/engine/stepped/ui`, whose table link answers from the rules (`nextPick` and `play` from
`@boardsmith/engine/stepped`), with `// @vitest-environment jsdom` on the file's first line. Start the
position from a `table(game, { seats, data })` of `@boardsmith/engine/stepped/testing`. Never fake the seat or
hand the board a made-up view: the board only ever gets the seat's view, and a hand-built one can
hold what the seat never sees.

1. **The board and the Action Panel agree.** For each move this chunk lets the board offer, a test
   presses the board's control and asserts the move's outcome in the rules' data, and a second
   asserts that the panel, once that move is started there, offers exactly the options the board
   marks as targets (`seat.isTarget`). Find the panel by `aria-label="Actions"` and its buttons by
   their text, never by class names. This is the Action Panel rule (`build/build.md`) as a test:
   every move stays in the panel, and the two never disagree. A board that only shows state
   asserts it renders the seat's view and offers no control.

2. **`axe-core` structural/semantic scan.** Mount the board and the Action Panel as above and run
   `axe-core` over the rendered output (`axe-core` and `jsdom` come with every new project):

   ```typescript
   // Mount WITH `attachTo: document.body` — axe.run() only scans nodes that are
   // in the document; a plain `mount` renders a DETACHED node and axe throws
   // "No elements found for include in page Context". Unmount in `finally` so the
   // node never leaks into the next test.
   const wrapper = mount(page, { attachTo: document.body });
   try {
     const results = await axe.run(wrapper.element);
     expect(results.violations).toEqual([]);
   } finally {
     wrapper.unmount();
   }
   ```

   Frame this scan as structural/semantic only — missing labels, invalid ARIA, duplicate IDs.
   `axe-core` does not evaluate color contrast under `jsdom`; contrast is covered separately by
   item 3 below, not by this scan.

3. **No-color-literal grep with a contrast assertion for new game-local token pairs.** Grep this
   game's `src/ui` source for hardcoded color literals (hex/rgb values outside the
   `--bsg-*` token system) and, for any new game-local foreground/background token pair this
   chunk introduces, assert its contrast ratio meets the WCAG threshold. This grep-plus-contrast-
   assertion is what actually catches contrast regressions — `axe-core` in `jsdom` does not. Both
   are scans, so they go in the guard file `tests/guards/a11y-floor.test.ts`, never in a Spec
   Manifest file.

4. **Real controls with game-semantic aria-labels; decorative glyphs `aria-hidden`.** Every
   interactive control this chunk adds is a real control — a `<button>`, or an element with
   `role`/`tabindex`/a `keydown` handler — never a `<div onclick>` with no keyboard path. Each
   carries an `aria-label` written in the game's own vocabulary (e.g. "Draw a card from the
   deck", not "Button 3"). Purely decorative glyphs or icons that carry no independent meaning
   are marked `aria-hidden`.

5. **Focus management + `prefers-reduced-motion` honored.** Confirm focus is never stranded —
   after a press on the board plays a move or starts one in the panel, focus lands somewhere
   sensible, never lost to `document.body` or left on a now-detached element. The page plays no
   animation of its own, so motion is whatever the board's CSS adds: every `transition` or
   `animation` in `src/ui` sits inside `@media (prefers-reduced-motion: no-preference)`, so a
   player who asked for reduced motion gets the state change without the animated transition.
   That is a scan of the source's styles, so it goes in the guard file
   `tests/guards/a11y-floor.test.ts` beside item 3's.

## Failures Loop Back to `build`

A failure at any step in the ordered sequence above — including any of the five a11y floor
items — routes this chunk back to `build`, in the same session; it does not advance to `audit`.

A failure is a failure of `build` at the role that did it: the first is retried once at that
role, and a second one goes one role up (`routing.md` "When a Step Fails: Once More at the Same
Role, Then One Role Up"). The build dispatch has
no check when it returns; its check is this step's verify. So the build's run log entry stays
`Outcome: pending` (with `Finished at: pending`) until this step's done gate answers, and is then
filled once: `Outcome: done` when it passes, or `Outcome: failed`, with the check that failed in
its Detail, when it does not. After a first failure, the next `build` goes to the same role again,
handed the failed check's output and recorded as a new `### Dispatch N` entry with
`Retry of: Dispatch N`, naming the failed build. After a second failure at `bounded`,
`npx --no-install boardsmith-pipeline agent bounded --escalate` names the `judgement` agent that takes the next `build`,
recorded the same way. When `build` has failed twice at `judgement` too, stop and put it to the
designer (in orchestrated mode, a `repair-triage` gate) and dispatch nothing more for it until
they answer.

Once every step above passes (and, for `ui: touches|major` chunks, all five a11y floor items
pass), this chunk is `Status: built` and goes to `audit`.
