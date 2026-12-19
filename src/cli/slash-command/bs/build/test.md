# Test — The Verification Sequence + A11y Floor (BUILD-06 / UIQ-03 / TEST-01)

Referenced by `build-chunk.md` Step 6 (`test`, last of the `{spec, build, test}` session step
group — see `state-machine.md` "Session Handoff Seams"). This step proves the chunk `build`
just wrote actually works, in the GENERATED game project (not BoardSmith's own repo). Its
command outputs — pass/fail, violation lists — are what routes this chunk on to `repair`
(Phase 145) if anything fails; this step does not re-read chunk sources to interpret a failure,
only the tool output the commands themselves produce.

## The Ordered Sequence (non-reorderable, stop-on-failure)

Run the following as ONE numbered sequence immediately after `build` completes. Do not skip
steps, do not reorder them, and do not treat an earlier step's pass as license to skip a later
one. The type check is not a step of its own: it is part of the last step, `boardsmith verify
--chunk <slug>`, which runs it with the chunk's tests and records the result. The build,
`boardsmith validate` and `boardsmith verify`'s verbs check run once, at publish, not per chunk;
the whole suite runs here once, in item 4, with the engine's own checks. A failure at any step STOPS the sequence with an actionable message (what failed, the exact
error, what to fix) — never proceed past a failing step assuming a later step will "catch it
anyway." A failing step routes this chunk to `repair`; it does not get silently worked around
here.

1. **Sandbox lint** — `boardsmith lint`. Its errors are the hard gate: the AST sandbox rules that
   keep the rules deterministic and the game away from the network, the filesystem and `eval`.
   Its warnings and notes are informational, not a `test`-step failure. The rules are the ones
   `src/cli/lib/sandbox-scan.ts` runs for both `boardsmith validate` and `boardsmith lint`; do not
   reimplement or duplicate that scan; cite it and run the real command. The engine also throws on
   `Math.random`, `Date.now` and timers when a test or `boardsmith dev` runs the rules, but lint
   finds them in code no test reaches.

