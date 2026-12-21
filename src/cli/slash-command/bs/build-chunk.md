---
name: bs-build-chunk
description: Build, test, audit, and playtest the next smallest unit of a BoardSmith game per the approved sketch. Use to start or resume a chunk after /bs-ingest-rules has produced a sketch.
---

# `/bs-build-chunk` — Build the Next Smallest Unit

This file is a router: it detects state, resolves the session lock, resumes at the first
incomplete step, routes full vs. light ceremony, and dispatches each step to its reference file.
`${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md` owns the status enum, the step names, the
session lock, the write order and the git protocol; cite it, never restate it.

Run to start or resume a chunk. There is no separate verify command; verification is a step
inside the chunk.

## How to Talk to the Designer

Everything the designer reads — step narration, questions, gate presentations, close-out lines —
follows `${CLAUDE_SKILL_DIR}/../bs-shared/reporting.md`. In short: lead with what they need to do,
or say plainly that there's nothing; describe what changed in the game they can see, not in this
pipeline; keep internal ids, step names, file paths, ledger counts, and verdict spellings out of
the body; never narrate bookkeeping. An ordinary step completion is one to three sentences.

## Typed by the Designer

Every step in this file writes files, and the designer's session writes none
(`${CLAUDE_SKILL_DIR}/../bs-shared/routing.md` "The Designer's Session Writes No File"). So when
the designer typed `/bs-build-chunk`, this session builds nothing itself:

- **"what's left?" or another status question** — read
  `${CLAUDE_SKILL_DIR}/../bs-check-status/SKILL.md` and follow it, which reads state and writes
  nothing.
- **"do the Chance cards next" or another reorder** — read
  `${CLAUDE_SKILL_DIR}/../bs-insert-chunk/SKILL.md` and follow it, which re-validates dependency
  order and dispatches its writes; never reorder `SKETCH.md` ad hoc.
- **Anything else** — read `${CLAUDE_SKILL_DIR}/../bs-build-game/SKILL.md` and follow it from its
  Step 0 in this same turn. Its loop dispatches this file for each chunk into a fresh subagent of
  the `judgement` role, in orchestrated mode, and conducts the gates here. If the designer asked
  for one chunk only, that run is one chunk (`/bs-build-game` Step 2).

Everything below this section is what that subagent follows.

## Orchestrated Mode (dispatched by `/bs-build-game`)

`/bs-build-game` dispatches this file into a fresh subagent for one chunk of a run
(`${CLAUDE_SKILL_DIR}/../bs-shared/orchestrate/chunk-dispatch.md`). **Orchestrated mode is declared
in the brief, never inferred**: a brief that says "You are running in orchestrated mode" for a named
chunk puts these four rules in force (`state-machine.md` "Orchestrated Runs"). A session whose brief
does not say so is the designer's, and follows only "Typed by the Designer" above.

1. **Build exactly the named chunk, then return.** Do not auto-advance into the next chunk: the
   run's own loop dispatches it.
