# Classification Dispatch

This is `verify-game.md` Step 3's delegate, the judgment half of verification. By the time it runs,
Step 2 (`staging-dispatch.md`) has staged a complete re-transcription for this run; every pair
here compares that staged output against the live rulebook.

## Context Economics

`verify-game.md` "Context-Economics Hard Rule" applies. The temptation is sharpest here: comparing
two things feels like it requires reading both yourself. It does not. The classification subagent
(`${CLAUDE_SKILL_DIR}/../bs-shared/verify/classification-subagent.md`) is the one place a slice is
read. The orchestrator's own turns and the prompts it writes hold no quoted-rule line, no
`Derived (p.` line, and no `Visual (p.` line; the subagent's return may hold `quotedPass1` and
`quotedPass2`, which the orchestrator passes to the record command unread.

## Pair Enumeration

```
npx --no-install boardsmith-pipeline verify-classify-pairs --project <dir> --run-id <runId> --json
```

Take the pair set from its JSON output. **Never derive pairs by filename, never by reading
`INDEX.md`, and never by eyeballing the staging directory.** The two passes chose their own
filenames and section boundaries, so slices correspond by page-span overlap alone, which this
command computes. A pair group can be many-to-many; an uneven file count across a group is normal,
not a finding.

## Resume: Before Any Dispatch

```
npx --no-install boardsmith-pipeline verify-classify-status --project <dir> --run-id <runId> --json
```

Dispatch only the pairs its `pendingPairs` field names. **The ledger, not the filesystem, is the
only source of truth for what is recorded**: do not decide what still needs classifying by which
pairs seem obviously done.

`unpaired-slice` and `presentation-only` groups are **NOT** dispatched: there is nothing to
classify on one side, or nothing rule-bearing on either. They are surfaced to the designer in
Step 9's close report, not judged here.

## Dispatch

For each pending pair, dispatch one subagent, as the agent `npx --no-install boardsmith-pipeline agent judgement` names
(`routing.md`), with `Work package: verify-game` as its prompt's first line and a `### Dispatch N`
entry (`Work: classify <pair id>`) in `design/run-log/verify-game.md`. **Do not compose, restate,
or summarize the classification contract in the dispatch prompt.** The subagent reads
`${CLAUDE_SKILL_DIR}/../bs-shared/verify/classification-subagent.md` itself. Copy this pointer
block byte-identical, filling the three fields from the pair's JSON:

```
BS-CLASSIFY-V1

Read `${CLAUDE_SKILL_DIR}/../bs-shared/verify/classification-subagent.md` in full and follow it
exactly.

Pair id:      {pairId}
Live slices:  {liveSlicePaths}
Staged slices: {stagedSlicePaths}
```

**The `BS-CLASSIFY-V1` token is required and the subagent validates it.** A dispatch without it is
rejected unread. The token cannot be produced from memory, so carrying it proves the block was
copied rather than composed. Copy the block; do not retype it.

## Recording

For each subagent return, record its verdict:

```
npx --no-install boardsmith-pipeline verify-classify-record --run-id <runId> --pair-id <pairId> --label <label> --evidence <text> --quoted-pass1 <text> --quoted-pass2 <text> --project <dir> --json
```

using exactly the fields the return carries; the orchestrator does not open a slice to check them.
**Staleness and provenance are computed by the command, never by this file.**

A missing or non-enumerated `label` is passed through as received; `verify-classify-record`
records it as `unclassified`. **Never retry a dispatch with a guessed label to make a pair look
classified**: an honestly `unclassified` pair surfaced to the designer is the correct outcome when
the subagent could not judge it.

## Close

When `npx --no-install boardsmith-pipeline verify-classify-status --run-id <runId> --project <dir> --json` reports
`pendingPairs` empty, this step is done and `verify-game.md` Step 4 (the adjudication gate) takes
over. This step records verdicts and nothing else: no marker is set in `CHUNK.md` or `SKETCH.md`,
no repair loop is opened, no adjudication gate is run, and no staged slice ever takes a live
one's place.