2. **Chunk unit/integration tests — the red-to-green check.** These tests are NOT authored here:
   they are the files CHUNK.md's `## Spec Manifest` lists. `build/spec.md` wrote most of them from
   the approved interpretation and observed every one of them FAILING before any implementation
   existed, and `build` wrote the code that makes them pass. A row can also come later: a regression
   test `build` wrote and saw fail before its fix, or a measurement test `repair` wrote and saw fail
   before its cap (`build/spec.md` "Persistence"). This step re-runs them and requires them all
   GREEN. Run them with `boardsmith test <pattern>`, naming this chunk's test files.
   Generated projects carry no npm scripts on purpose: `boardsmith test`
   is the one way to run a game's tests, so `npm test` will fail with "Missing script".

   Two failure modes here are NOT ordinary red-routes-to-`repair` and must be surfaced instead of
   fixed in place:

   (a) **A `spec` test is missing.** Cross-check the run against CHUNK.md's `## Spec Manifest`: a
       claim that had a test at `spec` time and has none now means a test was deleted rather than
       satisfied. That is a `build/build.md` "Never edit a spec test to make it pass" violation —
       restore the test and route the chunk back to `build`, never accept the shorter suite.

   (b) **A `spec` test's assertion changed.** `git diff chunk-<slug>/step-spec -- <test files>`
       shows what `build` did to the tests it was supposed to satisfy. New tests appended are
       expected and fine; a changed expected value, a loosened matcher, or a removed case in a
       `spec`-authored test is the same violation as (a). Route back to `build`.

   Both checks are cheap and they are the only thing standing between "the tests pass" and "the
   tests still test what `ask` approved."

   (c) **The tests can fail — run `boardsmith-pipeline test-step-check <slug>`.** A green suite says the
       tests pass; it does not say they would catch a regression. Run this command once the chunk's
       tests are green. It exits non-zero on any finding, and a non-zero exit is a failure of this
       step like any other: route the chunk back per "Failures Loop Back to `build`". There is no
       flag that skips part of it, and its findings are never argued away in prose. It enforces
       six rules, each of which a real build run broke while its suite was green:

       - **Every Spec Manifest claim names a test that exists.** Each `## Spec Manifest` row names a
         test file on disk with `RED Observed: yes`, and for every claim the row lists, a test in
         that file that is not skipped cites the claim (`claim N` in its title or in a comment
         directly above it). Every live `## Interpretation` claim is listed by some row. A row that
         claims coverage no test gives is a false record, not a formatting slip.
       - **Every move the chunk adds is dispatched through the engine** in at least one of the
         chunk's tests. A move the chunk adds is a key of `moves` in `rules.game({ ... })` (or
         `rules.world({ ... })`) that one of the chunk's commits added; the check compares the
         `moves` keys before and after each commit, so the moves must be listed by name in that
         call. It is dispatched by
         `table.play(seat, 'move', picks)` from `boardsmith/next/testing` (`world.play` for a
         world), or by a helper of the project's own under `tests/` that passes the move name to
         one, with the move's name a literal the check can trace to the call: written there, or
         read from an `it.each` row, a `for...of`, `forEach`, `map` or `flatMap` over a literal
         list, a field of an object literal (one handed to a helper too), or either branch of a
         conditional. A name that shadowing, a reassignment or any other computation hides does
         not count. Calling a move's `apply` or a rules function directly skips the engine's
         `who`, `when`, picks and `check`, so it does not count, and neither does a move only ever
         seen through `table.refusal`.
       - **No guard is called unreachable.** A line the chunk added that calls a guard unreachable
         ("unreachable", "should never happen", "can't happen") is a finding. Either the compiler
         proves it (an exhaustive check assigning to a `never`-typed variable, with no such
         wording), or it is reachable: make it a human-readable error that says what happened and
         what to do, and add a test that reaches it and asserts that message.
       - **Mutation: every claim and every test can fail.** The command makes small changes to the
         lines this chunk added (a flipped comparison, a negated condition, a removed statement, a
         return value replaced), tries a sample of at most 30 of them one at a time, seeded by what
         the mutants change so a re-run, or a commit that changes no code, tries the same ones, and
         runs the chunk's test files against each. In a
         `.vue` component that is its `<script>` blocks and the expressions of its template bindings,
         conditions and interpolations; event handlers and loops are not mutated. A test
         that survives every mutant asserts nothing the chunk's code controls, and a claim none of
         whose tests fail under any mutant has no real test; both are findings. A test is judged only by
         the sampled mutants in code it runs: one that runs changed code but none a sampled mutant is in
         is not judged, nor a claim only such tests cite. A sample can hold only breaks no test
         could see, so each test that passed under every sampled mutant in code it runs gets up to 10
         more mutants of the changed code it runs, the tests taking turns, the code fewest tests run
         first, and a mutant tried for one counts for every test that runs it. One
         that passes those too is a finding that lists the breaks it passed under (a break that timed
         out is left out). Look at each: assert the outcome of any that changes what the game does. A test that reads
         source as text (the a11y floor's scans below) can never fail under a mutant, so it is a
         guard (next rule). Mutants are served
         to vitest in memory, never written over the source. A mutant runs against only the test
         files that still hold a test no mutant has failed, and a pinning file runs alone, so each
         of those sets must pass on its own: the command runs each once unmodified, and when a test
         there fails, because it needs something another test file left behind, it stops and names
         that test. This runs one vitest process per
         mutant, so it takes minutes on a large chunk; let it finish.
       - **A guard holds scans only.** A file under `tests/guards/` reads source as text (the a11y
         floor's scans below) and is never mutation-tested, so the Spec Manifest never lists it and a
         row naming one is a finding. A guard the chunk wrote or changed that runs the game's code is
         a finding too: one that imports a `.vue` component (a `?raw` import is text and is fine),
         `@vue/test-utils` or `boardsmith/next/testing`, dispatches a move, or makes any other
         import from the game's `src/` that does not end `?raw`, directly or through a
         support file under `tests/`. The one exception is literal constants under `src/ui/`, such as
         a TypeScript palette whose colours a contrast check needs: a guard may import names written
         out as literal data (strings, numbers, arrays and objects of them) and types, from a module
         that runs nothing when it loads. A function from that module is code. A test that runs the
         game belongs in the chunk's own test file, where the mutation check shows it can fail.
       - **A new test file that runs the game is a Spec Manifest row.** Every test file the chunk
         created anywhere in the project that runs the game's code (by the same measure as a guard
         above), at any step, spec, build or repair, is a `## Spec Manifest` row, or the mutation
         check never runs it and nothing shows it can fail. A regression test build writes and a
         measurement test repair writes are rows like any other. Moving an earlier chunk's test file
         (or deleting it and writing a similar one) counts as creating a new file: the new path is
         this chunk's. The exemptions are the generated
         `tests/examples/<slug>.examples.test.ts`, a game saved from `boardsmith dev` under
         `tests/recordings/` (JSON, replayed by item 4, not a test file), a measurement harness under
         `design/chunks/<slug>/evidence/` (`state-machine.md` "Project Layout"), scan-only guards
         under `tests/guards/`, and an earlier chunk's test file this chunk edits in place. A file
         that only reads source as text is not a row: it belongs under `tests/guards/`. A row must
         have its red observed, with one exception: an exempt chunk that pins an earlier chunk's
         behaviour lists that test as its own row with Claims Covered `none (regression)`, excused
         from the observed red because the behaviour already exists, so its RED Observed reads
         `n/a` only. It is still mutation-tested, on the game code its test runs rather than only
         the chunk's own lines, which cannot reach that behaviour: code under `src/` its tests ran,
         measured with coverage (a mock is mutated only as far as it lets the real code run), at
         most 100 mutants per row, code fewer of its tests run first, chosen the same way every
         run. A test in that row is credited only when a mutant makes an assertion of its own fail
         (an `expect`, `assert`, `toThrow` or snapshot failure); one that fails only because the
         broken game code threw is not, since every pin runs setup (`build/build.md`).
         `.not.toThrow` earns credit only when it wraps the pinned move or behaviour. Note that
         wrapping the game's setup in it is still a setup-only test, not a pin. Nothing else is
         excused.

       A finding here goes back to `build` (or to `spec`, when the fix is a test that pins the claim
       properly), never to an edit of the Spec Manifest that makes the row claim less. The two
       manifest edits a finding asks for are removing a row that names a guard (that row never
       belonged there, and the guard's scans still run in the full suite) and adding a row for a new
       test file that runs the game, with `RED Observed: yes` only once its tests were seen failing.

3. **Worked-example tests (TEST-01)** — this chunk's cited worked examples become executable
   tests as part of this same build, generated and immediately run, never left as a one-time
   seed for hand-written tests to accumulate by hand. Run these sub-steps in order, citing the
   real commands below — never compose their output by hand and never restate their logic in
   this file's own prose:

   (a) Run `boardsmith-pipeline verify-example-replay --project <dir> --chunk <this chunk's slug> --json`
       to enumerate this chunk's cited rulebook slices and obtain each pending slice's
       extraction dispatch payload (`extractionPayload`).

   (b) For each pending slice, dispatch that slice's `extractionPayload` UNCHANGED to a subagent
       of the `judgement` role (`npx --no-install boardsmith-pipeline agent judgement`, `routing.md`; a
       `### Dispatch N` entry, `Work: extract-example <slice>`, in the chunk's run log) carrying
       `${CLAUDE_SKILL_DIR}/../bs-shared/verify/extract-example.md`'s
       `BS-EXAMPLE-EXTRACT-V1` handshake, and save its return to a file UNCHANGED — the one
       `{ "examples": [...] }` object that contract returns. Never unwrap it or rebuild it.

   (c) Run `boardsmith-pipeline verify-example-translate --project <dir> --chunk <this chunk's slug>
       --slice-path <that slice> --extraction <that return file> --json` to obtain one translation
       dispatch payload per extracted example. This command is the ONLY source of those bytes:
       never compose a translation prompt by hand here, and never restate the project's exported
       API surface in this file's own prose — that surface and this chunk's scope / deferred later
       chunks (for `deferred-to-later-chunk`) are collected mechanically inside the command above,
       never duplicated in this skill's text.

   (d) Dispatch each returned `payloads[].translationPayload` UNCHANGED and SEPARATELY to a
       second subagent of the `judgement` role (`npx --no-install boardsmith-pipeline agent judgement`;
       `Work: translate-example <example id>` in the run log) carrying `translate-example.md`'s
       `BS-EXAMPLE-TRANSLATE-V1` handshake.
       Two separate dispatches, never one combined pass — a combined pass would let the model
       work backward from code it can already see, producing agreement with itself rather than a
       real test of the printed example. Save the slice's returns to ONE file: a JSON object
       that files each return, unchanged, under the `exampleId` its payload came with —
       `{ "<exampleId>": <that example's return>, ... }`.

   (e) Record both files through exactly ONE `boardsmith-pipeline verify-example-record --project <dir>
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

   (f) Run `boardsmith-pipeline verify-example-emit --project <dir> --chunk <slug>` to write this chunk's
       single generated test file from the ledger, then `boardsmith-pipeline verify-example-run --project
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
       below) — this is deliberately asymmetric with `/bs-verify-game`'s own worked-example check,
       which is advisory: in build, the chunk was JUST written to satisfy those exact slices, so a
       mismatch here is precisely the drift this step exists to catch, not a staleness question a
       verify pass has to weigh separately. Once `build` has fixed the code, run
       `boardsmith-pipeline verify-example-run --chunk <slug>` again; the emitted file does not change, so it needs no
       re-emit.

   (h) An `unexecutable` or `example-inconsistent` result is NOT a build failure. Route an
       `example-inconsistent` finding to the designer via `## Open Rules Gaps`; record an
       `unexecutable` finding with its own named reason. Never turn either into a passing test.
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
   one, plays through (`node_modules/boardsmith/docs/testing.md` "What `boardsmith test` checks by
   itself"). Real-time game (`boardsmith.json` `backend` is `"realtime"`): write the bounded
   input-log playthrough `realtime.md` "Tests" describes as well, and run its smoke spec with
   `npx boardsmith smoke`.

   These checks are the engine's, so write none of them by hand: do not reimplement a hand-rolled
   random-play loop, and do not add a test that only repeats what this run prints. A file pattern,
   `--watch` or `--changed` skips them, so this step always runs the bare command. A failing earlier
   chunk's test is this chunk's regression and routes back like any other failure. A leak names the
   move and the seat: the rules let what a seat cannot see change what it is offered or told, so
   the fix is in the rules (or in the schema's `see`), never in the check. A recording that no
   longer replays means this chunk changed what an earlier game's moves do: if the change is the
   approved interpretation, delete the file and record the game again in `boardsmith dev`;
   otherwise it is a regression. A rule that applies only under a game option the random games do
   not choose is covered by the chunk's own tests, started with `table(game, { seats, options })`.

   A random game that runs out of moves before the game ends is not a failure: a game whose ending
   a later chunk builds simply stops. So nothing here needs a declared resting point, and no rest
   is recorded for a later chunk to remove.

5. **A11y floor (conditional on `ui: touches|major`)** — if this chunk's CHUNK.md `## ui:` tag
   is `touches` or `major`, run all five a11y floor items below as part of this same numbered
   sequence. A `ui: none` chunk skips this item entirely — it has no UI to check.

6. **The done gate: `boardsmith verify`**. Commit the chunk's work (`chunk-<slug>/step-test`,
   `state-machine.md` "Git Protocol"), then run `npx boardsmith verify --chunk <slug>`
   (`state-machine.md` "Git Protocol" says what it measures from). It runs the chunk's fast
   checks: the test files the chunk added or changed since it began, and typecheck, without
   stopping at the first failure, and writes the result for this commit to
   `.boardsmith/verify/<commit>.json`. A chunk that added or changed no test file fails it,
   unless its Spec Manifest marks it exempt (`build/spec.md` "Exemptions"), which passes on
   typecheck alone. The full suite, build, validate and the verbs check run once, at publish,
   as `boardsmith verify`; the full suite also runs in item 4 above, and is the regression check
   that a chunk did not break an earlier chunk's tests. `boardsmith-pipeline chunk-merge` runs only the
   merged chunk's fast checks on the combined tree, not the full suite. This step is not done until
   it exits zero on a clean tree; a failure routes the chunk back per "Failures Loop Back to
   `build`", using what each failed check names, and the gate runs again on the new commit. Never
   report this step, the chunk, or the suite as done or green without it: `chunk-signoff` refuses a
   chunk whose commit has no passing `verify --chunk <slug>` result, and any later step asks
   `npx boardsmith verify --check --chunk <slug>`.

## The A11y Floor — All Five Items (UIQ-03)

Real-time game (`boardsmith.json` `backend` is `"realtime"`): its controls are BoardSmith's, which
BoardSmith tests, so its floor is the one `realtime.md` "Tests" lists, in place of the five items
below.

Every `ui: touches|major` chunk's test step runs all five of these, every time, as executable
tests — never a manual visual pass. The Action Panel itself is BoardSmith's and BoardSmith tests
it; these items test what the chunk adds: `src/ui/Board.vue` and anything it imports.

Where each test lives decides whether `boardsmith-pipeline test-step-check` can pass. Items 1, 2, 4
and 5 mount the board and assert what it does, so they go in the chunk's own test file and its Spec
Manifest row, where the mutation check shows they can fail. The scans (item 3's colour grep and
contrast assertion, and item 5's motion scan) read source as text, so no change to the code can make
them fail, and in a manifest file the mutation check reports every one. They live in one guard file
for the whole game, `tests/guards/a11y-floor.test.ts`: the first UI chunk writes it, a later chunk
extends it when it adds a token pair, and never list it in the Spec Manifest. A chunk that writes or
extends it names it in its Build Manifest, whichever step made the edit: an earlier chunk's sign-off
names the guard, and `chunk-signoff` refuses a chunk whose commits changed it unnamed, since that
edit would void the earlier sign-off. A chunk's fast checks run it when the chunk added or changed
it; the full suite, at every `chunk-merge` and at publish, runs it always. A guard holds scans
only; a test that mounts a component or cites a claim belongs in the chunk's test file. A guard
reads the game's source with `readFileSync`, an import ending `?raw`, or `import.meta.glob` with
`query: '?raw'`; the one game module it may import is literal constants under `src/ui/`, such as
the palette a contrast check reads (rule list above).

Every item that mounts the board mounts it the one way
`node_modules/boardsmith/docs/testing.md` "Testing a board" shows: `src/ui/Board.vue` beside the
real `ActionPanel`, both under one seat made with `createSeat` and `provideSeat` from
`boardsmith/next/ui`, whose table link answers from the rules (`nextPick` and `play` from
`boardsmith/next`), with `// @vitest-environment jsdom` on the file's first line. Start the
position from a `table(game, { seats, data })` of `boardsmith/next/testing`. Never fake the seat or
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
items — routes this chunk back to `build` (still session group 2, `{spec, build, test}`); it does not
advance to `audit`. `test` and `build` stay in the same group specifically so a failing test can
be fixed without a session handoff in between.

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

## Downstream Shape (cite, never restate)

Once every step above passes (and, for `ui: touches|major` chunks, all five a11y floor items
pass), this chunk is `Status: built` and ready for the `{audit, repair}` step group — authored in
Phase 145. This file does not restate that group's structure.
