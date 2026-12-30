---
name: bs-build-game
description: Build a whole BoardSmith game from its approved sketch — orchestrates chunks in fresh subagents (independent ones side by side when the checks allow), handles every question and playtest itself, files BoardSmith bugs upstream, and resumes cleanly in a fresh session or after a crash. Use to run or resume a full build.
---

# `bs-build-game` — Build the Whole Game

This file is a **run loop**: it checks the project, resolves run state, dispatches each chunk into
a fresh subagent of the `judgement` role (independent chunks side by side when `parallel-check`
allows), conducts every human gate itself, and stops only when it must.
`${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md`, `bs-build-chunk` and the `orchestrate/`
reference files own the chunk pipeline, the status enum and the session lock; cite them, never
restate them.

Run to start or resume a full build.

## What This Skill Is For

Each chunk is built by a **fresh subagent** that uses its own context window and returns a short
report (`orchestrate/chunk-dispatch.md`). The orchestrator keeps only the conversation: the
questions, the playtests, the decisions, and the run's own journal. So a whole game can be built in
one sitting, and a fresh session or a crash costs a re-invocation and nothing else.

Three things it owns that no single chunk can:

- **Answers that outlive the session.** Every question and answer is filed in the game's own
  `QUESTIONS.md`, and every dispatch carries the settled answers with it, so a question is asked
  once (`orchestrate/questions.md`).
- **Bugs that go where they can be fixed.** A BoardSmith bug or a genuine library gap found while
  building is filed in `FILINGS.md` and, with the designer's say-so, posted to the BoardSmith issue
  tracker (`orchestrate/filings.md`).
- **A resumable run.** `RUN.md` records which gate was open and why the last run stopped, so a cold
  start picks up exactly there (`orchestrate/run-state.md`).

## How to Talk to the Designer

Everything the designer reads follows `${CLAUDE_SKILL_DIR}/../bs-shared/reporting.md`: lead with what
they need to do or say plainly that there's nothing, describe what changed in the game they can see,
and keep chunk slugs, step names, ledger names, file paths, dispatch counts, and status spellings out
of the body. This skill is chattier than most only in that it runs longer — that is not licence to
narrate the machinery. A chunk closing is one to three sentences about the game. A run of six chunks
is not six progress reports about a pipeline.

When relaying a subagent's work, relay **its** `designerSummary` — do not compose your own account
of work you did not do (`reporting.md` "Don't Defend the Work").

## Model Routing

Which role does each piece of work, when review may start, and what happens when a step fails:
`${CLAUDE_SKILL_DIR}/../bs-shared/routing.md`, the one authority.
When the designer's session writes directly and when it delegates: `${CLAUDE_SKILL_DIR}/../bs-shared/routing.md`
"When to Delegate and When to Write Directly".
On entry, run `npx --no-install boardsmith-pipeline agents-check` before this skill dispatches anything,
and stop if it refuses (`${CLAUDE_SKILL_DIR}/../bs-shared/routing.md` "Before the First Dispatch").

Each chunk is dispatched as the `judgement` role's agent (`orchestrate/chunk-dispatch.md`). No
review step starts until `npx boardsmith verify --chunk <slug>` has passed and
`npx --no-install boardsmith-pipeline review-gate <slug>` opens, in any chunk the run dispatches and for the cross-chunk
lens the run itself sends after a merge (`routing.md` "No Review Before Verify"). A `closed` return
is checked as Step 4 says.

## Context-Economics Hard Rule

**The orchestrator never reads rulebook slices, BoardSmith docs, generated code, or a chunk's
`CHUNK.md` body.** It reads exactly: `SKETCH.md`, `RUN.md`, `QUESTIONS.md`, `FILINGS.md`, the
`Status:`/Step-Checklist lines of the chunk it is routing, and the verbatim gate payload a subagent
hands back. Everything else comes from a structured return
(`orchestrate/chunk-dispatch.md` "The Return Shape"). This is `build-chunk.md`
"Context-Economics Hard Rule" one level up: if the work needs checking, the pipeline's own audit
steps do it; dispatch, don't re-read.

## What This Session Writes Directly