2. **There is no designer on the other end of this context.** Never ask a question, never wait for
   approval, never assume approval. At a human gate (a rules question at `ask`, including a
   refuted-twice escalation; a checkpoint `playtest`; a repair round-3 triage; a step that failed
   twice at `judgement`; `close`'s tail delta), stop and return the gate's own
   composed text as the report's `gate.payload`. Gate-before-write is unchanged: nothing a gate
   authorizes is written until a later dispatch arrives carrying the designer's actual answer.
3. **Read the brief's answered-questions digest before any gate.** Every question the designer has
   already answered arrives quoted in the brief, and an answer already given is never re-asked
   (`${CLAUDE_SKILL_DIR}/../bs-shared/orchestrate/questions.md`). Questions this chunk genuinely
   needs are written to `QUESTIONS.md` as they are posed and returned in the report's `questions`
   field.
4. **Your final message is the return shape and nothing else** — the fields
   `orchestrate/chunk-dispatch.md` "The Return Shape" pins, consumed by name. A designer-facing
   summary belongs in its `designerSummary` field, not around the report.

Where a step file this one dispatches says to ask the designer or stop for their decision, return
that as the gate instead: the gate still stops the work, and the designer still decides. What only
informs the designer goes in the return's `designerSummary` and stops nothing.

## Model Routing

Which role does each piece of work, when review may start, and what happens when a step fails:
`${CLAUDE_SKILL_DIR}/../bs-shared/routing.md`, the one authority.
In the designer's session nothing is written by hand: `${CLAUDE_SKILL_DIR}/../bs-shared/routing.md`
"The Designer's Session Writes No File".
On entry, run `npx --no-install boardsmith-pipeline agents-check` before this skill dispatches anything,
and stop if it refuses (`${CLAUDE_SKILL_DIR}/../bs-shared/routing.md` "Before the First Dispatch").

No review step starts until `npx boardsmith verify --chunk <slug>` has passed for the commit under
review and `npx --no-install boardsmith-pipeline review-gate <slug>` has opened: the red team, every audit round and the
final-acceptance pass (`routing.md` "No Review Before Verify"). A step that fails is retried as `routing.md` "When a Step Fails" says. Every dispatch and review round is
recorded in the chunk's run log.

## Context-Economics Hard Rule

**The orchestrator never reads rulebook slices, BoardSmith docs, or generated code itself.**
Every fact it needs about a chunk's rules or code comes from the structured return a dispatched
subagent hands back, never from re-reading a slice or source file a subagent just wrote. Research
(rulebook slices, docs), audits, large reads and repairs are dispatched to sub-agents, so the main
thread stays lean: research at the `judgement` role, audits at the `judgement` and `review` roles,
large reads at the `mechanical` role, repairs at the role whose work failed, one role up after a
second failure there (`routing.md`).

State files are different: reading them is the orchestrator's job. In particular it reads the
chunk-state sections the group-1 steps consume — `## Interpretation` and `## Visibility
Declaration` after investigate writes them, and `## Redteam Rounds` at the ask step (the persisted
verdicts the gate consumes, especially on a cold resume) — bounded to this one chunk. That read is
the sanctioned channel that supplies the numbered claims list to the redteam dispatch prompts and
the ask record. The ban is on re-deriving content from sources (slices, docs, code), not on
reading chunk state. `build/investigate.md` and `build/redteam.md` restate the source-reading ban
because those are the steps where the temptation is strongest.

## Concurrency Within a Chunk

Work that only reads runs at the same time by default; work that writes stays in order. Reading in
parallel costs no accuracy, because no reader sees another's output: that independence is already
the rule for each of these steps.

- **investigate** — the investigate subagent issues its source reads (cited slices, the INDEX
  search, `RULINGS.md`, `DECISIONS.md`, the required docs) together, not one after another
  (`build/investigate.md` "Fan-Out Dispatch").
- **redteam** — the two refuters and the coverage adversary are dispatched in one message
  (`build/redteam.md`).
- **audit** — every lens, plus the design-review agent (`build/design-review.md`) for a
  `ui: touches|major` chunk, is dispatched in one message (`build/audit.md`).

What stays sequential: every write to `CHUNK.md` and the ledgers, made by the orchestrator only
after all of a step's agents have returned (a round is persisted whole, never agent by agent), and
the steps themselves, since each one reads what the one before it wrote. Chunks as a whole are a
different question, answered by code, not here: `orchestrate/chunk-dispatch.md` "Parallel
Dispatch".

## Step 0: Entry — Layout Check + Ingest Synthesis Check + Consistency Check + Session Lock

On entry, before any other work, run:

```bash
npx --no-install boardsmith-pipeline doctor
```

**This is the layout gate and it is not optional.** Every design artifact lives under the
project's `design/` directory, and every path named in this skill is relative to it
(`${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md` "Project Layout", which also says that
throwaway scripts go in `.boardsmith/scratch/` and anything cited as evidence in the committed
`chunks/<slug>/evidence/`). On a non-zero exit run `npx --no-install boardsmith-pipeline doctor --fix`,
which moves everything into place with `git mv` and deletes nothing, then continue. Do not
hand-move these files and do not proceed against a project that failed this gate.

Then run:

```bash
npx --no-install boardsmith-pipeline ingest-check
```

**This is not optional.** The pre-commit hook that performs ingest synthesis runs only when a
commit is made, so a slice edited by hand since the last commit, or a project made before the hook existed, can
leave `rulebook/` out of step with its slices, and investigate reads `INDEX.md`. If it exits
non-zero it has already repaired `rulebook/` on disk, and the copy of `rulebook/INDEX.md` in your
context is stale: re-read `rulebook/INDEX.md` and any slice it names, then re-run the command until
it passes. Where it prints a remedy instead of repairing, follow it. For a slice that does not say
which document it was transcribed from, it prints an `npx --no-install boardsmith-pipeline ingest-slice-source` line: in
a project with one document that line is complete; with several, ask the designer which document
each listed slice came from (never infer it from the file name), then run it once per document,
and re-run `ingest-check`.

Then convert any state written before the design session (`state-machine.md` "Upgrading State
Written Before the Design Session"), and run the consistency check described in
`${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md` ("Consistency Check"). Use literal `ls <file>` checks in the current directory, never
`**/glob` patterns that search subfolders.

Then resolve the session lock (`${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md` "Session
Lock"). If the lock value is in the released/no-lock state (`Session Lock: none`, which a clean
`close` leaves), take the lock silently — write this session's identity and a fresh
`date -u +%Y-%m-%dT%H:%M:%SZ` clock-read — and continue; do NOT warn.

Otherwise classify the lock against **the chunk this session is about to resume**: the chunk the
brief names, the same target Step 1 routes. Implement ALL THREE outcomes literally, never collapse
them into one branch:

1. **Same chunk resume** — the lock names the same chunk this session is about to resume.
   This is NOT stale and does not warn. Refresh the lock's timestamp (a fresh `date -u
   +%Y-%m-%dT%H:%M:%SZ` read) silently and continue.
2. **Different, live lock** — the lock is less than 24 hours old and names different work than
   this session is about to touch. This is a live concurrent session: never clobber it. Return
   `outcome: stuck` with `stuckDetail` naming the lock, for the designer to decide.
3. **Stale lock** — the lock's timestamp is more than 24 hours old, naming any chunk. Return
   `outcome: stuck` with `stuckDetail` reporting it as stale; the designer confirms clearing it
   before a session takes the lock.

## Step 1: Resume Routing

**No chunk is built before the design sign-off.** If `DESIGN.md` does not exist (`ls
DESIGN.md` in `design/`), the design session
(`${CLAUDE_SKILL_DIR}/../bs-shared/ingest/design-session.md`) has not run, and it runs only in the
designer's session (`/bs-build-game` Step 1b, before any dispatch). Return `outcome: stuck` with
`stuckDetail` saying the design session has not been signed off, so the run skipped it.

The resume target is the chunk the brief names, never another: `/bs-build-game` derived it with
`npx --no-install boardsmith-pipeline next-chunk`. A brief naming a `verified` or `verified (user-waived)` chunk returns
`outcome: stuck` rather than resuming it. Read that chunk's `chunks/<slug>/CHUNK.md` → route to the
**first incomplete step** on its Step Checklist (`${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md` "Step Names"). A chunk whose
Status line reads `stale — re-derive before build` stops routing instead — see "Status Enum and
Stale Marker" below.

**Final-acceptance chunk target (checked BEFORE the generic tail-entry path below):** if the
resume target is the sketch's `## Mandated Chunks` final-acceptance chunk
(`${CLAUDE_SKILL_DIR}/../bs-shared/templates/SKETCH.template.md`), it is NOT an ordinary chunk and
does NOT route against the plain `full` or `light` Step Checklist. Its ceremony is
`final-acceptance` and its Step Checklist is exactly these four items:

- [ ] final-acceptance
- [ ] playtest
- [ ] revise
- [ ] close

A final-acceptance chunk whose `final-acceptance` item is checked but its Status still reads
`proposed` was left there by a pipeline that did not yet write it: write `Status: built` to
CHUNK.md, then SKETCH.md's derived pointer, and commit, before routing on.

Route to the **first incomplete item** as everywhere else. `final-acceptance` dispatches
`${CLAUDE_SKILL_DIR}/../bs-shared/build/final-acceptance.md` (its coverage check and 7-point check,
the design-QA pass); its output becomes this chunk's playtest script, and `playtest`/`revise`/`close`
then run **on top of** it as the ordinary group-4 gate, never in place of the human playtest of the
finished game. It has an extra handoff seam before `playtest`: a resume checkpoint, not a stop.
Its sub-parts persist individually, so a resume after a crash re-enters mid-pass
(`build/final-acceptance.md` "Sub-Step Resumability and the Handoff Seam Before `playtest`"); the
session still flows straight from `final-acceptance` into `playtest` and stops at its human gate.

The final-acceptance chunk is always the LAST `## Ordered Chunk List` entry, so until routing first
reaches it, it is a sketch-level tail entry with no `chunks/<slug>/` directory. That is why this
rule runs before the generic tail-entry path: otherwise that path would fill an ordinary checklist.
Detail it the way the tail path below does, with two differences: write
`## Ceremony: final-acceptance`, and write the `## Step Checklist` as exactly the four items above,
not the template's 11-item full or 3-item light list (`templates/CHUNK.template.md`'s
CEREMONY-CONDITIONAL block recognizes this variant).

**Sketch-level tail-entry target:** if the resume target is any other sketch-level tail entry —
`Status: proposed (sketch-level — no CHUNK.md yet)`, no `chunks/<slug>/` directory (by design;
the consistency check exempts tail entries) — the missing CHUNK.md is NOT a parse failure.
CHUNK.md creation happens here, lazily, when routing first reaches the entry:
`close` never creates a next chunk's CHUNK.md (`build/close.md`). Before starting `investigate`,
create `chunks/<slug>/`, derive the chunk's CHUNK.md by filling `${CLAUDE_SKILL_DIR}/../bs-shared/templates/CHUNK.template.md` from
the SKETCH.md entry (slug, `## ui:` tag, ceremony, cited slices — filling the template, never
restructuring it), then rewrite the SKETCH.md tail line to the derived-pointer form
`Status (derived from chunks/<slug>/CHUNK.md): proposed`
(`${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md` "Cold-Resume Parse Contract"; write order
CHUNK.md first, SKETCH.md second) — and only then route to `investigate` as the first incomplete
step. A tail entry is still a nameable chunk slug for Step 0's lock classification.

An **awaiting-playtest** chunk — one whose first incomplete Step Checklist item is `playtest`
(everything through `repair` checked on the full ceremony, or through `test` on the light path)
— is not a fresh start: this router's first move is to **re-pose the pending question verbatim**
— the exact test-script text already recorded in `CHUNK.md` — rather than restating it in new
words or silently re-running an earlier step. `Status: built` alone is NOT the test: a full-
ceremony chunk that has not yet run `audit`/`repair` also reads `Status: built`; only the
checklist position decides.

## Step 2: Ceremony Routing

Every chunk declares its ceremony in `CHUNK.md`'s `## Ceremony` field: `full`, `light`, or
`final-acceptance`. The `final-acceptance` chunk is exempt from this full/light ceremony routing;
Step 1 routes it. For every other chunk, quote both step lists verbatim —
never paraphrase, never reorder:

**Full ceremony (11 steps, exact):**

`investigate, redteam, ask, spec, build, test, audit, repair, playtest, revise, close`

**Light path (3 steps, exact):**

`build, test, playtest`

### Full-ceremony dispatch table

| Step | Dispatch target | Role (`routing.md`) |
|------|------------------|------|
| investigate | `${CLAUDE_SKILL_DIR}/../bs-shared/build/investigate.md` | `judgement` (one re-investigate round allowed) |
| redteam | `${CLAUDE_SKILL_DIR}/../bs-shared/build/redteam.md` | `judgement`, after `review-gate` |
| ask | `${CLAUDE_SKILL_DIR}/../bs-shared/build/ask.md` | no agent; stops for the designer only on a rules question the rulebook, its additional sources and `RULINGS.md` cannot answer |
| spec | `${CLAUDE_SKILL_DIR}/../bs-shared/build/spec.md` | `judgement` |
| build | `${CLAUDE_SKILL_DIR}/../bs-shared/build/build.md` | `bounded` |
| test | `${CLAUDE_SKILL_DIR}/../bs-shared/build/test.md` | no agent: commands |
| audit | `${CLAUDE_SKILL_DIR}/../bs-shared/build/audit.md` | `judgement` (fidelity) and `review`, after `review-gate` |
| repair | `${CLAUDE_SKILL_DIR}/../bs-shared/build/repair.md` | the role whose work failed, once; one role up after a second failure there |
| playtest | `${CLAUDE_SKILL_DIR}/../bs-shared/build/playtest.md` | the designer |
| revise | `${CLAUDE_SKILL_DIR}/../bs-shared/build/revise.md` | the designer's triage |
| close | `${CLAUDE_SKILL_DIR}/../bs-shared/build/close.md` | no agent: bookkeeping |

### Light path (routing, not a step)

Chunks tagged `light` at proposal time run `build, test, playtest` only, over the same
`build.md`/`test.md`/`playtest.md` reference files; there is no `light.md`.
The designer is told which ceremony is in effect when the chunk is proposed. A chunk may be `light`
only if it introduces no new game behavior, and is re-proposed as full ceremony if it turns out
mid-build to need some. That bound, the light path's status transitions, and the `close`
bookkeeping a light chunk's `playtest` performs are
`${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md` "Step Names (exact, light path — trivial
chunks)". A light-path chunk does not detail the sketch tail
or propose the next chunk: Step 1's lazy tail-entry detailing derives any undetailed tail entry
when routing next reaches it.

## Step Group 1 Dispatch — `{investigate, redteam, ask}`

A session runs continuously across the step groups (`${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md`
"Session Handoff Seams") and stops only at a human-input gate or a stuck automated step. `ask` does
not wait for approval, so unless a rules question parks the chunk, this same session continues
into group 2 (`spec → build → test`), with no handoff. There is no context stop
(`state-machine.md` "Session Handoff Seams").

**Every step persists before the next starts:** when a step completes, the orchestrator checks
off that step's item on CHUNK.md's Step Checklist (a state-file write) before dispatching the
next step — `investigate` is checked off after its return is recorded, `redteam` after its
`### Redteam Round N` entry lands in CHUNK.md's `## Redteam Rounds` (see `${CLAUDE_SKILL_DIR}/../bs-shared/build/redteam.md`
"Persisting the Round"), and `ask` as part of its write order (see `${CLAUDE_SKILL_DIR}/../bs-shared/build/ask.md`
"The Write Sequence"). This is the state Step 1's first-incomplete-step routing routes on: an
unchecked step is re-run from scratch on a cold resume, so a completed-but-unchecked step would
duplicate work — never leave a completed step unchecked.

