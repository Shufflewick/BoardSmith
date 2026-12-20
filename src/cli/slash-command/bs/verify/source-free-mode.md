# Source-Free Mode: The Reduced Pass

This file is reached from exactly ONE place: `${CLAUDE_SKILL_DIR}/../bs-shared/verify/source-resolution.md`'s
Negative case, when no archived source exists at `rulebook/source/` and no candidate sits at the
project root either. **There is no flag anywhere in this skill that enters this file**: a
`--source-free` flag would let someone claim reduced scope on a project that HAS source, which is
skipped verification that still looks verified. Entry here follows from disk state alone, never
from a choice this skill or its caller makes.

## What already ran

Steps 0 and 1 (`verify-game.md`): state detection, the session lock, and source resolution itself,
the check that found nothing to resolve.

## Steps 2-6 do not run: they have no input

Re-transcription (Step 2), classification (Step 3), the adjudication gate and impact map (Step 4),
ruling re-check (Step 5), and repair dispatch (Step 6) each consume a FRESH RE-TRANSCRIPTION of the
archived source. With no source there is nothing for them to consume, so skipping them is not a
shortcut; it is the only honest option.

## What still runs, unchanged

In order:

1. `npx --no-install boardsmith-pipeline trace-check --json`.
2. `npx --no-install boardsmith-pipeline drift-check --json`.
3. `verify-game.md` Step 7 (Derived-Line Re-Check), dispatched exactly as written there.
4. `verify-game.md` Step 8 (Worked-Example Replay), dispatched exactly as written there.
5. Close (below).

All four checks need no source. Which steps run is decided by `verify-source-free-check`, not by
this file.

### Step 8's mismatches are all not-source-verified

Here every mismatch Step 8 surfaces lands in the not-source-verified bucket, because
`QuoteVerifiedProvenance` has no archived source to check a quote against. A mismatch is still a
mismatch, but it is reported as a question about the quote, never an accusation against the code.
`verify-example-replay` does this gating itself.

## The unchecked-classes report: formatted, never computed

Run `npx --no-install boardsmith-pipeline verify-source-free-check --json` and format its `uncheckedDefectClasses[]`, one
line per entry, naming the class and the check that would have caught it (`defectClass` and
`wouldHaveBeenCaughtBy` from the command's JSON).

This file MUST NOT contain a hand-authored list of defect classes. The step-to-defect-class mapping
lives in exactly one place, `VERIFY_PIPELINE_STEPS` in `verify-source-free.ts`; a second copy
here, even a partial or reworded one, drifts. Scope, and what went unchecked, are read from the
command, never declared by this skill.

Formatting is not transcribing. Per `reporting.md`, the designer reads one plain sentence framing
why this pass was reduced (there's no rulebook file to check the game against, so these kinds of
mistakes went unchecked), followed by the classes in their own words. `defectClass` and
`wouldHaveBeenCaughtBy` are where the content comes from, not strings to print raw.

## Close: exit 0, a reduced pass is a successful pass

The pass SUCCEEDS and exits 0. A reduced pass is never a failure: the absence of source is an
honest, reportable fact about the project, not a defect in the pass.

The Close DISPATCHES:

```
npx --no-install boardsmith-pipeline verify-close-record --project <dir>
```

**With no `--run`.** Source-free mode never allocated a staging run, so there is no run ledger to
name. This is the same command `verify-game.md` Step 9's Close dispatches on the full path; only
`--run` differs.

It writes the `## Verified Against` block for every chunk this pass evaluated, recording
`scope: code-conformance-only` with the unavailable-source reason, so a later reader of `CHUNK.md`
sees the reduced scope without this session's transcript.

Report the command's `recorded[]` and `errors[]` by FORMATTING its `--json` output. A chunk that
could not be recorded is named in the Close report by its slug, never silently dropped. A non-empty
`errors[]` does NOT fail the pass; a Close reports rather than gates.