This session makes its own small writes directly — no subagent (`routing.md` "When to Delegate and
When to Write Directly"): run log entries, `RUN.md`, `QUESTIONS.md`, `FILINGS.md`, the session
lock in `SKETCH.md`, and the designer's answers in `RULINGS.md` and `DECISIONS.md` (along with the
playtest gate's records in `build/playtest.md`, the cross-chunk lens's records in `build/audit.md`,
and `state-machine.md`'s conversions, repairs and lock). Every chunk (`bs-build-chunk`,
`bs-build-bot`), the design session's mocks, checks and sign-off (`ingest/design-session.md`), and
the cross-chunk lens (`build/audit.md`) stay dispatched to fresh subagents.

Batch writes that fall at one point into one commit in the checkout they belong in (a chunk's own
worktree for its run log and gate answers in a parallel batch), reading the clock
(`date -u +%Y-%m-%dT%H:%M:%SZ`) for every timestamp written. Chunk record commits write only files
under `design/` and use `chunk-<slug>/record-<what>` (`state-machine.md` "Git Protocol"). In the
main checkout, commit on the branch of the piece of work the write belongs to, or of the piece the
run does next, which this session makes first (`state-machine.md` "Branches and Landing");
`RUN.md`'s creation at Step 1 is the first commit on the design session's or first chunk's branch.

## Who Answers a Gate

Only the designer answers a rules question or signs off a playtest. An unattended run parks the
chunk at that question and keeps building the chunks that do not need the answer. The parked
chunk's question stays pending in `QUESTIONS.md` and the chunk is named in `RUN.md`'s
`Open Gate:`; the run stops on the unanswered-gate stop condition (`orchestrate/run-state.md`
"Stop Conditions") only when every remaining chunk waits on the designer, or at a planned blocking
checkpoint: the design sign-off, a checkpoint playtest, a repair round-3 triage, or a step that
failed twice at the top role (`state-machine.md` "Session Handoff Seams"). The `ask` step itself
never stops the run: it records its interpretation and defaults in `DECISIONS.md`, and the designer
reviews them in one batch at the next blocking playtest. The orchestrator relays gates; it never answers one, never takes a
ruling or an archive override as "reversible" and so safe to settle alone, and never writes a
sign-off. A designer decision about one chunk is never a precedent for another: an answer covers the
question it answered, and a playtest waiver covers only the chunks it names, until it expires
(`build/playtest.md` "The Verified Gate"). Code holds this line: `npx --no-install boardsmith-pipeline chunk-signoff` is the
only writer of a verified status, and `npx --no-install boardsmith-pipeline chunk-check` refuses one it did not produce.

A project whose chunks were verified before those gates existed is refused until the designer
records the one-time `npx --no-install boardsmith-pipeline chunk-gate-transition --by "<designer>"` (`build/playtest.md`
"Chunks Verified Before the Gates"). That is the designer's statement about their own chunks, so it
is a gate like any other: put it to the designer, and never run it under the run's own name.

## Step 0: Entry — Layout, Ingest Synthesis, Consistency, Lock

Before anything in this step or the next records or commits, if `main` is checked out, make the
branch of the piece of work the run does next (`state-machine.md` "Branches and Landing"):
`design-session` when `DESIGN.md` does not exist, otherwise `chunk-<slug>` for the chunk
`npx --no-install boardsmith-pipeline next-chunk` names, or, when it names none, the first chunk `RUN.md`'s
`Open Gate:` names. Step 3 renames it `batch-<slug>` (`git branch -m`) when that chunk is built in
a batch.

Then run the checks `bs-build-chunk` Step 0 owns, handling each as it says:

```bash
npx --no-install boardsmith-pipeline doctor
npx --no-install boardsmith-pipeline ingest-check
```

On a non-zero `ingest-check` exit, re-read only `rulebook/INDEX.md` (never a slice, per the
Context-Economics Hard Rule above), re-run it, and only then continue. Then convert any state written before the design session
(`${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md` "Upgrading State Written Before the Design
Session"), run the consistency check in
`${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md` "Consistency Check", using literal `ls <file>`
checks, and resolve the session lock per that file's "Session Lock" — all three outcomes (same-chunk
resume refreshes silently, a different live lock warns and stops, a stale lock is reported for the
designer to clear), classified against the chunk this run is about to resume.

