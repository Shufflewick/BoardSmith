# Build — Writing the Code (BUILD-05)

Referenced by `build-chunk.md` Step 5 (`build`, second of the `{spec, build, test}` session step
group — see `state-machine.md` "Session Handoff Seams"). This is the step that actually writes
code: everything through `ask` produced an approved, plain-language design; `spec` turned that
design into executable tests and observed them FAILING; `build` turns them GREEN with working
BoardSmith source for this one chunk, and nothing beyond it.

## Where the Code Goes

The game is written with `boardsmith/next` only (`node_modules/boardsmith/docs/getting-started.md`,
`rules.md`, `kit.md`, `ui.md`, `testing.md`):

- **Rules** live in `src/rules/index.ts`, which exports `game` from `rules.game({ ... })`. Other
  rules modules may sit beside it in `src/rules/`, imported by it. Everything the game remembers is
  a field of the schema, with who may see it; rules keep no state anywhere else.
- **The board**, when the chunk has one, is `src/ui/Board.vue`, the one board component BoardSmith
  mounts, reading the seat through `useSeat` from `boardsmith/next/ui`. It gets only the seat's
  view, so it cannot show what the seat may not see. With no board the page is the Action Panel and
  a listing of the seat's view, so a chunk with no UI of its own is still playable.
- **Art and fonts** go in `public/` and are named by a relative path (`cards/ace.png`, never
  `/cards/ace.png`): the page is served from a folder on the platform, and `boardsmith validate`
  fails a build that names a `public/` folder by an absolute path. A remote image must be declared
  in `boardsmith.json`'s `imageSources`.

## The Green Step — the target is `spec`'s failing tests

`build` does not decide what "done" means for this chunk; `build/spec.md` already did, as
executable tests that currently fail. This step writes the minimum real implementation that makes
every one of them pass, replacing the signature-only stubs `spec` left behind (each stub's body is
a single `throw` naming the chunk — a stub surviving into this step's output is unfinished work,
not a design choice).

**Never edit a spec test to make it pass.** Not to loosen an assertion, not to delete a case, not
to relax an expected value. A `spec` test encodes an ask-approved claim from `## Interpretation`;
if the test is genuinely wrong, then the claim behind it is wrong, and that is an interpretation
change — surfaced to the user per the batched-question model (`build/ask.md` "Ask Triple-Gate"),
never settled inside `build`. This is the same "surface, don't unilaterally decide" boundary the
restructuring gate below enforces for code shape, applied to the definition of correct behavior.
An implementation edited until the test passes is the point of this pipeline; a test edited until
the implementation passes is its exact inversion.

Adding NEW tests here is fine and expected: regression tests for a bug found mid-build, edge cases the
implementation reveals. The rule constrains changing `spec`'s tests, not growing the suite. Where a
new test goes decides whether `boardsmith-pipeline test-step-check` passes, because only Spec Manifest files
are mutation-tested (`build/test.md` item 2(c)):

- **A test you can see fail** (a regression test written before the fix, run red against the bug)
  may go in a new test file of this chunk under `tests/`, never in `evidence/`: a repro that proves a
  fix is a regression test (`state-machine.md` "Project Layout"). A new test file that runs the game's code is a new
  Spec Manifest row: its Claims Covered lists the claims it pins, or `none (regression)`, and
  its RED Observed reads `yes` once you have run it and seen it fail. Add the row in the same edit
  that adds the file.
- **A test you cannot see fail** (an edge case of code already written and already right) goes in
  an existing Spec Manifest file of this chunk, appended, never in a new file: a row claims an
  observed RED, and there was none to observe. An exempt chunk has no such file: it adds the test
  in a new file as its own row with Claims Covered `none (regression)`,
  `| <file> | none (regression) | n/a |`, since with the `| exempt |` row it adds no game behaviour of
  its own and the test pins an earlier chunk's. That row alone is excused from `RED Observed: yes`,
  because the behaviour already exists: its RED Observed reads `n/a` only, never `pending` or `yes`.
  The mutation check still runs it, so it must be able to fail. The chunk's own lines cannot reach
  an earlier chunk's behaviour, so `boardsmith-pipeline test-step-check` breaks the game code the test runs
  instead: it runs the file once with coverage and mutates only code under `src/` that the file's
  tests actually ran (what a mock lets run is decided by that, not by the `vi.mock` call: an
  automock's functions never run, a spy's do). A big game gives thousands of places to
  break, so it takes at most 100 mutants per such row, the same ones every run, shared between the
  file's tests: each test still passing takes a turn on the next place it runs, lines this chunk
  changed first, then code fewer of the file's tests run before setup they all share, then code that
  runs only while the file loads. A module the check cannot read is skipped and named. A test in
  such a row is credited only when a mutant makes one of its own assertions fail: an `expect` or
  `assert` on an outcome, an `expect(() => ...).toThrow` (or `.not.toThrow`, `rejects`), or a
  snapshot mismatch. `.not.toThrow` earns credit only when it wraps the pinned move or behaviour.
  Note that wrapping the game's setup in it is still a setup-only test, not a pin. A test that fails
  only because the broken game code threw is not credited,
  since every pin runs the game's setup and a thrown error shows only that the code ran; nor is a
  failed `expect.assertions(n)` count. When a test survives, the finding says how many places it
  ran and how many were broken. Assert the outcome the pinned behaviour produces: a test that only
  runs setup, or asserts a constant, is not a pin.
