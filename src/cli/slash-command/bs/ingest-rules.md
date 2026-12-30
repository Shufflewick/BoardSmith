---
name: bs-ingest-rules
description: Ingest a board game rulebook (or run a structured interview if none exists) and produce the initial sketch/chunk plan for a new BoardSmith game. Use when starting a new game project from a rulebook or from scratch.
---

# `bs-ingest-rules` — Start the Project

This file routes each step to the reference file that holds its detail and has the durable
artifacts written from what subagents return. The status enum, the consistency check, the session
lock and template structure live in `${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md`; cite
them, do not restate them.

Run once per game. Re-running on an existing project is destructive to sketch state and requires
explicit confirmation (see Step 0 below).

## How to Talk to the Designer

Everything the designer reads — step narration, questions, confirmations, the sketch presentation
— follows `${CLAUDE_SKILL_DIR}/../bs-shared/reporting.md`. In short: lead with what they need to
do, or say plainly that there's nothing; describe the game in their own terms, not this pipeline's;
keep internal ids, step names, file paths, and ledger counts out of the body; never narrate
bookkeeping. An ordinary step completion is one to three sentences.

## Model Routing

Which role does each piece of work, when review may start, and what happens when a step fails:
`${CLAUDE_SKILL_DIR}/../bs-shared/routing.md`, the one authority.
When the designer's session writes directly and when it delegates: `${CLAUDE_SKILL_DIR}/../bs-shared/routing.md`
"When to Delegate and When to Write Directly".
In Step 0's cases 3 and 4, on entry, run `npx --no-install boardsmith-pipeline agents-check` before this skill dispatches anything,
and stop if it refuses (`${CLAUDE_SKILL_DIR}/../bs-shared/routing.md` "Before the First Dispatch").
In cases 1 and 2, Step 1 runs it right after `npm install`: before that, BoardSmith is not installed there.

Its dispatches use the work package `ingest-rules`: reading and transcribing the rulebook is
`judgement` work, and a bulk edit across the slices is `mechanical`. Each one is recorded directly
by this session before it is launched as a
`### Dispatch N` entry in `design/run-log/ingest-rules.md`, created from
`${CLAUDE_SKILL_DIR}/../bs-shared/templates/RUN-LOG.template.md`, and `npx --no-install boardsmith-pipeline ledger-check`
checks that log exactly as it checks a chunk's.

## Invocation

```
bs-ingest-rules [path-to-rulebook]
```

The path is optional. When given, treat it as `{rulebookPath}` for the whole session and **skip
the "do you have a written rulebook?" question in Step 2** — the designer has already answered it.

Resolve it to an **absolute** path immediately, before Step 1 runs, expanding a leading `~`.
Step 1 does `cd <name>` into the newly created project, so a relative path captured before that
`cd` is wrong afterward.

**If a path was supplied but does not exist or cannot be read, STOP and say so, naming the path.**
Do not fall through to the structured interview: a designer who supplied a path has a rulebook.

## Context-Economics Hard Rule

**The orchestrator never reads the rulebook or re-reads whole slice files, at any size and at any
step.** Every fact it needs about a slice comes from the structured summary the subagent returns
(`citedTerms[]`, `componentMentions[]`, `visualEvidence[]`, `variants[]`), and `rulebook/INDEX.md`
is built from those returns alone. The most tempting mistake is to "double-check by re-reading the
slice" after a subagent returns. If a specific line in a returned summary looks wrong, or the
designer corrects a line, read or fix the cited lines yourself; for anything broader, ask the
designer or dispatch a follow-up subagent of the `judgement` role (`routing.md`). Never re-read
whole sources or whole slices.

## Where Everything This Skill Writes Goes