**investigate:** Delegate the entire investigate sequence to `${CLAUDE_SKILL_DIR}/../bs-shared/build/investigate.md`,
which writes the numbered claims list and visibility declaration directly into `CHUNK.md`. Consume
its return by the pinned field names: `claimsList`, `visibilityDeclaration`,
`newlyDiscoveredCitations` — the return is a summary, never the full claims text. To hand the claims
on, this router then reads `CHUNK.md`'s `## Interpretation` and `## Visibility Declaration`
directly (the Context-Economics Hard Rule above). That text is what gets embedded verbatim as
`{numberedClaimsList}` in each redteam dispatch prompt and later restated in designer language at
the ask step.

**redteam:** Delegate the entire redteam sequence to `${CLAUDE_SKILL_DIR}/../bs-shared/build/redteam.md`.
Consume the refuters' return by field name — `claimNumber`, `verdict`, `objection` — and the
coverage adversary's return by field name — `missingInteractions` (itself keyed by
`ruleDescription`, `citation`). Escalation is `build/redteam.md`'s and `state-machine.md`
"Redteam Escalation"'s to own; this router only routes the aggregated outcome to the next step or
returns it as a gate. A refuted-twice escalation is a rules question for `ask` (`build/redteam.md`),
which stops for the designer only when the rulebook, its additional sources and `RULINGS.md`
cannot answer it.