- A scan that only reads source as text goes in `tests/guards/`, never in a row.

## Light path: `build` writes the exempt row

A `light` chunk (the light path in `state-machine.md` "Step Names") has no
`spec` step, so there are no failing tests to turn green and no Spec Manifest yet. It adds no new
game behaviour, so `build` writes its `## Spec Manifest` as the one row
`| exempt | <reason> | n/a |` (`build/spec.md` "Exemptions"), in the same commit as the code. The
reason must not be empty: name why there is no new behaviour (an asset swap, a restyle, a copy
change). The only other rows allowed beside it are `none (regression)` rows (above); an exempt row
beside any other row, or with no reason, is refused by `boardsmith-pipeline test-step-check` and
`boardsmith verify --chunk <slug>`. If the chunk turns out to need new behaviour, stop: that is a
re-proposal on the full ceremony, not an exempt row.

## Fresh-Context Exception (one of the two steps allowed to read raw slices)

Every other step in this pipeline restates the Context-Economics Hard Rule
(`build-chunk.md` "Context-Economics Hard Rule") — the orchestrator never reads rulebook slices,
docs, or generated code itself, only the structured summaries a subagent returns. `spec` and
`build` are the two exceptions: a fresh-context executor (a dispatched subagent of the step's role,
`judgement` for `spec` and `bounded` for `build`, per `routing.md`) reads this chunk's cited raw rulebook slices directly, in addition to the approved
interpretation already settled in CHUNK.md. Two dual inputs, never one alone:

1. **The chunk's cited raw rulebook slices** — the actual `rulebook/NN-topic.md` text this
   chunk's citations point at, read fresh, not re-derived from memory of what `investigate`'s
   claims said about them.
