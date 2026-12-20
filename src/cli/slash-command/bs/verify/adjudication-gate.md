# Adjudication Gate and Impact Map

This is `verify-game.md` Step 4's delegate: Step 3's recorded verdicts become a durable
consequence, a human decision on every contradiction, a rules-staleness marker on every chunk it
affects, and a repair-gate disposition per chunk. `${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md`
"Write Order", "Authority", "Redteam Escalation" and "Rules Staleness Marker" govern every write
here; cite them by name, never restate them.

## 1. When This File Runs

Only after Step 3 has classified ALL pairs (`verify-classify-status` reports `pendingPairs`
empty), never mid-pass. The gate is batched, not fired per finding: the designer sees every
contradiction at once, with full context, instead of one interruption per finding.

## 2. Detect

Run:

```
npx --no-install boardsmith-pipeline verify-impact-gate --project <dir> --run-id <runId> --json
```

FORMAT its output: **formatted, never computed** by this file; every number below comes from that
JSON. Each contradiction's pair id is read from it too, only for the
`verify-impact-adjudicate --pair-id` call in sub-step 4. If `summary.pending` is `0`, there is
nothing to adjudicate: skip to sub-step 5 (Write) and sub-step 6 (Report).

## 3. Present

Write this presentation in `reporting.md`'s voice: the designer is settling a disagreement about
their own rulebook, so open with the question, give the two readings in plain language, and name
what changes either way. No pair ids, run ids, file paths, or verdict spellings in the body; the
provenance below is said as where each reading came from ("what the game was built to do" vs.
"what a fresh read of the same page says"), not as a field.

For each pending contradiction the JSON names, present:

- what the two readings disagree about, and where each came from, in plain words,
- both readings verbatim, under `Reading as built (pass 1):` and
  `Reading in the fresh transcription (pass 2):`,
- every affected chunk slug, **uncapped** (group and summarise for readability, but never drop a
  slug).

State explicitly, in the presentation itself, that this is **ONE question per contradictory
FINDING, never one per affected chunk.** One finding can touch six or more chunks; asking once per
chunk would put the same question to the designer six times over and train them to click through
it rather than read it.

## 4. Wait

Keep the gate-before-write discipline `build/ask.md` applies to a ruling: do **not** write
anything durable (not a `RULINGS.md` entry, not a rules-staleness marker, not an impact-map record)
until the designer has answered. Presenting is not answering; only an explicit answer authorizes
the write.

**There is no flag, option, or unattended-mode carve-out that skips this**, not even one reserved
for automation. An unattended run stops here, records what it has, and resumes later; it never
proceeds past a pending contradiction on its own authority.

Then the two terminal answers, and only these two:

- **Resolved**: the designer names which reading governs, and why. Record it with:

  ```
  npx --no-install boardsmith-pipeline verify-impact-adjudicate --project <dir> --run-id <runId> --pair-id <pairId> \
    --outcome resolved --decision "<text>" --citation "<text>" --rationale "<text>"
  ```

  This appends a `### Ruling N` entry to `RULINGS.md` in its existing three-field shape
  (`Decision` / `Citation interpreted or overridden` / `Rationale`). No new supersession syntax.

- **Deferred / aborted**: record it with:

  ```
  npx --no-install boardsmith-pipeline verify-impact-adjudicate --project <dir> --run-id <runId> --pair-id <pairId> \
    --outcome UNADJUDICATED
  ```

  The affected chunks are STILL marked rules-stale; the pass stays resumable; the lock releases
  cleanly. Like a refuted-twice dispute under `state-machine.md` "Redteam Escalation", this is a
  named, honest terminal state, not a silent pass-through: **never silently clean**.
  `UNADJUDICATED` is a real, reportable outcome, not a quiet "treat as resolved."

## 5. Write

Once every pending contradiction from sub-step 2 has an answer recorded (or at once, if
`summary.pending` was already `0`), run:

```
npx --no-install boardsmith-pipeline verify-impact-apply --project <dir> --run-id <runId> --json
```

It writes the rules-staleness marker into each affected chunk's CHUNK.md first and SKETCH.md
second, and appends the impact map to the run's own ledger. It refuses to write anything while any
pair is still unclassified (naming each pair and the `verify-classify-record` command to run) or
any contradiction is still `pending`.

## 6. Report

Run:

```
npx --no-install boardsmith-pipeline verify-impact-status --project <dir> --run-id <runId> --json
```

and format it: the `"N of M chunks rules-stale"` fraction (uncapped: every stale slug listed), and
each chunk's repair-gate disposition. **Do not enumerate the disposition values here.** They are
defined by `REPAIR_GATE_DISPOSITIONS` in `src/cli/commands/verify-impact.ts`, and
`printImpactHumanReport` iterates that array in full, so every value in the real report must
appear in what this step formats. A list restated here goes stale silently when the array changes.

Format it in `reporting.md`'s voice: the fraction and the full slug list are the DATA this report
is built from, not the sentence the designer reads. What they need is which parts of their game are
affected, named by what they do, and which of those they will have to play again once the fix
lands. Say the disposition's meaning, never its spelling.

The disposition is computed entirely by the command and only formatted here. Performing the repair
(walking the audit lenses, clearing the marker, changing the chunk's status) belongs to Step 6,
never this one.