**ask:** Delegate to `${CLAUDE_SKILL_DIR}/../bs-shared/build/ask.md`, which records the
interpretation and every default taken in `DECISIONS.md` for the designer's batch review, requests
assets in `ASSETS.md` (`${CLAUDE_SKILL_DIR}/../bs-shared/templates/ASSETS.template.md`), and writes `Status: approved` **last** (`state-machine.md` "Write Order"). It does not wait
for the designer: only a rules question the rulebook, its additional sources and `RULINGS.md`
cannot answer parks the chunk here (`build/ask.md` "Parking the Chunk on a Rules Question"), and
any `RULINGS.md` entry (`${CLAUDE_SKILL_DIR}/../bs-shared/templates/RULINGS.template.md`) is
written only from the designer's own answer. A resumed session that finds
`Status: approved` on disk therefore knows the interpretation was settled and recorded; it never
infers that from anything else.

## Step Groups 2–3 (dispatch prose lives in their own reference files)

Group 2 `{spec, build, test}` and group 3 `{audit, repair}` are dispatched per the Step 2 table;
their delegation, persistence and end-of-group rules live in their own step files.

The one thing this router enforces across the group-2 seam is the **red-before-green ordering**:
`spec` is dispatched first and its Step Checklist item is checked off only when CHUNK.md's
`## Spec Manifest` is complete (`${CLAUDE_SKILL_DIR}/../bs-shared/build/spec.md` "Persistence —
`## Spec Manifest` (crash/resume)"). `build` is never dispatched for a chunk
whose `spec` item is unchecked — an unchecked `spec` means the failing tests were not observed, and
dispatching `build` anyway produces code with no red-phase evidence behind it, which is precisely
what the separate step exists to prevent.

## Step Group 4 Dispatch — `{playtest, revise, close}`

Reached by continuing from group 3 in the same session. Its stopping points are human-input
gates: the `playtest` human-verification gate below, and `close`'s sketch-tail delta gate when it
needs approval. The `revise` step may loop (`revise-1`, `revise-2`, … — see
`${CLAUDE_SKILL_DIR}/../bs-shared/build/revise.md` "Round-Bounding and Persistence") inside this
one session; the group label's single `revise` denotes that whole loop.

**Every step persists before the next starts:** `playtest` checks off its own Step Checklist item
as part of its Verified-Checklist gate write (see `${CLAUDE_SKILL_DIR}/../bs-shared/build/playtest.md` "The Verified Gate"); a
`revise` round is persisted as a new `### Revise N` entry in CHUNK.md's `## Revision Rounds`
before looping back to `playtest` (see `${CLAUDE_SKILL_DIR}/../bs-shared/build/revise.md` "Round-Bounding and Persistence"); `close`
persists the verified commit hash and decision rollup before proposing the next chunk (see
`${CLAUDE_SKILL_DIR}/../bs-shared/build/close.md` "Bookkeeping Sequence"). An unchecked or unpersisted step is re-run from scratch
on a cold resume — never leave a completed step's write pending.

**playtest:** Delegate to `${CLAUDE_SKILL_DIR}/../bs-shared/build/playtest.md`, which routes on its
own Milestone/UI Gate: only a **milestone chunk with visible UI** (SKETCH.md's `Milestone:` flag is
not `none` AND `ui:` is `touches`/`major`; `state-machine.md` "Session Handoff Seams" lists the
checkpoints) gets the human-verification gate — returned as a `playtest` gate carrying the
numbered click-by-click test script, which `/bs-build-game` puts to the designer, and a later
dispatch records their item-by-item confirmation. Any other chunk skips the human stop entirely:
`playtest.md` writes
`Status: verified` off `build/test.md`'s automated test pass and this group flows straight
through to `close`. If the designer's answer confirms the whole script clean, this group proceeds
to `close`; if it reports any issue, to `revise`. A rules question surfaced during this chunk's
work always stops it, milestone or not.

**revise (only if playtest surfaced an issue):** Delegate the 4-category triage to
`${CLAUDE_SKILL_DIR}/../bs-shared/build/revise.md` — every feedback item the human reported gets exactly one of the four
dispositions (this-chunk defect, future scope, not-built-yet, rules change), appended to CHUNK.md's
`## Revision Rounds`. Revise loops back to `playtest` for a targeted re-test of just the items this
round fixed, never a blind full re-test, until every this-chunk-defect item has a recorded
disposition.

**close:** Once `playtest` confirms the chunk clean (with or without an intervening `revise`
loop), delegate to `${CLAUDE_SKILL_DIR}/../bs-shared/build/close.md` — recording the verified
commit hash, rolling up decisions, and presenting the sketch tail's delta (never a silent rewrite),
returned as a `tail-delta` gate for the designer's explicit approval before SKETCH.md's
`## Ordered Chunk List` is written. A light-path chunk runs this bookkeeping from inside its own
`playtest` step (Step 2 "Light path").

End of the chunk: return `outcome: closed` once `close`'s Done Gate has passed. The run's loop,
not this session, dispatches the next chunk.

## Status Enum and Stale Marker (cite, do not restate)

This router routes on the exact enum `${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md` "Status Enum (exact)" defines:
`proposed`, `approved`, `built`, `verified`, `verified (user-waived)`. A `CHUNK.md` whose Status
line reads `stale — re-derive before build` (set by `/bs-insert-chunk`) is never resumed as if it
were a normal pending chunk — this router stops and hands off to the re-derivation this stale
marker calls for rather than guessing which step to resume.
