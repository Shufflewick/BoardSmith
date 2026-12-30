# Routing: Which Role Does the Work, and When Review May Start

The one authority, shared by every `bs-` skill, for who a piece of work is dispatched to, when a
review of it may start, and what happens when it fails. Every other file cites this one and does
not restate it.

Checks that need no model run as code (`boardsmith verify --chunk`, the chunk's tests and
typecheck), review starts only once they pass, and the reviewer is told which ran, so no reviewer
re-runs them and no agent's own "done" is taken without them. The full checks run when the work
lands on `main` (`state-machine.md` "Branches and Landing").

## The Roles

The skills name roles, never models. A project decides which agent does each role (below).

| Role | What it does |
|------|--------------|
| `mechanical` | Bulk edits applied the same way across files (a rename, a settled ruling applied to every call site, citations updated after a renumber), searches ("where is this used"), summaries of logs or files. Work a machine can check. |
| `bounded` | Implementation where failing tests already say what done is: a chunk's `build` step, after `spec` observed its tests failing. |
| `judgement` | `spec`, `investigate`, the red team, the fidelity lens, the cross-chunk lens, whole chunks, and anything touching a ruling or the rulebook's meaning. |
| `review` | The review of finished work, run once `boardsmith verify --chunk` has passed for it: the audit's visibility, undo and constraints lenses, the design review, and the final-acceptance pass. |
| `second-opinion` | An independent second reading of work the `judgement` role also does: `bs-verify-game`'s second enumerator. Its value is that it is not the same agent, so `boardsmith validate` refuses a mapping that sends it and `judgement` to the same agent type. Its reading comes from another model family where one answers: `npx --no-install boardsmith-pipeline second-opinion` asks another harness's command line (Claude Code, Codex or Antigravity). When none answers, `bs-second-opinion` gives it in the skill's own harness, on a different model from `bs-judgement`'s but the same family, and the run log records which family gave it. |

The mechanical checks need no agent at all. The session that needs one runs it itself:
`boardsmith verify`, `test-step-check`, `chunk-check`, `ledger-check`, `claim-quote-check`,
`constraint-check`, `parallel-check`, `chunk-merge` and `review-gate`.

## When to Delegate and When to Write Directly

The designer's session is the one the designer typed a `bs-` command into, together with every
skill file it reads and follows in that same turn (`bs-create-game` into `bs-ingest-rules` into
`bs-build-game`). It talks with the designer, runs commands (`boardsmith`, `git`, `gh`), relays
questions and approvals, and reads returns and the state files its skill lets it read.

**Write directly (start no subagent)** for small writes and targeted fixes:

- **Bookkeeping:** run log entries (`design/run-log/<id>.md`), `RUN.md`, `QUESTIONS.md`,
  `FILINGS.md`, and the session lock in `SKETCH.md`.
- **The designer's answers:** entries in `RULINGS.md` and `DECISIONS.md`.
- **Small direct edits and one-line lookups or fixes:** agreed sketch reshapes
  (`bs-insert-chunk`), post-scaffold display name and listing edits (`ingest/scaffold.md`), and
  reading or fixing specific cited lines (a designer's correction to a slice, or checking a cited
  line when a returned summary looks wrong — never re-reading whole sources).