Every artifact this skill produces — `BRIEF.md`, `SKETCH.md`, `ASSETS.md`, `DECISIONS.md`,
`RULINGS.md`, `rulebook/` and its slices, `chunks/<slug>/CHUNK.md` — is written under the new
project's **`design/`** directory, which `boardsmith init` creates. Every path named in this file
is written relative to `design/` (see `${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md` "Project
Layout"): `rulebook/02-setup.md` is on disk at `design/rulebook/02-setup.md`. Prepend `design/`
whenever you Write or Read one directly. The `boardsmith` commands resolve these paths themselves;
your own file writes must not.

Throwaway scripts (a probe, a conversion one-off) go in `.boardsmith/scratch/`, which is
gitignored. Never the project root. A script or capture a later step will cite as evidence goes in
the committed `chunks/<slug>/evidence/` instead (`state-machine.md` "Project Layout").

This skill does not run the `npx --no-install boardsmith-pipeline doctor` layout gate the other `bs-` skills open with;
`init` produces the current layout. If you are resuming into a project that predates `design/`
(case 3 or 4 below), run `npx --no-install boardsmith-pipeline doctor --fix` first.

## Step 0: State Detection

On entry, before any other work, run the consistency check described in `${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md`
("Consistency Check"). Then determine which of four cases applies (use `ls <file>` direct
checks in the current directory, never `**/glob` patterns that search subfolders):

1. **Empty / fresh directory** — no `design/` and no `PROJECT.md`. The current directory is the
   **parent** the game project will be created under. Proceed straight to Step 1, which scaffolds
   `<name>/`; every subsequent step then runs from inside `<name>/`. **Exception:** when the
   current directory is the top folder of a git repository (a `.git` folder is present), ask the
   designer whether this repository is where the game lives. If it is, Step 1 scaffolds it in
   place with `init --into-existing` (see `${CLAUDE_SKILL_DIR}/../bs-shared/ingest/scaffold.md`)
   and every step runs from here.
2. **Interrupted scaffold** (`boardsmith.json` and `design/` present, with no `design/SKETCH.md`,
   `design/ASSETS.md` or `design/rulebook/NN-topic.md` slice) — a previous session stopped in Step 1, or before Step 2
   wrote anything. There is nothing to choose: run Step 1 from here, skipping `init` and the
   `cd <name>` line and keeping the `ingest-rules` branch and `origin` if they already exist. A
   primary document archived in `design/rulebook/source/` (`INDEX.md`'s `Source:` line names it) is
   `{rulebookPath}`.
3. **Interrupted ingest** (a slice or `design/ASSETS.md` present, but no
   `design/SKETCH.md`) — a previous ingest session stopped after transcription/interview started
   but before Step 7 wrote the sketch. This is NOT a fresh directory: running Step 1's `init` here
   would scaffold a nested `<name>/<name>/` project, and re-transcribing would orphan the
   already-confirmed slices. STOP and ask the user whether to **resume from the existing
   slices** (skip Steps 1-2, re-run Step 3 onward from the slices' accumulated INDEX/ASSETS
   content — re-dispatching narrow subagents only for anything missing) or **discard and
   restart**. Discard and restart keeps the archive: `design/rulebook/source/` and
   `design/rulebook/INDEX.md`, whose header records the primary document, its edition and any
   additional sources. A record, as the `mechanical` role's agent, deletes every other file in
   `design/rulebook/` (the slices and the visual survey), `design/ASSETS.md` and any
   `design/chunks/`, empties `INDEX.md`'s `## Slices` and `## Term → Slice` tables (headings
   kept), and commits; the pre-commit hook resets `## Open Rules Gaps`. On the interview path
   there is no `source/`, and the record deletes `INDEX.md` too: Step 2's record writes it again.
   When the designer supplies a replacement document, the record deletes `source/` and
   `INDEX.md` as well, and the session archives the new one with
   `npx --no-install boardsmith-pipeline ingest-archive <path>` (`ingest/scaffold.md` says which flags it takes). Then
   run `${CLAUDE_SKILL_DIR}/../bs-shared/ingest/scaffold.md` "Verification Sequence" from inside
   the project, skipping `init`, which already ran, and the `cd <name>` line, and continue at
   Step 2, with any archived rulebook as `{rulebookPath}`.
   Never proceed silently on either path.
4. **Existing bs- project** (`design/SKETCH.md` present) — this is a **re-run guard**:
   re-ingesting is destructive to sketch state (it would overwrite the ordered chunk list and
   rulebook slices). STOP and ask the user to explicitly confirm before proceeding. Do not treat
   re-run as a resume — resuming mid-sketch is `bs-build-chunk`'s job, not this skill's.

A folder with `PROJECT.md` and no `design/` matches none of these: it holds a project this skill
did not make. STOP and tell the designer to run the skill from the folder the new game should go
under; never scaffold inside it.

## Step 1: Scaffold + Verify

First choose the backend, before anything is scaffolded, transcribed or asked in the interview:
`${CLAUDE_SKILL_DIR}/../bs-shared/realtime.md` "Choosing the Backend" says how. A table game is
scaffolded by plain `init` (written with `@boardsmith/engine/stepped`); a real-time game adds `--realtime` to
the `init` line; `init` records it as `boardsmith.json` `backend`, which every
later step reads.

Read `${CLAUDE_SKILL_DIR}/../bs-shared/ingest/scaffold.md` and follow it in this session (it is not a dispatch) for the whole scaffold-and-verify sequence: deriving
the display and project names, running `boardsmith init`, verifying the empty skeleton compiles
(`npx boardsmith typecheck`) and serves, and killing any server this skill starts before returning. Chunk 1
must start from a known-good, verified-compiling baseline.

This step runs **before** transcription/interview because every artifact the later steps write
lives inside the game project, which does not exist until `init` creates `<name>/` (or scaffolds
the current repository, with `--into-existing`). Once the scaffold is verified, `cd <name>` (not
needed after `--into-existing`) and treat the project directory as the working directory for every
remaining step — nothing this skill produces is ever written to the parent directory.

Everything after the scaffold is one piece of work on the `ingest-rules` branch
(`${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md` "Branches and Landing"). A fresh `init`
commits the scaffold on `main`, so make the branch right after it: `git switch -c ingest-rules
main`. With `--into-existing`, make it before `init`, so the scaffold commit goes on it too; that
needs the repository's main branch to be `main`, with a commit on it, and if it is not, say so and
ask the designer how to go on before running anything. The landing pushes `main` to `origin`, which
a fresh repository does not have: ask the designer where the game's repository lives, then
`git remote add origin <url>` and `git push -u origin main` before the branch is made.

## Step 2: Route to Transcription or Interview Fallback

**If a rulebook path was supplied at invocation, skip this question** — `{rulebookPath}` is
already bound and Step 1 has already archived it. Go straight to the transcription path.

Otherwise ask whether the designer has a written rulebook (PDF/images/text).

- **Rulebook available** — dispatch fan-out subagents of the `judgement` role per `${CLAUDE_SKILL_DIR}/../bs-shared/ingest/transcription.md`.
- **No rulebook** (unpublished prototype, rules in the designer's head) — run the structured
  interview per `${CLAUDE_SKILL_DIR}/../bs-shared/ingest/interview-fallback.md`, which produces the identical `rulebook/` shape so
  every downstream step is unaffected by which path was taken.

Both paths produce `rulebook/NN-topic.md` slice files and return `citedTerms[]` /
`componentMentions[]` for Step 3's synthesis. The transcription subagents write their own slices;
on the interview path a `record interview slices` dispatch of the `judgement` role's agent writes
them from the designer's confirmed answers (`ingest/interview-fallback.md` "Output Re-Target").

## Step 3: Synthesis

> **STOP. Re-read this step from the file before doing anything in it.**
>
> Open `${CLAUDE_SKILL_DIR}/../bs-ingest-rules/SKILL.md` and re-read Step 3 in full, right now, as an actual file
> read. Do not proceed from memory.
>
> Step 2's per-section confirmation loop takes many turns. Measured: a session reaching Step 3 in
> one turn performs this step correctly; in 8- and 13-turn sessions it fails almost completely —
> `rulebook/INDEX.md` gets composed freehand with invented headings, and the delegation below is
> replaced by writing the file directly. That failure feels like already knowing what this step
> says, so re-read before the first action, not after.

Once transcription or interview output has landed, this step assembles the following artifacts
**from subagent-returned summaries only** (the Context-Economics Hard Rule above). Synthesis is a
large writing job (`routing.md` "When to Delegate and When to Write Directly"): dispatch the
`judgement` role's agent once, `Work: record synthesis`, handed the absolute path of this file and
this step, and every accumulated return verbatim (`slicePath`, `citedTerms[]`,
`componentMentions[]`, `visualEvidence[]`, `variants[]`, any returned edition, or on the interview
path the designer's own words). The agent writes the items below from that brief alone, commits,
and returns the paths it wrote, the commit, and the `variants[]` listing Step 7 needs.

`rulebook/INDEX.md` already exists: Step 1 created it, with the four provenance header lines
(`Edition:`, `Source:`, `Source hash:`, `Transcribed:`) and empty `## Open Rules Gaps`,
`## Slices`, and `## Term → Slice` sections. On the interview path, Step 2's record agent copied
it from `${CLAUDE_SKILL_DIR}/../bs-shared/templates/INDEX.template.md` (`interview-fallback.md`
"Output Re-Target"). The record agent's job is to fill those sections, not to create the file.

1. **Synthesis runs itself — you do not need to invoke it.** `init` installed a `pre-commit`
   hook that runs the project's `npx --no-install boardsmith-pipeline ingest-gaps` on the first commit after slices exist, which the
   record agent's commit is. Run it manually only if no commit will come before the approval
   gate:

   ```
   npx --no-install boardsmith-pipeline ingest-gaps
   ```

   It relabels presentation-only `Derived (p.N):` lines as `Visual (p.N):` and fills
   `## Open Rules Gaps` from the slices' `Named-but-undefined` lines. It reports only the lines it
   changed.

2. **Fill the two tables** — these do need judgment, which is why the record is `judgement` work:

   - `## Slices` — one row per slice: path, pages, one-line coverage.
   - `## Term → Slice` — one row per accumulated `citedTerms[]` pair, sorted.

   **Keep every heading exactly as Step 1 wrote it.** Do not rename, reword, reorder, or
   "improve" them, and do not rewrite the header lines — downstream tooling parses those exact
   strings.

3. **If `Edition:` reads `not stated in the rulebook` and the transcription subagent returned an
   actual edition**, update just that line with the returned value. Leave `Source:`,
   `Source hash:`, and `Transcribed:` untouched — those are the provenance record a later verify
   pass reads, and they describe the archive Step 1 made. The same goes for
   `## Additional Sources`, when Step 1 archived more than one document: it is machine-owned,
   written only by `npx --no-install boardsmith-pipeline ingest-archive`.

4. **Component inventory + aspect ratio(s)** — every component mentioned, with citations and
   approximate aspect ratios (cards, tiles, board proportions), accumulated from the transcription
   subagents' `componentMentions[]` returns and seeded into `ASSETS.md` below.
5. **`ASSETS.md`** — the component/asset ledger (needed-by-chunk, requested, received,
   placeholder-in-use, file path — see `${CLAUDE_SKILL_DIR}/../bs-shared/templates/ASSETS.template.md`), seeded from the
   component inventory above. Assets are recorded as debt here, never requested up front.
6. **Visual identity survey** — evidence only, no decision made cold: dominant palette
   candidates, typography feel, iconography, notes on board/card art, and descriptions of setup
   diagrams and embedded component images. Built only from the accumulated `visualEvidence[]`
   returns — neither this session nor the record agent opens the PDF/images. On the interview
   path, whatever visual description the designer volunteers stands in for `visualEvidence[]`.
   **Written to `rulebook/00-visual-survey.md`** in this step, alongside INDEX.md and ASSETS.md:
   it is factual evidence, not gated sketch state, so writing it before approval is consistent
   with Step 7. Its consumer is the design session
   (`${CLAUDE_SKILL_DIR}/../bs-shared/ingest/design-session.md`), which may run in a later
   session, where the actual design is decided with the designer and recorded in `DESIGN.md`.
7. **Player counts** — min/max player counts and any per-count setup differences, recorded at
   sketch level.

The transcription subagents already tagged variant/optional/advanced rules out-of-scope in the
slices (`transcription-subagent.md` item (f)); this step's only variant job is the returned
`variants[]` listing for `SKETCH.md` "Variants (deferred)" (`sketch-derivation.md` Section 7).

## Step 4: Sketch Derivation

Delegate the sketch-authoring heuristic to `${CLAUDE_SKILL_DIR}/../bs-shared/ingest/sketch-derivation.md`
(it fills `${CLAUDE_SKILL_DIR}/../bs-shared/templates/SKETCH.template.md`). The result of this step
is an in-conversation **proposal** only — do **not** write `SKETCH.md` yet. The file is written
exactly once, at Step 7, after the Step 6 approval gate, so a rejection at Step 6 leaves no sketch
state on disk to undo.

## Step 5: Place the Checkpoints

The proposed sketch carries the run's planned human checkpoints, so the designer approves where
the run will stop for them along with the chunks themselves: the core loop, the mid-build
checkpoints, scoring, the animation chunk and final acceptance, each placed and flagged per
`${CLAUDE_SKILL_DIR}/../bs-shared/ingest/sketch-derivation.md` Section 3. The design session that
settles the game's look comes before all of them: the proposed sketch's `## Design Session`
section reads `pending`.

There is no UI strategy to choose. Every game builds its custom board from the first chunk, from
the design the designer signed off, with every move still in the Action Panel. A real-time game's
Action Panel holds the `controls` its `defineUi` lists, as
`${CLAUDE_SKILL_DIR}/../bs-shared/realtime.md` "The Page and Its Controls" says.

## Step 6: Approval Gate

Present the proposed sketch: estimated chunk count and rough per-chunk wall time
(expectation-setting), with only the next 2-3 chunks detailed — the tail stays sketch-level per
the lazy-tail rule. Name each planned checkpoint (Step 5) and why it falls where it does, and say
that the design session comes first and that the run stops only at those checkpoints and for
rules questions it cannot settle around. The user edits, this skill revises, the user approves. **Negotiation
posture:** the user's ordering wins unless a hard dependency is violated, in which case name the
dependency concretely and propose the minimal prerequisite. Do not proceed to writing final
files until the user has explicitly approved.

## Step 7: Write Files

This is the **single point** where sketch state is written — no earlier step writes `SKETCH.md`
or any `CHUNK.md`. Only after Step 6's explicit approval, dispatch the `judgement` role's agent
once, `Work: record sketch`, handed the absolute path of this file and this step, the approved
sketch exactly as the designer approved it (Steps 4-6, with their edits), and Step 3's returned
`variants[]` listing. Writing the full sketch and initial files is a large writing job
(`routing.md` "When to Delegate and When to Write Directly"). The agent does the following, commits, and returns the paths and the commit:

- Copy `${CLAUDE_SKILL_DIR}/../bs-shared/templates/SKETCH.template.md` into the game project as `SKETCH.md` and fill it with the
  approved content from Steps 4-6 (ordered chunk list with its checkpoints, the `## Design
  Session` status `pending`, Variants (deferred), player counts). Copy-and-fill is one operation — never copy a blank skeleton over a file that
  already carries content.
- Create `chunks/<slug>/CHUNK.md` from `${CLAUDE_SKILL_DIR}/../bs-shared/templates/CHUNK.template.md` for the detailed next 2-3
  chunks only (tail entries get no directory and no stub — see `${CLAUDE_SKILL_DIR}/../bs-shared/ingest/sketch-derivation.md`).
- Seed `CONSTRAINTS.md` from `${CLAUDE_SKILL_DIR}/../bs-shared/templates/CONSTRAINTS.template.md`, adding a
  `### C<n>` entry that quotes each bullet of the project `AGENTS.md`'s "Hard rules"
  section, if it has any (`boardsmith init` writes `AGENTS.md`, and a `CLAUDE.md` that only
  imports it). `npx --no-install boardsmith-pipeline constraint-check` refuses a project without `CONSTRAINTS.md`,
  and `npx --no-install boardsmith-pipeline chunk-signoff` will not sign a chunk off until it holds.
- Seed `RULINGS.md` and `DECISIONS.md` as empty ledgers from their templates, so the later gates
  that first write them append to an existing ledger.
- Do **NOT** create `DESIGN.md`. Per `${CLAUDE_SKILL_DIR}/../bs-shared/templates/DESIGN.template.md`'s own header, it is written
  by the design session when the designer signs off, and the file's very existence is the signal
  that no chunk may be built before it. Creating it blank here breaks that signal.
- `ASSETS.md` and `rulebook/00-visual-survey.md` were already written at Step 3 — do not re-copy
  or re-write them here.

- Commit on `ingest-rules` and return the paths and commit (do not land the branch).

When it returns, check the return (retrying on `ingest-rules` if anything is wrong), close its
`design/run-log/ingest-rules.md` entry, commit, run `npx --no-install boardsmith-pipeline ledger-check`
(fixing what it names directly on `ingest-rules`), and land the `ingest-rules` branch on `main`
(`${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md` "Branches and Landing").

Fill each template's placeholders; never restate or reinvent its structure.

## Step 8: Continue Into the Build

**The ingest→build seam is a continuation seam, not a session terminus** — the same rule
`state-machine.md` gives the chunk→chunk seam ("Cross-chunk continuation") applies here. Once the
files are written, confirm in a sentence that everything is saved, then **auto-advance straight into
the build in the same session**, which opens with the design session
(`bs-build-game` Step 1b) and stops at its sign-off, the run's first human gate.
Do not end the turn telling the designer to start a fresh session and re-invoke.

Continue by **reading `${CLAUDE_SKILL_DIR}/../bs-build-game/SKILL.md` and following it from its
Step 0** — the whole-game run, which builds the sketch's chunks in fresh contexts (independent ones side by side), and
so does not hand the designer a fresh session every chunk or two (`state-machine.md` "Orchestrated Runs").
Read the sibling instructions and execute them in this same turn, exactly as `bs-create-game` hands
off to this file — never re-dispatch it as a separate skill invocation. If the designer has said they
want one chunk only, the run is one chunk (`bs-build-game` Step 2).

Stop at this seam ONLY if one of the state-machine's stop conditions actually holds: the
designer said stop, or an automated step is stuck. There is no context stop (`state-machine.md`
"Session Handoff Seams" → "There is no context stop"). If a stop condition does hold, print the
exact next command (`bs-build-game`, or `bs-build-chunk` for a single chunk) as the cold-resume
path and say what it will pick up.