2. **The approved interpretation** — CHUNK.md's `## Interpretation` and `## Visibility
   Declaration` sections, settled and gated by `ask` (`Status: approved` on disk).

The approved interpretation is design layered on top of the raw slice, never a replacement for
it: the interpretation tells you what the rulebook *means* for this chunk; the raw slice is what
it *says*. Building from the interpretation alone risks silently reproducing any residual gap
between the two; reading both together is what this fresh-context exception exists to allow.

## Extends, Never Restructures

The build step extends rather than restructures existing code — adds files, adds functions, adds
cases to an existing switch, adds fields to an existing type. It does not restructure verified
code: renaming
an existing export, splitting an existing file, or changing an existing function's signature in a
way that ripples beyond this chunk's own new code is a restructuring change, not an extension.
Restructuring verified code requires a user gate — stop, name the concrete restructuring needed
and why the chunk cannot proceed without it, and get explicit approval before making the change.
Do not make architectural calls unilaterally mid-build; a build session that discovers it needs to
restructure something is exactly the situation this gate exists for.

The same surface-don't-fabricate posture applies to a load-bearing **rules** ambiguity discovered
mid-build (as opposed to an architectural one): if writing this chunk's code exposes a genuine gap
the rulebook and `RULINGS.md` do not settle, it is surfaced (queued per `state-machine.md`'s
batched-question model — see `build/ask.md` "Ask Triple-Gate (SKILLAUTO-02)"), never quietly
decided by the build step itself. `build` writes code from the interpretation `ask` already
gated; it does not re-litigate or unilaterally patch that interpretation when a fresh ambiguity
surfaces — the same "surface, don't unilaterally decide" boundary the restructuring gate above
enforces for code shape applies here to rules meaning.

## Boundaries — the agent controls the game board only

`build` writes the game's own source under this project — its rules and its board. It does
not control, patch, or configure the platform underneath it. Four rules, in the same pit-of-success
spirit as every other rule in this file — the right move (file the gap) is always the easy move,
the wrong move (patch or suppress) is always out of bounds:

1. **The agent controls the game board only.** Everything this step writes lives in the game's own
   project source. The platform the game runs on is not this chunk's concern and is never edited to
   make a chunk's build easier.
2. **`node_modules/boardsmith` is the client's BoardSmith, an installed copy or a link to their
   checkout — it is READ-ONLY and is NEVER patched or edited.** A change made there does not stay
   with this project: in a copy the next install throws it away, and through a link it silently
   mutates the client's actual library on disk. There is no scenario in which editing a file under
   `node_modules/boardsmith` is the correct move for a `build` chunk.
3. **A shortfall in the library is a library gap, and a library gap is FILED, never patched.** If
   this chunk's design needs something the library does not do, the correct action is to file the
   gap and build the chunk around the gap — never reach into
   `node_modules/boardsmith` to add or change the missing behavior yourself. **Filing means an
   entry in `FILINGS.md`** (`templates/FILINGS.template.md`), written the moment the gap is found,
   with what was expected, what happened, the smallest reproduction, and how this chunk works
   around it — the same append-as-made discipline `DECISIONS.md` gets below. A BoardSmith **bug**
   (the library not doing what it documents) files the same way, even when the game routes around
   it. From there `orchestrate/filings.md` owns getting it upstream to the BoardSmith issue
   tracker, with the designer's say-so — that is where a gap actually gets fixed, and a
   `/bs-build-game` run offers it automatically. Every filing made
   here is a durable ledger entry, not a one-off note: `build/close.md`'s Bookkeeping Sequence
   (SKILLAUTO-08) reconciles this filings/library-gap ledger against what each chunk actually
   changed and re-touches a filing when a later fix resolves or advances it — a filing recorded
   here is expected to stay accurate, not go stale once the code around it changes.
4. **Built-in BoardSmith UI must NEVER be suppressed.** If the Action Panel, the log or the page
   around the board cannot drive this chunk's game the way the design needs, that is a library gap
   to FILE, not a feature to switch off. Hiding or covering a built-in surface to route around a
   real limitation hides the gap instead of fixing it — filing it is the right path, and it must
   stay the easy one.

## Decisions — Append to DECISIONS.md

Any data-model or naming decision made while writing this chunk's code — a new field's name, a
new type's shape, which existing module a new function lives in — is appended to `DECISIONS.md`
as it is made, not batched up for later. This keeps the decision log accurate even if the session
crashes mid-build: whatever decisions were already made are already recorded.

## Per-File Build Manifest (crash/resume)

Fill CHUNK.md's existing `## Build Manifest` table row-by-row as each file is written — never
invent a new section, never restructure the `| File | Status |` header. Add a row (`written` or
`pending`) for each file this chunk touches, at build or any other step (a spec step's extension of
the shared guard `tests/guards/a11y-floor.test.ts` too, build/test.md "The A11y Floor"), and flip a row from `pending` to `written`
the moment that file is actually saved to disk, not in a batch at the end. A session that crashes
mid-build resumes by reading this table: any row still `pending` is unfinished work, any row
`written` is done and must not be redone or clobbered. This is the file-by-file resume signal
`state-machine.md`'s crash-resume discipline relies on for the `build` step specifically — it is
finer-grained than the step-level Step Checklist, because a single `build` step can span many
files.

Write each path in the File cell in backticks, one per path, comma-separated
(`` `src/rules/index.ts`, `tests/game.test.ts` ``), with any note after it in parentheses or after a
dash. Backticks inside a note are fine: nothing in a note is read as a path. A backticked path is
read whole, exactly as written, so a path with a space or a symbol (`` `my file.ts` ``,
`` `@scope/x.ts` ``) needs them. List every file on its own: a pattern (`` `tests/*.test.ts` ``) is
not expanded. Type accented letters in composed form (one character each, as git names files).
A path the commands cannot read whole, a pattern, a backticked name that is not a file path, or a
path with a decomposed accent is refused with a message naming the cell, never read in part.

## Test Script — Rewritten in Interaction Terms

This is the human playtest script, not the automated suite — `spec` owns the executable tests, this
section owns what a person clicks through.

Rewrite this chunk's test script (CHUNK.md's `## Playtest Test Script`) in actual interaction
terms once the real UI/controls exist — click targets, seat names, the literal sequence a human
plays through — replacing any earlier placeholder language written before the code existed. The
script must describe what is now really on screen, not what was planned.

## Git Protocol (cite, never restate)