Direct writes read the clock (`date -u +%Y-%m-%dT%H:%M:%SZ`) for every timestamp written and
commit on the checked-out branch of the current piece of work (`state-machine.md` "Branches and
Landing"). Writes that fall at one point go in one commit in the checkout they belong in (a
chunk's own worktree for its run log and gate answers in a parallel batch), and when a direct
write is the piece's last record, this session lands the branch on `main`. For a chunk, a record
commit writes only files under `design/` and commits as `chunk-<slug>/record-<what>` (such as
`chunk-combat/record-dispatch` or `chunk-combat/record-gate`), which `boardsmith verify --chunk`
counts as neither a step nor a reason to ask for tests (`state-machine.md` "Git Protocol"). The
theme file is game code, so in a chunk the step that changes it (build or repair) commits it,
never a record commit.

**Delegate to a fresh subagent** when the work is large, independent, or needs a fresh context:

- **Every chunk and the bot build:** one fresh subagent per chunk (`bs-build-chunk`), chunks built
  side by side, and the bot build (`bs-build-bot`).
- **Fresh-context checks:** the red team, audit reviewers, design review, and `second-opinion`.
- **Rulebook transcription:** every rulebook transcription, including the single dispatch for a
  1-3 page rulebook.
- **Large writing jobs (`judgement` role):** interview slices (`Work: record interview slices`),
  ingest synthesis (`Work: record synthesis`), the full approved `SKETCH.md` and initial chunk and
  ledger files (`Work: record sketch`), and the design session's mocks (`design-session`), checks
  (`design-check`), and sign-off (`Work: record design sign-off`).

A subagent works in its own context, so a dispatched skill (`bs-build-chunk` sent by
`bs-build-game`, say) writes as its instructions say. For a large writing job
(`Work: record <what>`), record the dispatch in the run log before launch, carry verbatim
everything the files need in its brief (the designer's words, the returned summaries, and the
resolved absolute path of the skill file and step), and let the agent write, read the clock itself
for any time it writes, commit on the piece's branch (never landing it), and return the paths and
the commit. When it returns, the designer's session checks the return, closes the dispatch's
run-log entry (or records it `failed` and retries on the still-open branch if it came back wrong,
below), commits, and lands the branch on `main` when it is the piece's last step
(`state-machine.md` "Branches and Landing").

## Which Agent a Role Is Dispatched As

Before every dispatch, ask the project:

```bash
npx --no-install boardsmith-pipeline agent <role>
```

It prints `<role>: <agent type>`. Start a fresh agent of the type the command printed, never a
generic agent and never a model named in the prompt. The type is the one the project's
`boardsmith.json` maps the role to, for example `"agents": { "judgement": "senior", "review":
"reviewer" }`, or else BoardSmith's own `bs-<role>` agent, which `boardsmith skills install` installs with
a sensible default model and effort. Nothing is detected or guessed: the mapping is what the project
says, or the default. A refusal (a mapping `boardsmith validate` would also refuse, or a `bs-`
agent that is not installed) says what to fix; fix it before dispatching anything.

## Before the First Dispatch: Can This Harness Start the Role Agents?

The skills run in Claude Code, Codex or Antigravity, and each role is dispatched as a named agent
the harness must be able to start. So every skill that dispatches, on entry and before it
dispatches anything, runs this in the game's folder (`bs-ingest-rules` runs it for a new game right
after `npm install`, since BoardSmith is not installed before then):

```bash
npx --no-install boardsmith-pipeline agents-check
```

It looks, for the harness it runs in, for the agent file of every role the project dispatches as
its `bs-` default, in the project and then in the home directory. A role `boardsmith.json` maps to another agent needs
no file, since that may be one the harness has built in. When it refuses, it names the harness and
the missing agents: stop, dispatch nothing, and tell the designer, in their terms, that
BoardSmith's helpers are not installed for the tool they are using and that
`npx boardsmith skills install` installs them. When it says it cannot tell which harness it runs
in, run it again naming the one you are running in, `--harness claude`, `--harness codex` or
`--harness antigravity`, and pass the same `--harness` to every `npx --no-install boardsmith-pipeline agent` and
`npx --no-install boardsmith-pipeline second-opinion` call after it.

## Every Dispatch Prompt Starts With the Work Package

The first line of every dispatch prompt, in every `bs-` skill, is:

```
Work package: <id>
```

For chunk work the id is the chunk's slug, for every step of it and every reviewer of it. Work
outside a chunk uses the skill's name: `ingest-rules`, `verify-game`, except a `bs-verify-game`
repair of a stale chunk, which runs through that chunk's own pipeline under the chunk's slug. A dispatch template in these
files that begins `Work package: {slug}` already carries it; a template that begins otherwise gets
the line added above its first line, and the rest of the template follows unchanged (a handshake
token such as `BS-DISPATCH-V3` still comes first after it).

## Which Role Each Step Uses

