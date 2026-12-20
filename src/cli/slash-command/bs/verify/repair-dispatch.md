# Repair Dispatch: Routing Stale Chunks Into the Existing Audit/Repair Loop

This is `verify-game.md` Step 6's delegate. By the time it runs, Step 4's
`verify/adjudication-gate.md` has written the rules-staleness marker and the impact map
(`npx --no-install boardsmith-pipeline verify-impact-status --json`); this file takes that map's `stale === true` entries and
routes each, in turn, into `build/audit.md`'s four lenses and `build/repair.md`'s bounded loop:
**the SAME lenses and the SAME loop the build pipeline uses, reused by reference, never forked.**

## By Reference, Not by Copy

`${CLAUDE_SKILL_DIR}/../bs-shared/build/audit.md` and
`${CLAUDE_SKILL_DIR}/../bs-shared/build/repair.md` are cited by pointer. **This file must not
paste, restate, paraphrase, or reword any lens template body or any repair-loop prose**: a forked
lens drifts from the pipeline it must stay identical to. Any verify-specific framing belongs in
this file, never injected into a lens prompt.

## 1. Select the stale chunks

Only chunks the impact map marks `stale === true` are dispatched into this loop: never every
chunk, and never a chunk whose staleness this step re-derives on its own.

## 2. Resolve the fresh staged slice paths, never live

For each stale chunk, use its fresh STAGED slice paths (the run's own re-transcription), not the
live `rulebook/` slices the chunk originally cited. Auditing against the live slices would
re-check the code against the very text this pass just called into question. If the fresh
transcription is unavailable for a chunk, report it SCOPE-LIMITED; there is no fallback to live
slices, silent or otherwise.

Run `npx --no-install boardsmith-pipeline verify-repair --project <dir> --run-id <runId> --json` once at the start of this
step. Each row is one stale chunk: its `slicePaths` (or `scopeLimitedReason`), and in `roundPlan`
this run's next round for that chunk. The run id is what Steps 4 to 6 pass on; CHUNK.md records
each round under it, so a resumed session counts the rounds this run already opened.

## 3. Dispatch the lenses by reference

Dispatch `${CLAUDE_SKILL_DIR}/../bs-shared/build/audit.md`'s four lens templates (fidelity,
visibility, undo, constraints), each as its own fresh-context dispatch, exactly as `build/audit.md`
specifies and at the roles it gives (the fidelity lens at the `judgement` role, the others at the
`review` role, `routing.md`), under the chunk's slug as the work package and recorded in
that chunk's run log, not in the verify pass's own log. The round's `Reviewed:` names the chunk's
latest finished dispatch, the work being checked again. Fill every template placeholder as
`build/audit.md` does, with two changes: `{slicePaths}` is this chunk's FRESH STAGED paths from
section 2, never the live paths a build-time audit would use, and `{quotedSourcesJson}` is
`claim-quote-check`'s list without its locations in the live `rulebook/` slices, which this pass
called into question; code and commit-pinned locations stay.
Every other word of the templates is reused unchanged.

For `ui: touches|major` chunks, dispatch the design review too, exactly as `build/audit.md`
specifies. Its findings land in the same `## Findings Ledger` as the lenses, through this
orchestrator.

**No lens dispatched here reads `## Interpretation`, per `build/audit.md`, and this matters more
for a rules-stale chunk.** Its `## Interpretation` was written against rules that have since
moved; a lens that read it would inherit that error, and audit is the last place that can catch
an interpretation error. Do not read `## Interpretation` yourself to "save time" before
dispatching; the lenses read the fresh slices and `RULINGS.md` directly.

## 4. Persist the round, then dispatch repair, both by reference

Follow `build/audit.md`'s "Persisting the Round — Write to the Findings Ledger BEFORE Repair
Starts" exactly: append this round's `### Audit Round N` entry before repair begins, and follow
its cold-resume rule for a partial or missing current-round entry.

Open every round of this verify run with
`npx --no-install boardsmith-pipeline verify-repair-round --project <dir> --run-id <runId> --chunk <slug> --json`, using the
same run id each time,
including each round `build/repair.md` loops back to `build/audit.md` for
(its "Loop Back to Audit"). The command writes the round's heading into the Findings
Ledger, in place of the plain heading `build/audit.md` would write, and the round's findings go
under it. If it reports `alreadyOpen: true`, the round was opened before, by this run, and nothing
is written under it yet, so it wrote nothing again: carry on with it.
If it reports `triage`, it wrote nothing: the run's budget is spent, so go to `build/repair.md`'s
"Round-3 User Triage" instead of opening another round.

Then dispatch `${CLAUDE_SKILL_DIR}/../bs-shared/build/repair.md`'s bounded loop exactly as
written. Its "Repair Loop Bound" section is the round-count policy; this file adds only that a
fresh budget applies per verify run (below).

## 5. The round bound is per verify run, not per chunk lifetime

Each verify run opens a **fresh 3-round budget** for a chunk, appended AFTER that chunk's existing
rounds, never renumbering them (`state-machine.md` "Write Order": round entries are append-only
across a chunk's life).

A chunk can already carry 3 audit rounds from its build. Read as a lifetime quota, the bound would
send it straight to round-3 triage with no lens dispatched, so the chunks with the most audit
history could never be re-checked. The bound guards one session's audit/repair loop against
cycling forever; a chunk re-checked against a changed rulebook is a new question. Each round
heading names its run id, so a reader of CHUNK.md can tell which rounds belong to which run.

## 6. Close the repair with the gate re-derived now, never Step 4's snapshot

Once every finding across this chunk's rounds for this run has a disposition and no round remains
open, run `npx --no-install boardsmith-pipeline verify-repair-close --project <dir> --run-id <runId> --chunk <slug> --json`.
It re-checks the chunk's code now, never reusing the pre-repair `ImpactMapEntry.gate` Step 4
computed, and applies the answer. **Repair MAY change code, and that changes the gate's answer:**
a chunk whose code changed during repair re-opens the human playtest gate (`reopen-playtest`,
Status moves to `built`); a chunk that passes the lenses with no code change closes without
re-playtesting (`close-without-replaytest`, Status kept). Either way it clears the chunk's
rules-staleness marker in CHUNK.md, then SKETCH.md's derived pointer. If the gate cannot close
(`unknown-drift`, or `not-applicable`), it refuses with the reason and writes nothing: report that
chunk as still rules-stale. `alreadyClosed: true` means an earlier close finished; nothing was
written.

## 7. Scope-limited and report-don't-fix

If a chunk's fresh transcription is unavailable, report SCOPE-LIMITED for that chunk and move on;
never substitute a live slice. This step records findings and repair dispositions on the chunk it
is dispatched for; it never fixes reference-game content outside that chunk's own code, and never
edits a ruling.