Cite `state-machine.md` "Git Protocol" — commit at every step completion
(`chunk-<slug>/step-<name>`). The last commit before this step begins is `chunk-<slug>/step-spec`,
the RED anchor (failing tests + signature-only stubs, no implementation); the commit this step
produces at its end is `chunk-<slug>/step-build`, GREEN. Never conflate the two into one commit —
that erases the only durable evidence the tests preceded the code, and a session resuming mid-build
needs to tell "tests written, nothing implemented" from "some files written" from git history
alone. That is exactly what the per-file Build Manifest above makes explicit inside CHUNK.md as
well, alongside `spec`'s `## Spec Manifest`.

## Placeholders — UIQ-02 (cite DESIGN.md, never restate)

When a `ui: touches|major` chunk needs a component for which no final asset exists yet, follow
this chunk's `DESIGN.md` `## Placeholder Policy` verbatim — do not restate its rules here, cite
the section by name and apply it as written. In practice this means: the placeholder is built at
the asset's correct declared aspect ratio, styled with `DESIGN.md`'s own `--bsg-*` tokens, and
labeled so it never reads as "broken," only "not-yet-final."

The load-bearing guarantee this policy protects: asset arrival later replaces the placeholder's
fill only — the image, the texture, the icon — and never changes geometry or layout. A real asset
swap is a zero-layout-diff swap; if incorporating a real asset would require resizing or
repositioning anything, the placeholder's aspect ratio was declared wrong at design time and that
is a `DESIGN.md` correction (its own chunk), not something `build` improvises around.

### The Action Panel is complete, and the board never disagrees with it

Real-time game (`boardsmith.json` `backend` is `"realtime"`): the rule holds through its controls
and its one input state, as `realtime.md` "The Page and Its Controls" says; the rest of this
section is about moves and picks, which a real-time game has none of.

The Action Panel is on at all times, and every move a player can make is in the Action Panel:
BoardSmith lists every move the rules offer the seat there, with its picks, so the rules alone make
a playable game. A custom board control is IN ADDITION to the panel, never instead of it. The rule
runs one way: the board may show only state, or offer some of those moves, because a game starts
with the panel alone and gains its own board in stages. Whatever the board offers must also be in
the panel: it is a pick of a move the rules define, made through the seat (`seat.pick`, `seat.extend`, `seat.confirm`), never a
board-only move or a second copy of a rule in the board. Because the board and the panel share
one seat, a move started on the board shows in the panel and one started in the panel highlights
its targets on the board (`seat.isTarget`, `seat.isPicked`), so the board and the panel never show
different states. The panel is the keyboard and screen-reader path and the path that still works when a board
control is off-screen or not built yet — which, in a chunked build, is most controls most of the
time.

Expect the arrangement this produces: the custom board control AND the panel offering the same
choices beside it. That is the floor, not a duplicate to clean up. A chunk that reports the panel's
copy of a board control as a defect has misread this rule; the finding to raise instead is the two
surfaces DISAGREEING, which is a wiring bug in the board (state of its own instead of the seat's).

Never hide the panel: no move can be dropped from it, and there is no setting that turns it off.
Never CSS-hide the panel either, or cover it with the board: that leaves operable controls in
the tab order with nothing visible, which is strictly worse.

If the panel is CROWDED — many moves available at once, and the rare ones sitting as prominently as
the ones the player makes every turn — first check `who` and `when`: a move the rules do not offer
the seat now is not listed at all, and one offered but not allowed is greyed with its reason. Then
set `order` on the moves (lower first) so the common ones come first. Ordering hides nothing: every
move is still offered and still validated identically. Full rule in
`node_modules/boardsmith/docs/ui.md` "The rule: every move is in the Action Panel".

### Portrait one-thumb first and Turn 1 onboarding

Build every `ui: touches|major` chunk **portrait, one-thumb first** at 390×844 rather than
designing for desktop and shrinking it down (`node_modules/boardsmith/docs/ui.md`
"Playing on a Phone"):

- Size every interactive target to at least `--bsg-tap-min` (44px default, never below 24px) and
  keep primary controls within one-thumb reach.
- Keep zero horizontal overflow at 390×844 portrait: size the board from the screen's width and
  height so the board and the first moves of the panel fit together without scrolling.
- Provide **tap-to-zoom** inspection for cards and components with text so players read them with
  one tap, never by pinching or scrolling sideways.
- Author a one-sentence `firstTurnTip` (landed in the core-loop chunk and updated if Turn 1
  changes) so new players understand the goal and their first move immediately on Turn 1. Write it
  into `boardsmith.json` as `firstTurnTip`; `boardsmith validate` checks it.

## Downstream Shape (cite, never restate)

Once this chunk's files are all written (every Build Manifest row `written`) and the test script
reflects the real interaction, the next step in this same session group is `build/test.md` —
authored alongside this file, in Phase 144. This file does not restate that step's structure.
