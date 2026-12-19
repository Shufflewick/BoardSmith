---
name: bs-build-game
description: Build a whole BoardSmith game from its approved sketch — orchestrates chunks in fresh subagents (independent ones side by side when the checks allow), handles every question and playtest itself, files BoardSmith bugs upstream, and resumes cleanly after a /clear or crash. Use to run or resume a full build.
---

# `/bs-build-game` — Build the Whole Game

Cite `${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md`,
`${CLAUDE_SKILL_DIR}/../bs-shared/reporting.md`, and the `orchestrate/` reference files rather than
restating their rules — if you are extending this skill, link to the relevant section instead of
copying rule text. This file is a lean **run loop**: it checks the project, resolves run state,
dispatches each chunk into a fresh subagent of the `judgement` role (independent chunks side by side when `parallel-check` allows), conducts every human gate itself, and stops
only when it must. It does not explain the chunk pipeline, the status enum, or the session lock
inline — `/bs-build-chunk` and `state-machine.md` own those.

Run to start or resume a full build. `/bs-build-chunk` remains the single-chunk entry point (and is
exactly what this skill dispatches); this skill is the whole-game one.

## What This Skill Is For

Building a game is a long sequence of chunks, and the thing that used to end a session was context,
not progress: a chunk or two of real work filled the window, the designer was told to `/clear`, and
the next session started over — re-reading state, and too often re-asking questions they had already
answered. This skill moves that work off the designer's session.
Each chunk is built by a **fresh subagent** that burns its own context window and returns a short
report (`orchestrate/chunk-dispatch.md`). The orchestrator keeps only the conversation: the
questions, the playtests, the decisions, and the run's own journal. So a whole game can be built in
one sitting, and a `/clear` or a crash costs a re-invocation and nothing else.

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
In the designer's session nothing is written by hand: `${CLAUDE_SKILL_DIR}/../bs-shared/routing.md`
"The Designer's Session Writes No File".

Each chunk is dispatched as the `judgement` role's agent (`orchestrate/chunk-dispatch.md`). No
review step starts until the chunk's fast checks (its tests and typecheck, `state-machine.md` "Git
Protocol") have passed for the commit under review, in any chunk the run dispatches and for the
cross-chunk lens the run itself sends after a merge: each runs `npx boardsmith verify --chunk
<slug>` and then `npx --no-install boardsmith-pipeline review-gate <slug>`, which refuses, saying to run `boardsmith
verify --chunk <slug>`, without a passing result for the current commit. The full checks run once,
at publish, not per chunk. A chunk that
returns `closed` but fails its check has failed at `judgement`, the top role: it is re-dispatched
once at `judgement` with the check's message, and a second failure goes to the designer (Step 4).

## Context-Economics Hard Rule

**The orchestrator never reads rulebook slices, BoardSmith docs, generated code, or a chunk's
`CHUNK.md` body.** It reads exactly: `SKETCH.md`, `RUN.md`, `QUESTIONS.md`, `FILINGS.md`, the
`Status:`/Step-Checklist lines of the chunk it is routing, and the verbatim gate payload a subagent
hands back. Everything else comes from a structured return
(`orchestrate/chunk-dispatch.md` "The Return Shape").

This is the rule the whole shape rests on. The moment the orchestrator starts reading slices or code
"to check the subagent's work," its context fills at the same rate a single session's did and the run
loses the lean thread it exists to keep. If the work needs checking, that is what the pipeline's own
adversarial audit steps are for — dispatch, don't re-read.

## Every Write Is a Record