The run holds the lock for its whole duration, refreshing it at each dispatch boundary with a fresh
`date -u +%Y-%m-%dT%H:%M:%SZ` read. A dispatched subagent finds a lock naming the chunk it was sent
to build — its own Step 0 classifies that as a same-chunk resume and refreshes it, which is correct
and silent.

**If `SKETCH.md` does not exist,** there is no sketch to build from. Hand off to project kickoff by
reading `${CLAUDE_SKILL_DIR}/../bs-ingest-rules/SKILL.md` and following it in this same turn (the
handoff `bs-create-game` uses — read the sibling instructions, never re-dispatch them as a separate
skill invocation). When it finishes, continue into Step 1 here.

## Step 1: Run State

Resolve `RUN.md` per `${CLAUDE_SKILL_DIR}/../bs-shared/orchestrate/run-state.md`: create it from
`${CLAUDE_SKILL_DIR}/../bs-shared/templates/RUN.template.md` if this is the project's first
orchestrated run, otherwise run that file's six-step resume algorithm — read the journal, derive the
true build position from `SKETCH.md`, reconcile the two (`CHUNK.md` always wins), read the answered
and pending questions, and resolve any open gate **before** dispatching anything.

If this project predates the filings ledger — no `FILINGS.md`, but a hand-rolled
`BOARDSMITH-BUGS.md` — run that file's one-time conversion now, before the first dispatch, so a
chunk never files into two places (`${CLAUDE_SKILL_DIR}/../bs-shared/orchestrate/filings.md`
"Adopting a Pre-Existing Bug Ledger").

A project whose state predates the design session was converted at Step 0
(`state-machine.md` "Upgrading State Written Before the Design Session"). A sketch with no
animation chunk gets one the way Step 6 adds a missing bot chunk.

Then tell the designer where the run stands and what it will do next, in one or two sentences. On a
resume, lead with the open gate if there is one — that is the thing they are holding.

## Step 1b: The Design Session

