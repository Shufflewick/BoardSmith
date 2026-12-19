# Run State — RUN.md, Resume, and the Stop Conditions

Referenced by `build-game.md` Step 1 (Run State) and Step 5 (Stopping). This file owns the
orchestrated run's own durable state: what `RUN.md` holds, how a cold run picks up where the last
one left off, and when a run stops. It does not own chunk state — that is `CHUNK.md`'s, per
`state-machine.md` "Authority", and this file never competes with it.

## The One Authority Rule

`RUN.md` is a journal, not a second source of truth. It answers questions `SKETCH.md` and
`CHUNK.md` cannot: which human gate was open when the run stopped, why the last run ended, and how
many passes a chunk has taken. It never answers "is this chunk done" — that comes from the chunk's
own `CHUNK.md` Status line and its Step Checklist, exactly as it does for `/bs-build-chunk`
(`build-chunk.md` Step 2).

**On any disagreement, `CHUNK.md` wins and `RUN.md` is repaired to match.** A `RUN.md` entry saying
a chunk closed, against a `CHUNK.md` that is still `built`, means the run died between the
subagent's work and the journal write: the chunk is not closed. Report the contradiction to the
designer in their terms ("the last run stopped part-way through X — picking it back up"), append a
corrected entry, and continue. Never repair `CHUNK.md` to match `RUN.md`.

## Creating It

`RUN.md` lives at `design/RUN.md` and is created from
`${CLAUDE_SKILL_DIR}/../bs-shared/templates/RUN.template.md` the first time `/bs-build-game` runs
in a project — fill the placeholders, never restructure the file. If it does not exist, this is the
run's first pass; create it with `Run Status: active`, `Open Gate: none`, `Stop Reason: none`, and
no dispatch entries, then continue. Each chunk's dispatches go in that chunk's own run log,
`design/run-log/<slug>.md`, created from `${CLAUDE_SKILL_DIR}/../bs-shared/templates/RUN-LOG.template.md`
the first time the chunk is dispatched (#294). One file per chunk is what lets chunks built at the
same time journal without sharing a field; `boardsmith-pipeline ledger-check` fails a dispatch entry written
into `RUN.md` itself. A missing `RUN.md` is never a parse failure — an absent
journal simply means no orchestrated run has happened yet.

A `RUN.md` that exists but does not parse against its template IS a parse failure: stop and ask the
designer (`state-machine.md` "Cold-Resume Parse Contract"). Never guess what an unrecognized
`Run Status:` was meant to say.

## Resume Algorithm (the `/clear`-and-crash path)

A resuming run reconstructs everything it needs from files, never from a conversation it no longer
has. In this exact order:

1. **Read `RUN.md`.** Note `Run Status:`, `Open Gate:` and `Stop Reason:`. Then read the last entry
   of each chunk run log in `design/run-log/` whose chunk is not verified (which pipeline, whether
   its Outcome is still `pending`). During a parallel batch there can be several; also run
   `git worktree list` to see which chunk checkouts are still open
   (`orchestrate/chunk-dispatch.md` "Parallel Dispatch").
2. **Read `SKETCH.md`'s `## Ordered Chunk List`** and derive the true build position with
   `npx --no-install boardsmith-pipeline next-chunk`: the first chunk that is not verified, not parked in `Open Gate:`,
   and has everything it depends on verified (`build-game.md` Step 3). Chunk status comes from
   `SKETCH.md`, never from the journal; a parked chunk is built again only once its question is
   answered (step 5).
3. **Reconcile.** If a chunk's run log disagrees with its `CHUNK.md` (its last entry still says
   `pending` for a chunk that has since closed, or says `closed` for one that is still `built`),
   the journal is behind: a dispatch returned but its Outcome was never written, or the run died
   between the work and the journal write. Append a corrected entry to that chunk's log and proceed
   against step 2's answer.
4. **Read `QUESTIONS.md`.** Every entry whose `Answer:` is filled is a settled answer the resuming
   run must never re-ask (`orchestrate/questions.md`). Every entry whose `Answer:` is still
   `pending` is an open question the run still owes the designer.
5. **Resolve the open gate.** If `Open Gate:` is not `none`, the run's FIRST action is that gate —
   re-posed **verbatim from the file that owns its text**: the open `QUESTIONS.md` entry for a
   question, or the chunk's own `CHUNK.md` test script for a playtest. Never re-word it, and never
   silently re-run the step that produced it to regenerate the question.
