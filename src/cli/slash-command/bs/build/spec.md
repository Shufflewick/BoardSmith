# Spec — Executable Tests First, Observed Failing

This is the step that turns the ask-approved interpretation into **executable, currently-failing
tests** — before a single line of this chunk's implementation exists. `build` then writes the code
that makes these tests pass; `test` runs the verification sequence on top of them.

The discipline in one line: **RED here, GREEN in `build`.** A test written after the code it tests
can only confirm what the code already does; a test written from the approved interpretation and
observed failing is the only kind that can prove the code does what the *rulebook* said. This step
exists so that guarantee is structural — enforced by a separate commit with no implementation in
it — rather than a habit each build session has to remember.

## Fresh-Context Dual Input (shared with `build`)

`spec` and `build` are the two steps exempt from the Context-Economics Hard Rule
(`build-chunk.md` "Context-Economics Hard Rule"): both read this chunk's cited raw rulebook slices
directly. `spec` reads the same two inputs `build/build.md` "Fresh-Context Exception" names, and
for the same reason — never one alone:

1. **The chunk's cited raw rulebook slices** — the actual `rulebook/NN-topic.md` text this chunk's
   citations point at, read fresh.
2. **The approved interpretation** — CHUNK.md's `## Interpretation` and `## Visibility
   Declaration`, settled and gated by `ask` (`Status: approved` on disk).

The interpretation tells you what the rulebook *means*; the raw slice is what it *says*. A test
written from the interpretation alone inherits any residual gap between the two — and unlike an
implementation bug, that gap survives into a permanently green test that pins the wrong behavior.

## One Test Per Numbered Claim (traceability)

Every numbered claim in CHUNK.md's `## Interpretation` gets at least one executable test, and every
test names the claim number it pins in its own title or a comment directly above it:

```typescript
// Claim 3: a player who cannot follow suit may play any card.
it('claim 3 — allows an off-suit play when the player holds no card of the led suit', () => {
  /* ... */
});
```

That naming is the traceability link the `audit` step and the sketch's final-acceptance coverage
check both read. A claim with no test is an uncovered claim — the chunk is not spec-complete, and
this step does not check off until every numbered claim is either covered or carries an explicitly
named exemption (see "Exemptions" below). Silently covering nine of ten claims is exactly the
failure this per-claim rule exists to make impossible.

## Driving the Game in a Test

Tests drive the game the way a host does, through `table(game, start)` from
`@boardsmith/engine/stepped/testing` (`node_modules/@boardsmith/engine/docs/testing.md`), importing `game` from
`src/rules/index.ts`:

- **Start** with `table(game, { seats, seed })` (and `options` for a game option) to run the game's
  setup, or with `table(game, { seats, data })` to start from a position. A worked position is
  written as literal `data`, the whole state as the schema declares it, so the type check refuses
  a position the game could not hold. Prefer a position to hunting for a seed: a position says what
  the deal is, a seed only reproduces one.
- **Act** with `play(seat, 'move', picks)`, which throws the rules' reason when they refuse.
- **Read** what the claim is about: `refusal(seat, 'move', picks)` for the reason a move is
  refused (it throws when the move is accepted), `data` for the whole state, `view(seat)` for what
  that seat is sent, and `offers(seat)` for the moves the seat has now, each with `available` and
  its `reason` when not. A claim about who sees what asserts on `view(seat)`, never on `data`.

A board test (a `ui: touches|major` chunk) mounts `src/ui/Board.vue` with a seat the way
`node_modules/@boardsmith/engine/docs/testing.md` "Testing a board" does: the board beside the real
`ActionPanel`, both under one seat from `createSeat` and `provideSeat` (`@boardsmith/engine/stepped/ui`), the
seat's table link answering from the rules (`build/test.md` "The A11y Floor" says how). It presses
the board as a player does and asserts the move's outcome in the rules' data, and that the panel
offers what the board marks.

## Tests That Can Fail (checked as code at `test`)

`build/test.md` item 2(c) runs `npx --no-install boardsmith-pipeline test-step-check <slug>` against what this step writes,
and it fails the chunk on each of these, so write the tests to meet them now:

- **A claim listed in the Spec Manifest has a test that cites it.** A row's Claims Covered is a
  promise that a test in that file, not skipped, names each of those claims. List only what the
  file really covers.
- **Every move this chunk adds is dispatched through the engine** in at least one test —
  `table.play(seat, 'move', picks)`, with the move's name a literal the check can trace to the call
  (`build/test.md` says how far it traces). A test that calls a move's `apply` or a rules function
  directly never exercises the engine's `who`, `when`, picks or `check`.
- **Each test must be able to fail.** A test that asserts a value it just set up, a mock's own
  return, or a constant passes whatever the implementation does. The mutation check breaks the
  implementation in small ways and requires every test, and at least one test per claim, to fail
  under some break. Assert on the outcome the claim describes, reached through the game. When it
  lists the breaks a test passed under, assert the outcome of any that changes what the game does.
- **Each test file passes on its own.** The mutation check runs a file alone, so a test that needs
  something another test file left behind fails it.
- **Nothing is called unreachable.** If a claim needs a guard, the guard's error is written for
  the person who hits it and a test reaches it. A case only the compiler can rule out is an
  exhaustive `never` check, not a comment saying it cannot happen.
- **A board test mounts the real seat.** It mounts the board beside the real `ActionPanel` under
  one seat made with `createSeat` and `provideSeat` (`@boardsmith/engine/stepped/ui`;
  `node_modules/@boardsmith/engine/docs/testing.md` "Testing a board"), never a hand-built view: a board
  that reads something the real seat does not give passes the test and fails on the page.
- **A scan is a guard, and a guard runs nothing.** A test that only reads source as text (with
  `readFileSync`, an import ending `?raw`, or `import.meta.glob` with `query: '?raw'`) goes under
  `tests/guards/`, never in a Spec Manifest row, since no break in the code can make it fail. A
  guard never runs the game's code: no `.vue` component import (`?raw` is fine), no
  `@vue/test-utils` or `@boardsmith/engine/stepped/testing`, no dispatched move, and no other import from the
  game's `src/`, directly or through a support file under `tests/`. The one exception is a module
  under `src/ui/` that runs nothing when it loads (a palette a contrast check reads): a guard may
  import its literal constants and types, never its functions.

Real-time game (`boardsmith.json` `backend` is `"realtime"`): tests play input logs and there are no
moves to dispatch, as `realtime.md` "Tests" says; the rest of this section applies.

Tests belong to the chunk's own test files in the GENERATED game project — never BoardSmith's repo,
and never appended to an earlier chunk's test file. Extending an earlier chunk's file is how a
regression suite becomes unattributable; a chunk's tests live where `close` can point at them.

## Signature-Only Stubs — the RED must be an assertion, not a missing symbol

A TypeScript test that references an export which does not exist yet fails to *compile*. That is
technically red, but it is a weak red: it proves the symbol is absent, not that the assertion is
meaningful. So `spec` may create **signature-only stubs** — and only signature-only stubs — for the
exports its tests reference:

```typescript
export function scoreHand(_hand: readonly Card[]): number {
  throw new Error('not implemented — chunk scoring, spec step');
}

// A new move the tests play, offered to nobody until build writes it.
const bid = rules
  .move({ label: 'Bid', who: () => [] })
  .apply(() => {
    throw new Error('not implemented — chunk auction, spec step');
  });
```

The rules on stubs are absolute, because a stub is the one thing this step writes that lives in
implementation files:

1. **A stub's body is exactly one `throw`.** Never a `return 0`, never a `return []`, never a
   `return null`. A stubbed move is listed in the game's `moves` with its label, `who: () => []`
   and an `apply` that throws, and nothing else: its picks, `when` and `check` are behaviour. A stub that returns a value can accidentally satisfy an assertion and turn RED
   into a false GREEN — a `throw` structurally cannot.
2. **The `throw` message names the chunk and this step**, so a stub that survives into `build`'s
   output is immediately identifiable as unfinished work rather than an obscure runtime error.
3. **Stubs are the ONLY implementation-file writes `spec` makes.** No logic, no branches, no
   partial behavior "while I'm in here." Writing real behavior at `spec` time collapses RED and
   GREEN into one commit and destroys the evidence this step exists to produce.