| Work | Role | A review step? |
|------|------|----------------|
| A whole chunk dispatched by `bs-build-game` (`bs-build-chunk`, `bs-build-bot`) and a sketch reshape (`bs-insert-chunk`) | `judgement` | no |
| `investigate`, and `spec` | `judgement` | no |
| The design session's mocks (`design-session`) and its sign-off checks (`design-check`), before the first chunk | `judgement` | no |
| `redteam`: both refuters and the coverage adversary | `judgement` | yes |
| `build` | `bounded` | no |
| `audit`: the fidelity lens | `judgement` | yes |
| `audit`: the visibility, undo and constraints lenses, and the design review | `review` | yes |
| `repair`, and `build` again after `test`'s verify failed | the role whose work failed, once; one role above it after a second failure there (below) | no |
| `re-investigate`: a red-team re-investigation | `judgement`, the claims' one retry (below) | no |
| A broader follow-up on a returned summary that looks incomplete or wrong, where checking or fixing the cited lines directly is not enough and no check refused it (investigate, red team, transcription) | the role of the work it follows up | no |
| `final-acceptance`'s automated design-QA dispatch | `review` | yes |
| The cross-chunk lens after `chunk-merge` | `judgement` | yes |
| A bulk edit, search or summary any step hands off | `mechanical` | no |
| A large writing job (`record interview slices`, `record synthesis`, `record sketch`, `record design sign-off`) | `judgement` | no |
| Rulebook transcription (`transcribe`, `BS-DISPATCH-V3`): `bs-ingest-rules`' fan-out and `bs-verify-game` Step 2's staging | `judgement` | no |
| `bs-verify-game` Step 3: classification (`classify`, `BS-CLASSIFY-V1`) | `judgement` | no |
| `bs-verify-game` Step 5: the ruling re-check (`ruling-recheck`, `BS-RULING-RECHECK-V1`) | `judgement` | no |
| `bs-verify-game` Step 7: enumerator A (`enumerate`, `BS-ENUMERATE-V1`) and the reconciler (`reconcile`, `BS-RECONCILE-V1`) | `judgement` | no |
| `bs-verify-game` Step 7: enumerator B (`enumerate`, `BS-ENUMERATE-V1`) | `second-opinion` | no |
| Worked-example replay, in `bs-verify-game` Step 8 and the `test` step: extraction (`extract-example`, `BS-EXAMPLE-EXTRACT-V1`) and translation (`translate-example`, `BS-EXAMPLE-TRANSLATE-V1`) | `judgement` | no |

The name in backticks in the first column is the dispatch's `Work` in the run log (below). Work
done once per unit (a page range, a pair, a ruling, a slice, an example) adds the unit after the
name, `transcribe rulebook.pdf pp. 1-8` or `enumerate rulebook/03-scoring.md`, because the run log
tells a retry from new work by its `Work`: a second dispatch of the same unit after it failed is a
retry, and the next unit's first dispatch is not.

The gates where the designer decides (a rules question, the design sign-off, `playtest`, a triage) are never dispatched.

## No Review Before Verify

No review step starts until the chunk's fast checks, `boardsmith verify --chunk <slug>` (its tests
and typecheck, `state-machine.md` "Git Protocol"), have passed for the commit under review. Code
holds this line, not prose: before dispatching any reviewer, the session runs

```bash
npx --no-install boardsmith-pipeline review-gate <slug>
```

in the chunk's checkout (the main checkout, for the cross-chunk lens). It exits non-zero unless
the current commit, on a clean tree, has a passing `boardsmith verify --chunk <slug>` result,
and its refusal says to run it. So the order is always: commit, `npx boardsmith verify --chunk
<slug>`, then `review-gate`. Writing the Step Checklist or a ledger after verify makes a new
commit, which needs its own verify run; it runs only the chunk's tests and typecheck, so that run
is cheap.

- **Refused:** no review round runs. A failing verify is a failure of the step that made the
  change (below), and goes back with verify's own output, never to a reviewer.
