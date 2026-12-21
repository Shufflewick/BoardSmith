---
name: bs-verify-game
description: Re-verify an existing bs-built game's rulebook against its archived source, staging the re-transcription non-destructively for later comparison. Use against a project /bs-ingest-rules already scaffolded, not to build or rebuild a game.
---

# `/bs-verify-game`: Stage a Re-Transcription Pass

This file routes: it detects state, resolves the source, hands each step to its `verify/` file, and
closes the run. Status enum, consistency check and session lock live in
`${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md`; cite its sections, do not restate them.

**This skill does NOT run the BUILD pipeline's `investigate`/`redteam`/`ask`/`build` steps to
scaffold a new chunk**; that is `/bs-build-chunk`'s job. It reads the archived rulebook, stages a
fresh re-transcription into a run-scoped, non-live directory, records each completed unit through
the ledger CLI, classifies each staged/live pair's rule delta, adjudicates every `contradictory`
verdict, and marks affected chunks rules-stale. Repair (Step 6, below) MAY change an EXISTING stale
chunk's already-built code, but nothing in this skill builds a new chunk.

No staged slice ever takes a live one's place, at any step. There is no flag or path in this skill
that writes staged output into a live location.

## Model Routing

Which role does each piece of work, when review may start, and what happens when a step fails:
`${CLAUDE_SKILL_DIR}/../bs-shared/routing.md`, the one authority.
In the designer's session nothing is written by hand: `${CLAUDE_SKILL_DIR}/../bs-shared/routing.md`
"The Designer's Session Writes No File".
On entry, run `npx --no-install boardsmith-pipeline agents-check` before this skill dispatches anything,
and stop if it refuses (`${CLAUDE_SKILL_DIR}/../bs-shared/routing.md` "Before the First Dispatch").

Its ledgers are written by the `boardsmith` commands it runs, and every other write this file or
a `verify/` file has it make (the session lock, a run log entry, a Findings Ledger entry
during repair, the provenance record, a fix `ledger-check` asks for) is a `record` dispatch. Its
dispatches use this skill's own name as the work package, and each is recorded before it is
launched, by the record before it, as a `### Dispatch N` entry in `design/run-log/verify-game.md`,
created from `${CLAUDE_SKILL_DIR}/../bs-shared/templates/RUN-LOG.template.md`, which `npx --no-install boardsmith-pipeline
ledger-check` checks exactly as it checks a chunk's. Repair of stale chunks runs through the build
pipeline's audit and repair, so the same review gate and escalation apply there. Step 7's second
enumerator is the `second-opinion` role, which `boardsmith validate` keeps on a different agent
from `judgement`, because that step depends on the two readings being independent.

## Invocation

```
/bs-verify-game
```

No arguments. It runs against the bs-built project in the current directory.

## How to Talk to the Designer