4. Types, interfaces, and the schema fields the tests' positions use may be declared in full — a
   declaration asserts no behavior and cannot make a test pass on its own. Setup and `after` are
   implementation.

## Run the Tests. Observe the Failure. Record It.

Writing failing tests is not the deliverable — **observing** them fail is. Run this chunk's new
tests with `npx boardsmith test <pattern>`, naming this chunk's test files. (Generated projects carry
no npm scripts on purpose: `npx boardsmith test` is the one way to run a game's tests, so `npm test`
will fail with "Missing script".)

Every new test must be observed failing before this step checks off. Record the observation — the
real runner output, not a claim about it — in CHUNK.md's `## Spec Manifest` (see below).

**A test that PASSES at spec time is a stop condition, not a bonus.** There are exactly two
explanations, and both need resolving before `build` starts:

- **The behavior already exists.** This chunk is wholly or partly redundant with an earlier chunk.
  Surface it to the user — a chunk that builds behavior the game already has is a design problem
  the sketch needs to absorb, not something `build` should quietly re-implement.
- **The test is vacuous.** It asserts nothing the implementation controls (`expect(true).toBe(true)`
  in disguise — asserting on a literal, on a mock's own return, on a type rather than a value).
  Rewrite it so it actually pins the claim.

Never "fix" an unexpectedly-passing test by deleting it or by loosening it until it fails. Diagnose
which of the two cases it is and act on that.

## What `spec` Never Does

- **Never writes implementation.** Signature-only stubs, nothing more (above).
- **Never re-litigates the interpretation.** `ask` settled it; if writing the tests exposes a genuine
  rules gap the rulebook and `RULINGS.md` do not settle, it is SURFACED as a question
  (`build/ask.md` "Ask Triple-Gate"), never quietly decided here. Same "surface, don't unilaterally decide" boundary
  `build/build.md` "Extends, Never Restructures" enforces for code shape.
- **Never restructures verified code.** The user gate in `build/build.md` "Extends, Never
  Restructures" applies verbatim to this step: renaming an existing export or changing an existing
  signature to make a new test convenient is a restructuring change and needs explicit approval.
- **Never patches the platform.** `build/build.md` "## Boundaries" applies in full —
  `node_modules/@boardsmith/engine` is READ-ONLY, a library shortfall is FILED not patched, and the Action
  Panel is never hidden. A test that can only pass by editing the library is a library
  gap to file, not a test to work around.
- **Never generates the worked-example tests.** Those are `build/test.md` item 3's, run at the
  `test` step against the finished code. `spec` covers the `## Interpretation` claims; the
  worked-example pass covers the rulebook's own printed examples. Two different sources, two
  different steps — do not duplicate either here.

## Persistence — `## Spec Manifest` (crash/resume)

Fill CHUNK.md's existing `## Spec Manifest` table row-by-row as each test file is written and run —
never invent a new section, never restructure the `| Test File | Claims Covered | RED Observed |`
header. Add a row per test file this chunk introduces, and flip `RED Observed` from `pending` to
`yes` the moment that file's tests have actually been run and seen failing — not in a batch at the
end, and never ahead of the run. A guard under `tests/guards/` (above) is never a row.

The table is not only this step's, and this section is its one statement of the rules. Every new
test file this chunk writes that runs the game's code is a row, at any step, because only Spec
Manifest files are mutation-tested and `npx --no-install boardsmith-pipeline test-step-check` reports a new test file left
outside the table, wherever in the project it is:

- **A test you can see fail** (a regression test `build` writes before its fix, run red against
  the bug) may go in a new test file of this chunk under `tests/`, never in `evidence/` (a repro
  that proves a fix is a regression test, `state-machine.md` "Project Layout"), as a row
  whose Claims Covered lists the claims it pins, or `none (regression)`, with `RED Observed: yes`
  once seen failing. Add the row in the same edit that adds the file.
- **A measurement test** `repair` writes (`build/audit.md` "The Constraints Lens") before its cap
  and runs red is, in a new file, a row with Claims Covered `none (budget)` and `RED Observed: yes` once seen
  failing.
- **A test you cannot see fail** (an edge case of code already right, or a measurement test for a
  cap already in the code) is appended to one of this chunk's existing Spec Manifest files, never
  put in a new file: a row claims an observed RED, and there was none to observe.
- **An exempt chunk** has no such file: a test pinning an earlier chunk's behaviour goes in a new
  file as its own row, `| <file> | none (regression) | n/a |`. That row is excused from
  `RED Observed: yes`, because the behaviour already exists; its RED Observed reads `n/a` only. It
  is still mutation-tested, on the game code its test runs rather than the chunk's own lines (a
  mock is mutated only as far as it lets the real code run), at most 100 mutants per row, so it
  must be able to fail.