If `DESIGN.md` does not exist, the game's look has not been signed off, and no chunk may be built
yet. Run the design session now, in this thread with the designer, per
`${CLAUDE_SKILL_DIR}/../bs-shared/ingest/design-session.md`: five directions as throwaway mocks
in one gallery, the designer mixes, matches and iterates, the chosen design passes the contrast
and colorblind checks, and the designer signs it off. It is one piece of work, on the
`design-session` branch, and this session lands it after sign-off (`state-machine.md` "Branches
and Landing"). The mocks, checks and sign-off writes are dispatched; the
conversation and the sign-off happen here. If the designer is not here to sign off, the session
stays open: write `RUN.md`'s `Open Gate:` as `design-session — sign off the game's design`, and
stop with `Stop Reason: gate-open`. When `DESIGN.md` exists, go on.

## Step 2: Confirm the Run

Before the first dispatch, say what the run will do and get a yes: how many chunks remain, that you
will build them in order (independent chunks side by side when the checks allow it), and that you will stop only at the planned checkpoints, where the
designer plays the game and reviews the decisions taken since the last one, or when every chunk
left needs a rules question answered. Name the checkpoints the sketch places (the chunks whose
`Milestone:` is not `none` — `state-machine.md`'s human-gate list). This is one short exchange, not a menu of options, and it
happens once per run — a resumed run that already has a yes does not re-ask; it reports and
continues.

If the designer wants a single chunk instead of a run, the run is that one chunk: skip the
confirmation, and build the chunk they named (or, if they named none, the one Step 3 derives)
alone, never in a parallel batch. Stop when it closes, or when it parks on a question, rather
than going on to another chunk (`Stop Reason: designer-stopped`, since they asked for one). It is
still dispatched, never built here: every chunk runs in its own fresh subagent (`routing.md` "When
to Delegate and When to Write Directly").

## Step 3: The Chunk Loop

Loop until there is nothing left to build or a stop condition fires
(`orchestrate/run-state.md` "Stop Conditions"). Each pass:

1. **Derive the target chunk** with `npx --no-install boardsmith-pipeline next-chunk`: the first chunk in `SKETCH.md`
   that is not verified, is not parked in `RUN.md`'s `Open Gate:`, and has everything it depends on
   verified. With nothing parked that is the first entry whose derived status is neither
   `verified` nor `verified (user-waived)`, exactly as `bs-build-chunk` Step 1 routes. A non-zero
   exit means every remaining chunk waits on the designer: stop on `gate-open` (Step 5) and put the
   open gates to them. Chunk status comes from `SKETCH.md`, never from `RUN.md`'s journal
   (`orchestrate/run-state.md` "The One Authority Rule"); `Open Gate:` only says which chunks wait.
2. **Pick the pipeline** for it:
   - the sketch's bot-opponent chunk → `bs-build-bot` (see Step 6);
   - anything else, including the mandated final-acceptance chunk → `bs-build-chunk`, which routes
     ceremony and final-acceptance itself (`build-chunk.md` Steps 1-2). This skill never routes
     steps within a chunk.
3. **Look for chunks that can be built beside it.** Take the target plus the next chunks
   `next-chunk` lists as buildable, in its order, that have citations and a `- Depends on:` line, and run
   `npx --no-install boardsmith-pipeline parallel-check <target> <next> [...]`, dropping the last chunk until it passes
   or only the target is left. A pass means the batch is independent in the sketch's dependency
   graph and shares no rulebook section; build it as `orchestrate/chunk-dispatch.md` "Parallel
   Dispatch" says, each chunk in its own worktree, every chunk in one message. Anything else is
   built alone in the main checkout. The check decides, never a judgement call made here.
4. **Branch, record, then dispatch.** A chunk built in the main checkout is one piece of work, on
   its own `chunk-<slug>` branch, and a parallel batch is one on its `batch-<slug>` branch: unless
   that branch is already checked out, make it from `main` first (`state-machine.md` "Branches and
   Landing"). Directly refresh the lock, append the `### Dispatch N` entry to each chunk's own
   `design/run-log/<slug>.md` with its role, agent type and `Outcome: pending`
   (`orchestrate/run-state.md` "Writing It"), together with anything the last return left to
   record, and commit as `chunk-<slug>/record-dispatch`. In a parallel batch, commit the lock in
   the main checkout before creating the worktrees, then write and commit each chunk's run log
   entry in its own worktree (`orchestrate/chunk-dispatch.md` "How a Parallel Batch Runs"). Then
   dispatch one fresh subagent per chunk, as the agent
   `npx --no-install boardsmith-pipeline agent judgement` names, per
   `${CLAUDE_SKILL_DIR}/../bs-shared/orchestrate/chunk-dispatch.md` — its seven-field brief, its
   no-designer rule, and its return shape.
5. **Consume each return by field name.** For a `closed` return, Step 4's
   `npx boardsmith verify --check --chunk <slug>` runs first, before anything is written. Route on
   `outcome` per Step 4, filling that entry's `Outcome`/`Detail` directly and committing as
   `chunk-<slug>/record-<what>` (together with any gate or next-dispatch writes that fall at the
   same point). A chunk built in
   its own worktree reaches the main checkout only through `npx --no-install boardsmith-pipeline chunk-merge <slug>`, one
   merge at a time, once it has closed (`orchestrate/chunk-dispatch.md` "How a Parallel Batch
   Runs" step 5); when that merge records cross-chunk references, the audit's cross-chunk lens runs
   before anything else. A refused merge is fixed on the chunk's branch.

Between chunks, say one plain sentence about what the designer can now see in their game — or
nothing, if there is nothing visible yet. Do not announce each dispatch.

## Step 4: Routing a Return

- **`closed`**: first run `npx boardsmith verify --check --chunk <slug>` (with `--project` set to
  the chunk's worktree when it was built in one), before any write, the run log included: a chunk
  built in the main checkout shares its tree with the run log, so a write first would leave the
  tree dirty and the check would refuse every closed chunk. It exits zero only when the chunk's
  last commit, on a clean tree, passed `boardsmith verify --chunk <slug>` (`state-machine.md` "Git
  Protocol"), which is enough to accept the chunk as closed and merge it. When it says the result was
  not made for this chunk, an interrupted close left the landing's result there: run
  `npx boardsmith verify --chunk <slug>`, then the check again. Any other non-zero exit means the claim of done is not backed by a run: treat the chunk as unfinished,
  never as closed: its dispatch failed at `judgement`, the top role. Record it `failed`. On its
  first failure there, re-dispatch the chunk once at `judgement` with the check's message in the
  brief (`Retry of:` naming the failed dispatch); on a second, stop and put it to the designer
  with the check's message, and re-dispatch only with their answer in the brief and
  `Designer answer:` in the re-dispatch's run log entry, in a form `routing.md` "The Run Log" lists
  (`orchestrate/chunk-dispatch.md` "The Return Shape"). Then run `npx --no-install boardsmith-pipeline chunk-check <slug>` (with `--project` set to the chunk's
  worktree when it was built in one, then `npx --no-install boardsmith-pipeline chunk-merge <slug>` from the main checkout). A non-zero exit that names the
  sign-off means the chunk's verified status is not backed by the designer (or by a waiver naming
  it): treat the chunk as still at its playtest gate, never as closed. For a chunk built in the
  main checkout, then run the landing's checks on its branch, `npx boardsmith mutate --base main &&
  npx boardsmith verify` (`state-machine.md` "Branches and Landing"), still before any write: a
  check that would refuse the landing then fails here, while the
  dispatch can still be recorded `failed` and retried at `judgement` as above, with the check's
  output in the brief. A chunk recorded `closed` is never retried. Otherwise relay the
  subagent's `designerSummary`, fill its run log entry directly, record any `assetsRequested` and
  `filings`, and commit as `chunk-<slug>/record-close`. For a chunk built in the main checkout,
  land the chunk on `main` (`state-machine.md` "Branches and Landing"); a chunk of a batch lands
  with its batch. Then continue the loop.
  No re-invocation prompt, no handoff: continuing is the default.
- **`gate` with `kind: rules-adjudication`** — park the chunk: write its pending question directly
  to `QUESTIONS.md` if the subagent has not, add `<slug> — <the question, in the designer's terms>`
  to `RUN.md`'s `Open Gate:`, commit as `chunk-<slug>/record-gate`, and for a chunk built in the
  main checkout land it as it stands (`state-machine.md` "Branches and Landing", "A piece that
  waits on the designer"); then continue the loop with the next chunk `next-chunk` names. If the
  designer is here, put the question to them now, in the same message as whatever else the run is
  doing, and when they answer, write their answer to `QUESTIONS.md` and the ruling to `RULINGS.md`,
  clear the chunk from `Open Gate:`, commit as `chunk-<slug>/record-gate`, and re-dispatch it with
  the answer in its digest. The run stops on it only when `next-chunk` finds nothing else
  to build.
- **`gate`, any other kind** — conduct the gate yourself, here, in the main thread. Relay the
  `payload` **verbatim** — a `playtest` gate's decision review and numbered script, a triage's
  options — because that text was composed by the step that owns its format
  (`build/playtest.md`). Put any parked chunks' questions in the same message, so the designer
  answers everything at once. Write each question directly to `QUESTIONS.md` before the designer
  sees it; once they answer, write their answer to `QUESTIONS.md`, write the `RULINGS.md` or
  `DECISIONS.md` entry it earns, clear `RUN.md`'s `Open Gate:`, and commit as
  `chunk-<slug>/record-gate` (`orchestrate/questions.md` "The Two Non-Negotiables"). The answer is
  the designer's, given in this
  conversation; if the designer is not here to give it, the gate stays open (see "Who Answers a
  Gate"). A `playtest` gate's sign-off is recorded with `npx --no-install boardsmith-pipeline chunk-signoff`, and a waiver
  with `npx --no-install boardsmith-pipeline chunk-waiver`, only from what the designer said. First, with the gate record
  committed, run `npx boardsmith verify --chunk <slug>` (`state-machine.md` "Git Protocol") in the
  chunk's checkout: `chunk-signoff` refuses a commit with no passing `verify --chunk <slug>`
  result. Then **re-dispatch the same chunk** with
  the answers in its digest — the work never happens in this thread
  (`orchestrate/chunk-dispatch.md` "After the Return").
- **`filing`** — handle it per `${CLAUDE_SKILL_DIR}/../bs-shared/orchestrate/filings.md`: confirm,
  then post to `Shufflewick/BoardSmith` with `gh`, or show the designer the issue to post when `gh`
  cannot. If the filing blocked the chunk, ask whether to skip to the next independent chunk or stop;
  if it was worked around, continue.
- **`stuck`** — stop the run. Tell the designer what the game cannot do yet and what would unblock
  it, in their terms, and write `Stop Reason: stuck`. Never retry a stuck chunk a third time, and
  never route around it by marking it verified.

## Step 5: Stopping

Stop for exactly the three reasons `orchestrate/run-state.md` "Stop Conditions" lists — the designer
said stop, a gate is unanswered, or a dispatch is stuck — and never because the run is long or
context "feels" full (`orchestrate/run-state.md` "No Context Stop"). Before stopping, fill any
run log entry the last return left `pending`, write `RUN.md`'s `Run Status:`/`Stop Reason:` last,
after everything else has landed, commit, and print the one command that resumes it: `bs-build-game`.

## Step 6: The bot Opponent, Then Final Acceptance

The run is not finished when the last rules chunk closes.

**The animation chunk.** The sketch's animation chunk (`Milestone: animation`,
`ingest/sketch-derivation.md` Section 3) comes after scoring and before the bot and final
acceptance, and runs through `bs-build-chunk` like any other; its playtest is where the designer
compares motion variants live (`build/playtest.md` "The Animation Playtest"). If the sketch has no
animation chunk, insert one ahead of the bot chunk (or final acceptance) the same way as a missing
bot chunk below, without asking: it is a mandated chunk.

**The bot opponent.** When the sketch's bot-opponent chunk comes up, dispatch it against
`${CLAUDE_SKILL_DIR}/../bs-build-bot/SKILL.md` instead of the chunk pipeline (same brief, same return
shape). It belongs late — after game-end/scoring is verified, since an opponent needs real terminal
states to evaluate against. If the sketch has **no** bot-opponent chunk and the game is a table
(not a persistent world) of more than one seat, insert one before final acceptance without asking:
a player must be able to play it against the computer, and the game's `bot` in `rules.game` is what
plays those seats (`node_modules/@boardsmith/engine/docs/bots.md`). A solo game (`players: { max: 1 }` in
`rules.game`) needs no bot-opponent chunk: its one seat is the player's. Dispatch the
`judgement` role's agent (`npx --no-install boardsmith-pipeline agent judgement`) against
`${CLAUDE_SKILL_DIR}/../bs-insert-chunk/SKILL.md`, on the `insert-chunk-<slug>` branch made from
`main` first (`state-machine.md` "Branches and Landing"), with the bot chunk's slug as the work package
and a `### Dispatch N` entry (`Work: insert-chunk`) in that chunk's run log, to insert it ahead of final acceptance (which
re-validates dependency order and bumps the sketch version — never edit the ordered chunk list by
hand), then close its run log entry, commit, land the `insert-chunk-<slug>` branch on `main`, and
continue the loop. A persistent world has no bots: it needs no bot-opponent chunk, and
one its sketch carries is a sketch error to remove the same way, since a world cannot have a
`bot`. A real-time game (`boardsmith.json` `backend` is `"realtime"`) gets no bot-opponent chunk either
(`realtime.md` "Bot"), and one its sketch carries is removed the same way.

**Final acceptance.** The sketch's mandated final-acceptance chunk is the run's last chunk and runs
through `bs-build-chunk` like any other — its own routing dispatches the coverage check and design-QA
pass and then the human playtest of the finished game (`build-chunk.md` Step 1 "Final-acceptance
chunk target"). When it closes, set `Run Status: complete` and tell the designer their game is
finished, what it does, and anything still outstanding — open questions, asset debts, filings — in
one short list. That is the run's terminus; there is no next command to print.