6. **Resolve the session lock** per `state-machine.md` "Session Lock" — a lock naming the chunk
   this run is resuming is refreshed silently; a stale lock is reported; a different live lock
   warns. A crashed run leaves `Run Status: active` behind, so `active` is never by itself evidence
   that another run is live — the lock's timestamp is.

Only after all six does the run dispatch anything.

## Writing It

The orchestrator makes none of these writes itself: each is made by the record dispatch that
falls at that point (`build-game.md` "Every Write Is a Record"), which reads the clock itself for
every time it writes. Every write is append-only except the two sanctioned in-place fills the
template documents (an entry's `Finished at`/`Outcome`/`Detail`, and the three run-level lines).
Specifically:

- **Before** each dispatch: append a `### Dispatch N` entry to that chunk's own `design/run-log/<slug>.md`, with `Outcome: pending`,
  `Finished at: pending`, a fresh `date -u +%Y-%m-%dT%H:%M:%SZ` clock read as `Dispatched at`,
  `Work: build-chunk` (or `build-bot`, `insert-chunk`), `Role: judgement`, `Agent:` the type
  `npx --no-install boardsmith-pipeline agent judgement` printed, and `Retry of: none`, or `Retry of: Dispatch N` when
  it is the one retry of a chunk dispatch that failed, plus `Designer answer:` when it
  re-dispatches a chunk that failed twice after the designer answered (`routing.md` "The Run
  Log"). This is what makes a mid-chunk crash visible on resume as a
  dispatch that never returned. The chunk's own steps and review rounds are logged in the same
  file by the dispatched subagent.
- **After** each dispatch returns: the next record runs `date -u +%Y-%m-%dT%H:%M:%SZ` again and
  fills that entry's `Finished at` with what it prints, together with `Outcome` and `Detail`, once. Never copy a time
  from another entry or type one; `boardsmith-pipeline ledger-check` compares both times against the
  commits that recorded them and fails a time that could not have been read from the clock.
- When a gate opens: set `Open Gate:` to that gate, or add it to the list, separated by `; `,
  when another is already open (a parked rules question, or a parallel batch). Each entry starts
  with the chunk's slug (`<slug> — <what>`), since `boardsmith-pipeline next-chunk` reads the slugs to know
  which chunks wait. When a gate is answered and recorded, remove it; with none left, set the line
  back to `none`. A gate is never left recorded as open after its answer has landed in `QUESTIONS.md`,
  and never cleared before.
- When the run stops: set `Run Status:` and `Stop Reason:` as the LAST writes of the run, after
  everything else has landed — the same status-last discipline `state-machine.md` "Write Order"
  requires of `CHUNK.md`.
- When the final-acceptance chunk closes: `Run Status: complete`, `Open Gate: none`,
  `Stop Reason: none`.

## Stop Conditions

An orchestrated run stops for exactly three reasons, and says which one in the designer's terms:

1. **The designer said stop.** Immediately, at the next dispatch boundary — never mid-dispatch, so
   the chunk in flight persists its own step first. `Stop Reason: designer-stopped`.
2. **A gate the designer has not answered, and nothing else to build.** A planned blocking
   checkpoint (the design sign-off, a checkpoint playtest) or a rare escalation (a repair round-3
   triage, a step failed twice at the top role) stops the run at once. A parked rules question
   stops it only when `boardsmith-pipeline next-chunk` exits non-zero: every remaining chunk waits on the
   designer. `Stop Reason: gate-open`, with `Open Gate:` naming every open gate. This is the
   ordinary, healthy stop.
3. **A stuck dispatch.** A subagent returned `stuck` — a gate that keeps failing, a typecheck that
   will not go green, a subagent that died on a terminal error. `Stop Reason: stuck`, and the
   chunk's run log entry names what was stuck. Never retry a stuck dispatch a third time; surface it.

## No Context Stop

A run never stops because of context. Each chunk is built by a subagent with a **fresh context
window**, the harness compacts the orchestrator's own context as it goes, and the orchestrator
reads only state files and structured returns, never rulebook slices, docs, or generated code
(`build-game.md` "Context-Economics Hard Rule"). A `/clear` or a crash is still possible, and costs
nothing but the keystrokes: resume is reconstructed entirely from `RUN.md` + `SKETCH.md` +
`QUESTIONS.md` and each chunk's per-step saves in `CHUNK.md`, so no question is re-answered and no
chunk is re-built.