In an exempt chunk's `none (regression)` row, the mutation check credits a test only when a break makes one of its
own assertions fail (an
`expect` or `assert` on an outcome, an `expect(() => ...).toThrow`, `.not.toThrow` or `rejects`, or
a snapshot mismatch). A test that fails only because the broken game code threw, or only on an
`expect.assertions(n)` count, is not credited. `.not.toThrow` earns credit only when it wraps the
pinned move or behaviour. Wrapping the game's setup in it is still a setup-only test, not a pin.

Moving an earlier chunk's test file (or deleting it and writing a similar one) counts as creating a
new file, so the moved file needs a row here. Four kinds of file are never rows: the generated
`tests/examples/<slug>.examples.test.ts`, a measurement harness under
`design/chunks/<slug>/evidence/` (`state-machine.md` "Project Layout"), a guard under
`tests/guards/`, and an earlier chunk's test file this chunk edits in place (which is that chunk's
row).

A session that crashes mid-spec resumes by reading this table: a row with `RED Observed: pending`
is unfinished work, a row with `yes` is done and must not be rewritten. This is the file-by-file
resume signal for `spec`, exactly parallel to `## Build Manifest`'s role for `build` — finer-grained
than the step-level Step Checklist, because a single `spec` step can span many files.

The Step Checklist's `spec` item is checked off only when every row reads `yes`, or `n/a` where this
file allows it (the exemption row and an exempt chunk's `none (regression)` rows), no row reads
`pending`, and every numbered claim is covered or exempted. An unchecked step is re-run from scratch on a cold resume, so never
leave a completed `spec` unchecked (`build-chunk.md` "Every step persists before the next starts").

## Exemptions — named, never silent

A chunk that introduces no new game behavior — a pure asset swap, a restyle, a refactor with no
rules change — has no claims to pin and writes no behavioral tests. Name that exemption explicitly
as the one row in `## Spec Manifest`, written exactly `| exempt | <reason> | n/a |` so
`npx --no-install boardsmith-pipeline test-step-check` can read it (an exempt row on a chunk that has claims is a finding).
The reason cell must not be empty, and the only other rows allowed beside it are `none (regression)`
rows; anything else is refused. The row is written that way
so `boardsmith verify --chunk <slug>` can read it too: an exempt chunk that adds or changes no test file
passes its fast checks on typecheck alone, while any other chunk with no test of its own fails
them from its `chunk-<slug>/step-spec` commit on (`state-machine.md` "Git Protocol"). A chunk trivial enough
to be genuinely exempt is usually a chunk that should have been tagged `light` at proposal time
(`state-machine.md` "Step Names (exact, light path — trivial chunks)").

## Git Protocol

`state-machine.md` "Git Protocol": commit at every step completion
(`chunk-<slug>/step-<name>`). This step's commit is `chunk-<slug>/step-spec`, and it is **the RED
anchor**: it contains this chunk's failing tests and signature-only stubs, and no implementation.
That commit is what makes the TDD claim auditable after the fact — `git show 'HEAD^{/^chunk-<slug>/step-spec}'`
(the newest commit on the branch whose subject starts `chunk-<slug>/step-spec`; it is a subject, not a ref)
either shows tests-without-implementation or it does not.

Three commits, three distinct states, never conflated: `step-ask` is the verified baseline
(interpretation approved, no code at all), `step-spec` is RED (tests exist and fail), `step-build`
is GREEN (tests pass). A session resuming mid-group tells these apart from git history alone, which
is what the per-file `## Spec Manifest` and `## Build Manifest` tables make explicit inside
CHUNK.md as well.