- **Open:** it prints `Review level: <none | light | full>` and then the verify brief: that only
  the fast checks ran (the chunk's tests and typecheck), each one's outcome, the result file, the
  change under review, that the full suite, build, validate and the verbs check
  run when the chunk lands on `main`, and not to run any of them. Every review prompt carries that brief verbatim in its
  `{verifyResult}` slot, and lists only judgement checks.

review-gate reads what is under review from the chunk's run log (`design/run-log/<slug>.md`, "The
Run Log" below), never from the session, so the run log must be current before the gate runs: each
dispatch, with its Role, and each review round. It picks the level. Work by the `bounded` or
`judgement` role is always reviewed in full; only a small `mechanical` change gets `none` (its fast
checks are its whole gate, and no review round is recorded). A **light** review is one
agent of the step's review role, given the brief and the step's whole judgement checklist,
reviewing only the change the brief names, in place of the step's full fan-out. A re-review after a
repair covers only the change since the commit the last round reviewed.

## When a Step Fails: Once More at the Same Role, Then One Role Up

A step fails when its verify fails, when a check run on its return refuses its work
(`npx --no-install boardsmith-pipeline claim-quote-check` refusing the claims an `investigate` or `re-investigate` wrote,
`npx --no-install boardsmith-pipeline verify-run-record` refusing a page range it transcribed), or when its reviewer asks for
changes. Then:

- **A first failure at a role is retried once at that same role.** The same work is dispatched
  again to the same role, handed the failed attempt's report and the failure output: verify's
  output, the check's refusals, or the review findings.
- **A second failure at that role moves the work one role up.**

  ```bash
  npx --no-install boardsmith-pipeline agent <the role that failed twice> --escalate
  ```

  prints the next role and its agent type: `mechanical`, then `bounded`, then `judgement`. The
  work then has its own one retry at that role.
- **A second failure at `judgement` goes to the designer.** There is nothing above `judgement` (or
  beside it, for `second-opinion`), so there the command refuses, and the session **stops and asks
  the designer**: what the step was for, what failed, and what each attempt tried, in the
  designer's terms (`reporting.md`). Nothing more is dispatched for that step until the designer
  answers. In orchestrated mode that is a gate returned to `bs-build-game` (`repair-triage` for a
  build or repair, a `rules-adjudication` gate for a red team finding). A whole chunk that returns
  `closed` but fails its check is handled as `build-game.md` Step 4 says.

**A defect in a `spec` test is not a failure of `build`.** `build` may not change a `spec` test
(`build/build.md` "Never edit a spec test to make it pass"), so a retry of `build` cannot fix a test
that is itself broken while the claim it pins stands: its setup, a helper, the API it calls. When
`build` returns `outcome: spec-defect` naming the test and what is wrong with it, record its
dispatch `Outcome: spec-defect` (not `failed`, so it spends no retry), dispatch `spec` at the
`judgement` role with `Retry of: none`, handed that report, to fix the test or rule that it is
right, then dispatch `build` again with `Retry of: none`. `spec` commits a fix as
`chunk-<slug>/spec-fix`, never as `step-spec`, so the RED anchor stays the commit that held the
tests before any implementation. This route runs once per chunk: a second `spec-defect`, or one
`spec` ruled right, is recorded `failed` and goes on as any failure does. A test whose claim is
wrong is a question for the designer instead (`build/build.md`).

The failures are counted per line of work, whatever their kind: a verify failure, a check's
refusal and a review round that asks for changes at the same role are all failures there, so no
work gets a third attempt at one role. A first failure is often a slip that one more pass at the
same role, handed the failure output, fixes; a second is the evidence that the work needs a
stronger role.

A reviewer never climbs: when it asks for changes, the step whose work it reviewed is the one that
failed. What applies in each step:

- **`investigate`:** a `claim-quote-check` refusal is a failure of the claims at `judgement`. Their
  retry is handed only the refusals, and fixes each quote or location or turns the claim into an
  open question. That is the claims' one retry at `judgement`: if the check refuses again, or the
  red team then refutes them, the designer decides.
- **`test`:** `build` ran at `bounded`, and its check is this step's verify, so the build's run
  log entry stays `pending` until the done gate answers and is then `done` or `failed`, naming
  the check. A failing verify sends `build` back to `bounded` once, retrying the failed build; a
  second failure sends it to `judgement`, and two failures there go to the designer.
- **`audit`:** a round with findings is a request for changes to the work it reviewed. The
  `repair` runs at the role that last changed that work if this is its first failure there, and
  one role up if it is the second (after a `bounded` build: a `bounded` repair, then `judgement`),
  then commits, verifies, and goes back to review with `--since`. The
  audit round bound (`state-machine.md` "Repair Loop Bound") still holds: findings after the third
  round go to the round-3 triage in `build/repair.md`, whatever the ladder has reached.
- **`redteam`:** the claims were written at `judgement`. A claim refuted once, or a coverage gap,
  gets one `re-investigate` at `judgement`, the claims' one retry, reviewed again by a second
  red-team round; a claim refuted twice goes to the designer (`build/redteam.md`).
- **`bs-verify-game` Step 2:** a page range `verify-run-record` refuses is transcribed once more
  at `judgement`, then goes to the designer (`verify/staging-dispatch.md`).

A gate the designer answered, an answer that reshapes the work, and a dispatch that never
returned (a crash or a fresh session) are not failures: the re-dispatch after them
keeps its role, writes `Retry of: none`, and is the attempt it resumes, so a resumed retry is still
the one retry. Nor is a returned summary that merely looks incomplete or wrong, with no check
refusing it: its narrower follow-up keeps the role of the work it follows up.

## The Run Log

An entry written in the older `Pipeline` shape, before the routing fields below existed, is left
unchanged (`node_modules/@boardsmith/engine/docs/migration-guide.md` "Historical run logs keep their
unrecorded routing facts"). Never invent roles or agent types for it, and never name one as a new
retry's or review's routing source. Every new dispatch uses the current fields below, even in an
old file.

Each work package's run log (`design/run-log/<id>.md`, from `templates/RUN-LOG.template.md`)
records every dispatch made for it, by whoever makes it: `bs-build-game` for the chunk,
`bs-build-chunk` for its steps and reviewers, and `bs-ingest-rules` and `bs-verify-game` for
their own dispatches, in `design/run-log/ingest-rules.md` and `design/run-log/verify-game.md`
(so no chunk may be named `ingest-rules` or `verify-game`; `ledger-check` refuses one).

A `### Dispatch N` entry records the work (the name in the step table above, a step name, or a
short name for a bulk edit), the role, the agent type actually dispatched (which must fit the role:
`ledger-check` refuses an agent the project's `agents` mapping dispatches as other roles and not
this one, and lets through an agent no role is mapped to now), and the failure it
retries: `Retry of: Dispatch N` for a dispatch that failed, or `Retry of: Review Round N` for a
round that asked for changes, whether the retry is at the same role or one up. A dispatch that
does work again after it failed twice at the top role, once the designer has answered, writes
`Retry of: none` and records where their answer is in `Designer answer:`: `RULINGS.md Ruling N`,
`DECISIONS.md Decision N`, `CHUNK.md Findings Ledger` for a triage recorded there, or
`QUESTIONS.md Question N` for a question that has its answer. If `ledger-check` refuses that field as
naming no recorded answer, get the answer recorded and correct the field in place. A first failure's retry
that was already dispatched one role up, too early, is a slip to tell the designer about: never
plan one. If they accept its work once it has returned, record the question and their answer in
`QUESTIONS.md` and add `Designer answer: QUESTIONS.md Question N`, naming that entry, to the early
dispatch, which keeps its `Retry of:`. If they reject it, or for any other retry at the wrong role,
dispatch the retry again at the right role with the same `Retry of:`: `ledger-check` then drops its
refusal, and the wrong-role retry's own failure needs no retry. A dispatch's Outcome is `failed` when its
verify failed or a check run on its return refused it (for `build`, once `test`'s verify has run,
since that is its check); a reviewer's request for changes is the round's Outcome, not the
dispatch's.

A `### Review Round N` entry records each review round: the step, `Reviewed: Dispatch N` (the
finished dispatch whose work it reviews), the level, the verify result the round started from (the
commit and `passed`, as `review-gate` printed them), the agents dispatched, and whether the
reviewers asked for changes. So the number of review rounds per chunk, and what each one started
from, is on file.

`npx --no-install boardsmith-pipeline ledger-check` refuses an entry that leaves a field out, names a role that does not
exist, answers one failure twice, does failed work again without naming the failure, retries a
first failure at any role but its own (unless it went one role up and cites the designer's
acceptance), makes a third attempt at one role, moves up by anything but
one role (each of these three until the same failure is retried at the right role), dispatches more after a second failure at the top without the designer's answer, reviews a dispatch that did not finish or one a later finished dispatch
carried on from, records an agent the project dispatches as another role and not this one, or
records a review round that did not start from a passing verify, checked against
`.boardsmith/verify/<commit>.json` when that result is on this machine.