Everything the designer reads (every step's findings, every question, the close-out) follows
`${CLAUDE_SKILL_DIR}/../bs-shared/reporting.md`. Each step here produces a ledger, so the rule bites
hardest in this skill:

- **Report what it means for their game, not what the check recorded.** "The rulebook doesn't
  answer 26 of the calls you made; they still stand as your decisions" is the finding. "26/26
  recorded, 0 pending, still-needed 26" is not.
- **No ledger tables.** No requirement tags (`CHECK-01`, `VERIFY-04`), run ids, staging paths,
  handshake tokens, model names, or verdict spellings in the body; translate them.
- **A pass with nothing for the designer to do says so in one line**, and does not list the checks
  that found nothing.
- **Findings that need them get named plainly**, with the one action each implies.

A whole verify pass usually deserves a short paragraph plus the questions it needs answered.

## Context-Economics Hard Rule

This section is the one home of the rule for every `verify/` file.

**The orchestrator never opens a slice, staged or live, and never re-reads one after a subagent
writes it.** Every subagent writes its own output to the path it is given and RETURNs a structured
summary; nothing in this skill reads a slice file back. The observable a reviewer can check: the
orchestrator's own turns, and every prompt it writes itself, never contain a quoted-rule line, a
`Derived (p.` line, or a `Visual (p.` line.

Subagent payloads and returns may carry those lines, because the orchestrator never composes them:

- A classification return may carry `quotedPass1`/`quotedPass2`
  (`verify/classification-subagent.md`); the orchestrator passes them to `verify-classify-record`.
- The enumerator prompt (`BS-ENUMERATE-V1`) is `verify-derive-check --json`'s
  `slices[].enumeratorPayload`, dispatched unchanged. It carries quote lines only: never a
  `Derived (p.`, `Visual (p.` or `Named-but-undefined (p.` line.
- The reconciler prompt and return (`BS-RECONCILE-V1`) carry `Derived` line text and fact
  statements, from the enumerator returns and `slices[].derivedLines`.
- The extraction prompt (`BS-EXAMPLE-EXTRACT-V1`) is `verify-example-replay --json`'s
  `slices[].extractionPayload`, dispatched unchanged. It carries quote lines and `Visual (p.` lines
  (a worked example's evidence can be a picture), and never a `Derived (p.` line.
- The translation prompt (`BS-EXAMPLE-TRANSLATE-V1`) is `verify-example-translate --json`'s
  `payloads[].translationPayload`: the example's verbatim source text and the game's exported API
  surface.

Check each payload against its own list, never one blanket grep across all of them.

## Layout Check on Entry

Before Step 0, run:

```bash
npx --no-install boardsmith-pipeline doctor
```

Every artifact this skill reads or stages (`rulebook/` and its `.verify/` staging tree,
`chunks/<slug>/CHUNK.md`, `SKETCH.md`, `RULINGS.md`) lives under the project's `design/` directory,
and every path in this file is relative to it (`state-machine.md` "Project Layout"): prepend
`design/` whenever you Read or Write one directly. `doctor` exits non-zero when an artifact is
still loose in the project root. Then run `npx --no-install boardsmith-pipeline doctor --fix`, which moves everything into
place with `git mv` and deletes nothing, and continue. Do not begin a verify run against a project
that failed this gate: a run staged under the wrong tree has to be thrown away.

## Step 0: State Detection and Lock (VERIFY-01)

On entry, before any other work, run the consistency check in
`${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md` ("Consistency Check");
cite it, do not restate its items.

**If this is not a bs-built project** (no `SKETCH.md`, no `rulebook/`), STOP and say so, naming
what was missing. Do not offer to build one; that is `/bs-ingest-rules`'s job.

Then handle the session lock per `state-machine.md` ("Session Lock"), the same mechanism: the same
`SKETCH.md` `Session Lock:` line, the same `date -u +%Y-%m-%dT%H:%M:%SZ` timestamp source, the same
24-hour staleness rule, the same resume-refresh path. The slug position holds `verify:<run-id>`
instead of a chunk slug, so a verify lock is told apart from a chunk-build lock at a glance:
`Session Lock: verify:2026-07-28T22-00-00Z @ session-abc — locked at ...` is a verify run.

A lock naming the run being resumed (the same `run-id`) is refreshed and continued. Any other live,
non-stale lock warns the user instead of silently proceeding. A lock older than 24 hours is
reported as stale and the user confirms clearing it before a record takes it for this session. A
clean close (Step 9, below) releases the line to exactly `none`.

The whole pass, its repairs included, is one piece of work on its own branch. Make it from `main`
before the first record (`git switch -c verify-game main`), unless a resumed pass already has it
checked out (`state-machine.md` "Branches and Landing").

## Step 1: Source Resolution (VERIFY-01)

Follow `${CLAUDE_SKILL_DIR}/../bs-shared/verify/source-resolution.md`. In short: an archived
source proceeds as-is, a single unarchived candidate at project root is adopted only after the
designer confirms, multiple candidates stop the session, and a hash mismatch against the archive is
recorded as a signal and never silently overwritten. A project with no candidate source anywhere
continues in source-free mode via `${CLAUDE_SKILL_DIR}/../bs-shared/verify/source-free-mode.md`
rather than stopping.

## Step 2: Staging Run and Re-Transcription (VERIFY-02, VERIFY-07, VERIFY-08)

Steps 2 through 6 consume a fresh re-transcription of the archived source, so they do not run in
source-free mode.

Follow `${CLAUDE_SKILL_DIR}/../bs-shared/verify/staging-dispatch.md`. In short: `verify-run-init`
allocates (or resumes) a run-scoped staging directory, `verify-run-status` decides which units
still need re-transcription, each is dispatched to the `judgement` role following
`${CLAUDE_SKILL_DIR}/../bs-shared/ingest/transcription-subagent.md` unchanged, with its output
directory set to the staging path, and each completed unit is recorded via `verify-run-record`,
never by trusting what files exist on disk.

## Step 3: Classification (VERIFY-03, VERIFY-07)

Follow `${CLAUDE_SKILL_DIR}/../bs-shared/verify/classification-dispatch.md`. In short:
`verify-classify-pairs` groups live and staged slices by page-span overlap,
`verify-classify-status` decides which pairs still need classifying, each pending pair is
dispatched to the `judgement` role following
`${CLAUDE_SKILL_DIR}/../bs-shared/verify/classification-subagent.md` (the one place either slice is
read), and each returned verdict is recorded via `verify-classify-record`. This step records
verdicts only; acting on them is Step 4's job.

## Step 4: Adjudication Gate and Impact Map (VERIFY-04, VERIFY-05, VERIFY-06)

Follow `${CLAUDE_SKILL_DIR}/../bs-shared/verify/adjudication-gate.md`. In short: once Step 3 has
classified every pair, every `contradictory` verdict is presented at once and the pass STOPS until
the designer answers; no flag, option, or unattended mode skips this. A resolution appends a
`RULINGS.md` entry, or is recorded `UNADJUDICATED` if deferred; either way the rules-staleness
marker is then written into each affected chunk's CHUNK.md and SKETCH.md and the impact map is
appended to the run's ledger. The stale fraction and each chunk's repair-gate disposition are
reported; the dispositions are `verify-impact.ts`'s `REPAIR_GATE_DISPOSITIONS`, never a list
restated here. This step only decides which chunks need repair; Step 6 performs it.

## Step 5: Ruling Re-Check (CHECK-01)

Follow `${CLAUDE_SKILL_DIR}/../bs-shared/verify/ruling-recheck.md`. Every `RULINGS.md` entry
without a resolved `supersededBy` (parsed via `parseRulings`, the one ruling parser) is dispatched,
in turn, to a fresh-context subagent of the `judgement` role (`npx --no-install boardsmith-pipeline agent judgement`;
`Work: ruling-recheck Ruling <n>` in the run log) carrying the `BS-RULING-RECHECK-V1` handshake
token, that ruling's full body text (Decision/Citation/Rationale), and the fresh STAGED
transcription paths only, never the live `rulebook/` slices. Each returns exactly one of
`still-needed`, `resolved-by-source`, `contradicted`, or `undetermined`, with reasoning. Record
each verdict, one call per ruling:

```
npx --no-install boardsmith-pipeline verify-ruling-record --run-id <id> --number <n> --verdict <v> --reasoning "<text>"
```

This is the only write for this check; `npx --no-install boardsmith-pipeline verify-ruling-recheck` only reports what has
been recorded, so a verdict never recorded stays `pending`. The orchestrator never reads a ruling
body or a slice itself.

**Reporting this check.** Per `reporting.md`, tell the designer only what changed for the calls
they made. A ruling the fresh read still doesn't answer needs no mention beyond a single count in
plain words: those decisions still stand. Each of these earns a sentence: a ruling the rulebook now
answers (they may want to drop their call and follow the book), and a ruling the rulebook now
contradicts (a decision to revisit). Never print the four verdict names, a per-ruling table, a
records-written count, or a ledger path.

## Step 6: Repair Dispatch (CHECK-02)

Follow `${CLAUDE_SKILL_DIR}/../bs-shared/verify/repair-dispatch.md`. In short: only chunks Step 4's
impact map marks `stale === true` are dispatched. For each, `npx --no-install boardsmith-pipeline verify-repair` resolves the
chunk's fresh STAGED slice paths, and the chunk goes through `build/audit.md`'s four lenses (plus
the design review for `ui: touches|major` chunks) and `build/repair.md`'s bounded loop, reused by
reference. Each verify run opens a fresh 3-round budget per chunk, appended after that chunk's
existing rounds. Once every finding has a disposition, `npx --no-install boardsmith-pipeline verify-repair-close` re-derives
the repair gate from the post-repair code, never Step 4's pre-repair snapshot, and applies it: a
chunk whose code changed during repair re-opens the human playtest gate, a chunk that passes the
lenses unchanged closes without re-playtesting, and either way its rules-staleness marker clears.

## Step 7: Derived-Line Re-Check (CHECK-04)

This check is independent of staleness and repair: it does not use Step 4's staleness verdicts
and is not scoped to the chunks Step 6 touched. Run `npx --no-install boardsmith-pipeline verify-derive-check --json`. Every
`Derived` line surviving `isPresentationLine` exclusion is enumerated PROJECT-WIDE, all of them,
never scoped to stale chunks.

For each slice the command reports as pending, enumerate the same `slices[].enumeratorPayload`
bytes TWICE, independently, each a `Work: enumerate <slice>` entry in the run log with its own
role. The roles come from the command's own `roles` field.

- **Enumerator A**: dispatch the payload unchanged to a subagent carrying
  `${CLAUDE_SKILL_DIR}/../bs-shared/verify/enumerate-facts.md`'s `BS-ENUMERATE-V1` handshake, as
  the agent `npx --no-install boardsmith-pipeline agent judgement` names.
- **Enumerator B**, on another model family where one is available: run
  `npx --no-install boardsmith-pipeline second-opinion --slice-path <slice> --out <file>`, with
  `<file>` at `.boardsmith/second-opinion/<slice file name>.json`. It sends the same payload and
  the contract to another harness's command line (Claude Code, Codex or Antigravity, never the one
  you run in), skips any that is missing, signed out or returns no usable facts, and saves the
  facts to `<file>`, which is enumerator B's return. Its entry's `Agent:` is the agent
  `npx --no-install boardsmith-pipeline agent second-opinion` names, recorded before it runs like
  any dispatch, and once it returns its `Detail: answered by <family>` is the family it printed
  (`claude`, `codex` or `antigravity`). When it says no other family answered, or that
  `boardsmith.json` maps `second-opinion` to its own agent, dispatch the payload as for enumerator
  A, as the agent `npx --no-install boardsmith-pipeline agent second-opinion` names, and record the
  family it printed for that case.

Two enumerators on the same agent would confirm each other's reading instead of reproducing the
facts independently, which is why `boardsmith validate` refuses a `boardsmith.json` that maps
`second-opinion` to the same agent type as `judgement`, and why enumerator B goes to another model
family first.

Dispatch a THIRD subagent, as the agent `npx --no-install boardsmith-pipeline agent judgement` names
(`Work: reconcile <slice>`), carrying
`${CLAUDE_SKILL_DIR}/../bs-shared/verify/reconcile-facts.md`'s `BS-RECONCILE-V1` handshake, the two
enumerator returns, and `slices[].derivedLines`.

Record all three returns through exactly ONE `npx --no-install boardsmith-pipeline verify-derive-record` call per slice; it
leaves every other slice's verdicts alone. Grounding, arithmetic and classification happen in that
command, never in this skill.

Report by formatting `npx --no-install boardsmith-pipeline verify-derive-check --json`'s output: **formatted, never
computed** by this skill. Findings are reported and exit 0: a non-corroboration is worth a human
glance, NEVER a verdict, and this check must not be used as a build gate. Per `reporting.md`, say
what a non-corroborated line means for their game (a statement in the rulebook notes that the
printed rules don't back up, worth their eye) and name the ones that matter. If every line
corroborated, that is one sentence, not a table.

## Step 8: Worked-Example Replay (CHECK-06)

This check is independent of staleness and repair: it does not use Step 4's staleness verdicts
and is not scoped to the chunks Step 6 touched. Run `npx --no-install boardsmith-pipeline verify-example-replay --json`
project-wide.

For each slice the command reports pending, dispatch that slice's `slices[].extractionPayload`
UNCHANGED to a subagent of the `judgement` role (`npx --no-install boardsmith-pipeline agent judgement`;
`Work: extract-example <slice>` in the run log) carrying
`${CLAUDE_SKILL_DIR}/../bs-shared/verify/extract-example.md`'s `BS-EXAMPLE-EXTRACT-V1` handshake,
and save its return, the one `{ "examples": [...] }` object, to a file UNCHANGED.

Get the second dispatch's bytes from `npx --no-install boardsmith-pipeline verify-example-translate --slice-path <p>
--extraction <that return file> --json`, and dispatch each returned
`payloads[].translationPayload` UNCHANGED and SEPARATELY to a subagent of the `judgement` role
(`Work: translate-example <example id>`) carrying
`${CLAUDE_SKILL_DIR}/../bs-shared/verify/translate-example.md`'s `BS-EXAMPLE-TRANSLATE-V1`
handshake. Two dispatches, never one combined pass: a combined pass would let the model work
backward from code it can already see. This skill never composes a translation prompt itself;
`verify-example-translate` collects the game's API surface. Each translation is one test that
starts a table at the example's position (`table(game, { seats, data })` from
`boardsmith/stepped/testing`), plays the example's moves, and checks the table's data or a seat's
view; `translate-example.md` says how. Save the slice's translator returns to ONE file, a JSON object filing each return unchanged under the `exampleId` its payload came with:
`{ "<exampleId>": <that example's return>, ... }`. Entries the command reports under
`notTranslated[]` (an `example-inconsistent` extraction) need no translation; the record command
reads them from the extraction file.

Record through exactly ONE `npx --no-install boardsmith-pipeline verify-example-record --slice-path <p> --extraction <f>
--translations <f>` call per slice. It replaces everything the ledger held for that slice and
leaves every other slice's records alone. A slice whose extraction returned `{ "examples": [] }`
is recorded the same way, with `{}` as its translations file. A slice is pending again when the
lines the extractor reads change, or when a recorded example's text is no longer in it
(`unanchored[]`, reason `text-gone` or `text-ambiguous`): record it again the same way. An example
whose text merely moved to another line (reason `moved`) is not re-recorded: `npx --no-install boardsmith-pipeline
ingest-check` moves it, and `verify-example-emit`/`verify-example-run` refuse to run until it has.
A slice reported `notDispatchable` has nothing to extract and is not pending.

Then, for each chunk that cites a slice you recorded, run `npx --no-install boardsmith-pipeline verify-example-emit --chunk
<slug>` and `npx --no-install boardsmith-pipeline verify-example-run --chunk <slug>`. The run executes the emitted tests and
records `agrees` or `disagrees` from what happened, never from the translator's `verdictHint`. An
example in a slice no chunk cites stays `not-run`, and the report says so.

Report by formatting `npx --no-install boardsmith-pipeline verify-example-replay --json`'s output: **formatted, never
computed** by this skill, as in Step 7. Report raw counts and a per-slice breakdown, never a
percentage; when there are too few examples to tell the mechanism working from luck, say so
plainly rather than make up a score. Report the two mismatch buckets distinctly, gated on
`QuoteVerifiedProvenance`: mismatches where the supporting quote is source-verified, and
mismatches where it is NOT, which are a question about the quote, never an accusation against the
code.

Say it in the designer's terms, per `reporting.md`: the rulebook's own worked examples were
replayed against the game, and here is where the game and the book disagree, naming the example by
what it shows ("the scoring example on the back page"), never by slice path or id. A mismatch whose
supporting quote isn't source-verified is a question about the transcription, not a bug in their
game.

A slice or game with ZERO extractable examples is reported as a real finding about the ingest
contract (examples were not transcribed), never as a tuning signal and never a reason to loosen
extraction.

Findings are reported and this check exits 0. It is deliberately asymmetric with
`build/test.md`'s own worked-example step, which is build-blocking: there, the chunk was just
written to satisfy those slices, so a mismatch is the drift that step exists to catch; here, on a
project-wide sweep, a mismatch is reported and this check must NEVER be used as a gate on the
Close (Step 9, below).

## Step 9: Close (VERIFY-02)

When `verify-run-status` reports every unit recorded and `verify-classify-status` reports every
pair classified, the pass closes:

- Record the run's staging path (`rulebook/.verify/<run-id>/slices/`) in the provenance block.
  Staging is KEPT after the pass closes, never deleted; it is the evidence behind every later
  verdict.
- Report the run's classification verdicts by formatting `verify-classify-status --json`'s output:
  **formatted, never computed** by this skill. Per `reporting.md`, that report is prose about their
  rulebook: which rules read differently on a fresh pass, which parts of the game that touches, and
  what they need to play again. A pass where nothing moved is one sentence.
- Dispatch `npx --no-install boardsmith-pipeline verify-close-record --project <project> --run <run-id>`, which records each
  evaluated chunk's `## Verified Against` block. Report its `recorded[]` and `errors[]` by
  formatting its `--json`; a non-empty `errors[]` names the chunks that could not be recorded and
  does NOT fail the pass. Run it before the commit bullet below, so the write is committed.
- Run `npx --no-install boardsmith-pipeline ledger-check`. It checks `design/run-log/verify-game.md`, the record of
  every dispatch this pass made; a refusal goes to a record with what it names, before the commit.
- Commit per `${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md` ("Git Protocol").
- Release the session lock: a record rewrites `Session Lock:` in `SKETCH.md` to exactly `none`,
  commits it, and lands the pass's branch on `main` (`state-machine.md` "Branches and Landing").

**In source-free mode**, this Close is reached from `verify/source-free-mode.md`'s own Close, the
recorded scope is `code-conformance-only` with the reason from `verify-source-free-check --json`,
the same `verify-close-record` dispatch runs WITHOUT `--run` (no staging run was allocated), and
the unchecked defect classes are reported formatted from that command's
`uncheckedDefectClasses[]`.