This session is the designer's, and writes no file (`routing.md` "The Designer's Session Writes No
File"). Wherever this file, or a reference it follows here, says the run writes, creates, fills,
sets, appends, records or clears something (`orchestrate/`, `ingest/design-session.md`, the
playtest gate's records in `build/playtest.md`, the cross-chunk lens's records in
`build/audit.md`, and `state-machine.md`'s conversions, repairs and lock), a `record` dispatch
makes that write, as `routing.md` says: bookkeeping (a run log, `RUN.md`, `QUESTIONS.md`,
`FILINGS.md`, the lock) as the `mechanical` role's agent, and a record carrying the rules or a
decision (`RULINGS.md`, `DECISIONS.md`, `DESIGN.md`, the sketch beyond its lock) as the
`judgement` role's agent. Writes that fall at one point go in one record, which runs in the
checkout they belong in: a chunk's own worktree for its run log and its gate answers. In the main
checkout it commits on the branch of the piece of work it belongs to, or of the piece the run does
next, which this session makes first (`state-machine.md` "Branches and Landing"); `RUN.md`'s
creation at Step 1 is the first record of the design session or of the first chunk.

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
(`build/playtest.md` "The Verified Gate"). Code holds this line: `boardsmith-pipeline chunk-signoff` is the
only writer of a verified status, and `boardsmith-pipeline chunk-check` refuses one it did not produce.

A project whose chunks were verified before those gates existed is refused until the designer
records the one-time `boardsmith-pipeline chunk-gate-transition --by "<designer>"` (`build/playtest.md`
"Chunks Verified Before the Gates"). That is the designer's statement about their own chunks, so it
is a gate like any other: put it to the designer, and never run it under the run's own name.

## Step 0: Entry — Layout, Ingest Synthesis, Consistency, Lock

Before anything in this step or the next records or commits, if `main` is checked out, make the
branch of the piece of work the run does next (`state-machine.md` "Branches and Landing"):
`design-session` when `DESIGN.md` does not exist, otherwise `chunk-<slug>` for the chunk
`npx --no-install boardsmith-pipeline next-chunk` names, or, when it names none, the first chunk `RUN.md`'s
`Open Gate:` names. Step 3 renames it `batch-<slug>` (`git branch -m`) when that chunk is built in
a batch.

Then the checks, identical to `/bs-build-chunk` Step 0, which owns them — run them, do not re-derive them:

```bash
npx --no-install boardsmith-pipeline doctor
npx --no-install boardsmith-pipeline ingest-check
```

`doctor` is the layout gate: on a non-zero exit run `npx --no-install boardsmith-pipeline doctor --fix` (it moves design
artifacts under `design/` with `git mv` and deletes nothing) and continue; never proceed against a
project that failed it. `ingest-check` repairs `rulebook/` synthesis when needed: on a non-zero exit
re-read `rulebook/INDEX.md`, re-run it, and only then continue. A slice it reports as not naming its
document is not repaired; handle it as `/bs-build-chunk` Step 0 says before continuing. Then convert any state written before the design session
(`${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md` "Upgrading State Written Before the Design
Session") and run the consistency check in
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
handoff `/bs-create-game` uses — read the sibling instructions, never re-dispatch them as a separate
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
`design-session` branch, and its sign-off record lands it (`state-machine.md` "Branches and
Landing"). The mocks and the checks are dispatched; the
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
still dispatched, never built here: this session writes no file.

## Step 3: The Chunk Loop

Loop until there is nothing left to build or a stop condition fires
(`orchestrate/run-state.md` "Stop Conditions"). Each pass:

1. **Derive the target chunk** with `npx --no-install boardsmith-pipeline next-chunk`: the first chunk in `SKETCH.md`
   that is not verified, is not parked in `RUN.md`'s `Open Gate:`, and has everything it depends on
   verified. With nothing parked that is the first entry whose derived status is neither
   `verified` nor `verified (user-waived)`, exactly as `/bs-build-chunk` Step 2 routes. A non-zero
   exit means every remaining chunk waits on the designer: stop on `gate-open` (Step 5) and put the
   open gates to them. Chunk status comes from `SKETCH.md`, never from `RUN.md`'s journal
   (`orchestrate/run-state.md` "The One Authority Rule"); `Open Gate:` only says which chunks wait.
2. **Pick the pipeline** for it:
   - the sketch's bot-opponent chunk → `bs-build-bot` (see Step 6);
   - anything else, including the mandated final-acceptance chunk → `bs-build-chunk`, which routes
     ceremony and final-acceptance itself (`build-chunk.md` Steps 2-3). This skill never routes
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
   Landing"). One `record dispatch` (`Work: record dispatch`), as the
   `mechanical` role's agent, refreshes the lock and appends the `### Dispatch N` entry to each
   chunk's own `design/run-log/<slug>.md` with its role, agent type and `Outcome: pending`
   (`orchestrate/run-state.md` "Writing It"), together with anything the last return left to
   record. A parallel batch needs a record per checkout instead, in the order
   `orchestrate/chunk-dispatch.md` "How a Parallel Batch Runs" gives: the lock in the main
   checkout before the worktrees exist, then each chunk's entry in its own worktree. Once they
   return, dispatch one fresh subagent per chunk, as the agent
   `npx --no-install boardsmith-pipeline agent judgement` names, per
   `${CLAUDE_SKILL_DIR}/../bs-shared/orchestrate/chunk-dispatch.md` — its seven-field brief, its
   no-designer rule, and its return shape.
5. **Consume each return by field name.** For a `closed` return, run Step 4's
   `npx boardsmith verify --check --chunk <slug>` first, before writing anything: a chunk built in the main
   checkout shares its tree with the run log, so filling the log first would leave the tree dirty
   and the check would refuse every closed chunk. Then route on `outcome` per Step 4; the next
   record (the gate's, or the next `record dispatch`) fills that entry's `Outcome`/`Detail` (a
   refused check is recorded as not closed). A chunk built in its own worktree reaches the main checkout only through
   `npx --no-install boardsmith-pipeline chunk-merge <slug>`, one merge at a time, once it has closed; when that merge
   records cross-chunk references, the audit's cross-chunk lens runs before anything else. When
   this chunk and one merged while it was built both edited a source file, the merge itself
   vouches for the combined file: it re-runs both chunks' own checks (their tests, `chunk-check`,
   `claim-quote-check`) on the combined tree and records the file in `design/MERGE-SIGNOFFS.md`
   naming both chunks and the merge. A source file whose provisional ledger citations the merge
   renumbered is vouched for the same way, and so is an edit to only `test.include` or
   `test.exclude` in `vite.config.ts` since a verified chunk signed it off, when both are plain
   lists of strings. That needs no designer sign-off. If one of those checks
   fails, the merge is refused naming the check and the chunk; fix it on the chunk's branch.

Between chunks, say one plain sentence about what the designer can now see in their game — or
nothing, if there is nothing visible yet. Do not announce each dispatch.

## Step 4: Routing a Return

- **`closed`**: first run `npx boardsmith verify --check --chunk <slug>` (with `--project` set to
  the chunk's worktree when it was built in one), before any write (Step 3 item 5). It exits zero
  only when the chunk's last commit, on a clean tree, passed the chunk's fast checks,
  `boardsmith verify --chunk <slug>` (`state-machine.md` "Git Protocol"). That result is enough to
  accept the chunk as closed and merge it; a full result, such as one from `--base HEAD`, is
  refused. A non-zero exit means the claim of done is not backed by a run: treat the chunk as unfinished,
  never as closed: its dispatch failed at `judgement`, the top role. Record it `failed`. On its
  first failure there, re-dispatch the chunk once at `judgement` with the check's message in the
  brief (`Retry of:` naming the failed dispatch); on a second, stop and put it to the designer
  with the check's message, and re-dispatch only with their answer in the brief and
  `Designer answer:` in the re-dispatch's run log entry (`orchestrate/chunk-dispatch.md`
  "The Return Shape", `routing.md`). Then run `npx --no-install boardsmith-pipeline chunk-check <slug>` (with `--project` set to the chunk's
  worktree when it was built in one, then `npx --no-install boardsmith-pipeline chunk-merge <slug>` from the main checkout). A non-zero exit that names the
  sign-off means the chunk's verified status is not backed by the designer (or by a waiver naming
  it): treat the chunk as still at its playtest gate, never as closed. Otherwise relay the
  subagent's `designerSummary`, and dispatch the record that fills its run log entry and records
  any `assetsRequested` and `filings`. For a chunk built in the main checkout, that record lands
  the chunk on `main` (`state-machine.md` "Branches and Landing"); a chunk of a batch lands with
  its batch. Then continue the loop.
  No re-invocation prompt, no handoff: continuing is the default.
- **`gate` with `kind: rules-adjudication`** — park the chunk: a `record gate` dispatch, as the
  `mechanical` role's agent, writes its pending question to `QUESTIONS.md` if the subagent has
  not and adds `<slug> — <the question, in the designer's terms>` to `RUN.md`'s `Open Gate:`, and
  for a chunk built in the main checkout lands it as it stands (`state-machine.md` "Branches and
  Landing", "A piece that waits on the designer"); then continue the loop with the next chunk
  `next-chunk` names. If the designer is here, put the
  question to them now, in the same message as whatever else the run is doing, and when they
  answer, a `record gate` dispatch as the `judgement` role's agent writes their answer and the
  ruling and clears the chunk from `Open Gate:`; then re-dispatch it with the answer in its
  digest. The run stops on it only when `next-chunk` finds nothing else
  to build.
- **`gate`, any other kind** — conduct the gate yourself, here, in the main thread. Relay the
  `payload` **verbatim** — a `playtest` gate's decision review and numbered script, a triage's
  options — because that text was composed by the step that owns its format
  (`build/playtest.md`). Put any parked chunks' questions in the same message, so the designer
  answers everything at once. A `record gate` dispatch, as the `mechanical` role's agent, writes
  each question to `QUESTIONS.md` before the designer sees it; once they answer, a `record gate`
  dispatch as the `judgement` role's agent writes their answer, then the `RULINGS.md` or
  `DECISIONS.md` entry it earns, then clears `RUN.md`'s `Open Gate:`
  (`orchestrate/questions.md` "The Two Non-Negotiables"). The answer is the designer's, given in this
  conversation; if the designer is not here to give it, the gate stays open (see "Who Answers a
  Gate"). A `playtest` gate's sign-off is recorded with `boardsmith-pipeline chunk-signoff`, and a waiver
  with `boardsmith-pipeline chunk-waiver`, only from what the designer said. First, with the record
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
context "feels" full (`orchestrate/run-state.md` "No Context Stop"). The stopping record fills any
run log entry the last return left `pending`, and writes `RUN.md`'s `Run Status:`/`Stop Reason:` last,
after everything else has landed, and print the one command that resumes it: `/bs-build-game`.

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
plays those seats (`node_modules/boardsmith/docs/bots.md`). A solo game (`players: { max: 1 }` in
`rules.game`) needs no bot-opponent chunk: its one seat is the player's. Dispatch the
`judgement` role's agent (`npx --no-install boardsmith-pipeline agent judgement`) against
`${CLAUDE_SKILL_DIR}/../bs-insert-chunk/SKILL.md`, on the `insert-chunk-<slug>` branch made from
`main` first (`state-machine.md` "Branches and Landing"), with the bot chunk's slug as the work package
and a `### Dispatch N` entry (`Work: insert-chunk`) in that chunk's run log, to insert it ahead of final acceptance (which
re-validates dependency order and bumps the sketch version — never edit the ordered chunk list by
hand), then continue the loop. A persistent world has no bots: it needs no bot-opponent chunk, and
one its sketch carries is a sketch error to remove the same way, since a world cannot have a
`bot`. A real-time game (`boardsmith.json` `backend` is `"realtime"`) has no bot either
(`realtime.md` "Bot"): it needs no bot-opponent chunk, and one its sketch carries is removed the
same way.

**Final acceptance.** The sketch's mandated final-acceptance chunk is the run's last chunk and runs
through `bs-build-chunk` like any other — its own routing dispatches the coverage check and design-QA
pass and then the human playtest of the finished game (`build-chunk.md` Step 2 "Final-acceptance
chunk target"). When it closes, set `Run Status: complete` and tell the designer their game is
finished, what it does, and anything still outstanding — open questions, asset debts, filings — in
one short list. That is the run's terminus; there is no next command to print.

## Reference Files

This skill delegates its heavyweight prose to:

- `${CLAUDE_SKILL_DIR}/../bs-shared/orchestrate/chunk-dispatch.md` — the per-chunk subagent contract:
  dispatch mechanics, the seven-field brief, the return shape
- `${CLAUDE_SKILL_DIR}/../bs-shared/orchestrate/run-state.md` — `RUN.md`, the resume algorithm, the
  stop conditions, why there is no context stop
- `${CLAUDE_SKILL_DIR}/../bs-shared/orchestrate/questions.md` — the answer cache: ask once, record
  always, and the answered-questions digest every dispatch carries
- `${CLAUDE_SKILL_DIR}/../bs-shared/orchestrate/filings.md` — BoardSmith bug/feature reporting via
  `gh` to `Shufflewick/BoardSmith`, and the designer-posts fallback

And to the shared reference files that ship with every `bs-` skill:

- `${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md` — status enum, consistency check, session lock,
  write order, authority, session handoff seams, git protocol
- `${CLAUDE_SKILL_DIR}/../bs-shared/reporting.md` — how everything above is said to the designer
- `${CLAUDE_SKILL_DIR}/../bs-shared/routing.md`: the roles, which agent each is dispatched
  as, no review before verify, and what happens when a step fails
- `${CLAUDE_SKILL_DIR}/../bs-shared/templates/RUN.template.md` — the run journal this skill creates
- `${CLAUDE_SKILL_DIR}/../bs-shared/templates/QUESTIONS.template.md` — the answer cache this skill
  fills
- `${CLAUDE_SKILL_DIR}/../bs-shared/templates/FILINGS.template.md` — the filings ledger this skill
  reports from

The pipelines it dispatches: `${CLAUDE_SKILL_DIR}/../bs-build-chunk/SKILL.md`,
`${CLAUDE_SKILL_DIR}/../bs-build-bot/SKILL.md`, `${CLAUDE_SKILL_DIR}/../bs-insert-chunk/SKILL.md`.

**Installed location:** this file installs as `.claude/skills/bs-build-game/SKILL.md`. The shared
`orchestrate/`, `templates/`, `state-machine.md`, and `reporting.md` referenced above install under
the `bs-shared/` namespace root alongside `bs-build-game/` — one directory up from this file then
into `bs-shared/`. `${CLAUDE_SKILL_DIR}` is Claude Code's built-in substitution for "the directory
containing THIS skill file," resolved to an absolute path before the model ever sees the content, so
`${CLAUDE_SKILL_DIR}/../bs-shared/orchestrate/...` resolves whether this skill is installed at the
project (`.claude/skills/`) or personal (`~/.claude/skills/`) level. The installer phase
(`src/cli/commands/install-claude-command.ts`) MUST preserve this layout — `orchestrate/` under the
`bs-shared/` root beside every `bs-*` skill directory — or update this paragraph.
