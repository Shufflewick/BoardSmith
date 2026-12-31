# Playtest — The Human-Verification Gate

For a **milestone chunk with visible UI**, this is the human-verification boundary: the point where the chunk's actual,
running behavior is confirmed by a human playing it, not just described. This step has **no
subagent** — the orchestrator narrates the numbered test script to the human directly, in the
main session, and records their answers itself; it never dispatches an agent for this
step, and has no dispatch prompt of its own.

## Who Signs Off

Only the designer answers a rules question or signs off a playtest. An unattended run parks the
chunk at that question and keeps building the chunks that do not need the answer. A chunk's `Status: verified` is
never typed: it is derived from a sign-off that `npx --no-install boardsmith-pipeline chunk-signoff` records (who, when, and
which checklist items were observed), and the provenance check at close refuses a verified status
that no sign-off backs. A designer decision about one chunk is never a precedent for another: a
"machine playtest" or "skip it" decision is a waiver, it names its chunks one by one, and it expires. A sign-off
covers only the chunk as it was signed: it records each source file its Build Manifest names. A
later chunk that edits a shared file (one rules module, one test support file) does not cancel it,
because that chunk's own sign-off will cover the edit: an edit counts as accounted for when a later
sign-off saw the file as it is now, while another chunk naming the file is being built, or when
`npx --no-install boardsmith-pipeline chunk-merge` vouched for the file as two chunks built side by side combined it. An edit
nothing accounts for, such as a signed chunk reworked without a reopen, voids the sign-off. A verified chunk goes back to `built` for rework only through `npx --no-install boardsmith-pipeline chunk-reopen <slug>
--reason "<why>"`, which voids its sign-off, so the reworked chunk needs a fresh `chunk-signoff`.

### Chunks Verified Before the Gates

A project may hold chunks verified before BoardSmith recorded sign-offs. The sign-off check at close and `chunk-provenance-status` refuse those, and the
refusal names the one-time transition the designer records for the whole project:

```
npx --no-install boardsmith-pipeline chunk-gate-transition --by "<designer's name>"
```

Like a sign-off, it refuses unless the commit checked out, on a clean tree, passed `boardsmith
verify`. The transition builds and changes no code, so commit the project as it stands and run
`npx boardsmith verify --base HEAD` first: the full suite, typecheck, build, validate and the
verbs check for the project as it is. That result is good for
the transition only: it is a full result, so it satisfies no chunk's sign-off, which accepts only
the chunk's own fast checks from `npx boardsmith verify --chunk <slug>` (`state-machine.md` "Git
Protocol").

It gives every chunk whose CHUNK.md has no `## Sign-off` section a `transition` sign-off that keeps
its verified Status, and records each of those chunks' unquoted claims for
`claim-quote-check` (`build/investigate.md` "Chunks Verified Before Claims Carried Quotes"). A
claim is any line starting with its number (`1. `), bold or not. If a full-ceremony chunk it would
cover has no claim in that form (claims written as `Claim 1 — ...`, say), it refuses and writes
nothing: renumber those claims as `1. `, keeping their text, and run it again. It
writes `design/GATE-TRANSITION.md` and runs once: a later run only completes chunk writes a crash
interrupted. It does not cover a chunk whose sign-off section was scaffolded and left empty, which
was verified by hand under the gate. A transitioned chunk that is reopened needs a real sign-off,
like any other.

## Milestone/UI Gate

The human client-playtest stop below — "The Numbered Click-By-Click Test Script" through "The
Verified Gate" — runs ONLY when BOTH are true for this chunk:

1. Its SKETCH.md entry's `Milestone:` flag (`templates/SKETCH.template.md`, set at
   sketch-derivation time — see `ingest/sketch-derivation.md`) is one of the checkpoint values:
   `core-loop`, `mid-build`, `scoring`, `animation`, `final-acceptance`.
2. Its `ui:` tag is `touches` or `major` — a chunk with no visible UI (`ui: none`) is never
   routed to a human playtest, milestone or not.

When either condition is false, this step's human stop is
skipped entirely — but its content is NOT skipped: `build/test.md`'s tests and the engine's
checks already exercised the chunk's new behavior at `test`, and that automated result is what
`Status: built → verified` relies on for a non-milestone or UI-less chunk. Record it with
`npx --no-install boardsmith-pipeline chunk-signoff <slug> --automated "<the test pass that stands in, e.g. its test
file and the boardsmith test run>"`. When that evidence names a script or a capture, cite it by its committed
`chunks/<slug>/evidence/` path; close's `npx --no-install boardsmith-pipeline ledger-check` refuses a cited file that is not
in git (`state-machine.md` "Project Layout"). That command writes the sign-off, derives `Status: verified` in CHUNK.md, and
mirrors SKETCH.md's pointer (CHUNK.md first, then SKETCH.md second, per "Write Order"). It refuses an
automated sign-off for a chunk that does need a designer playtest. Then flow straight through to
`close` (on the light path, to "Light-Path Bookkeeping" below), with no session stop here. A genuine rules question
discovered during this chunk's work is the one exception: it parks the chunk regardless of
milestone/UI status until the designer answers (see `build/ask.md` "Parking the Chunk on a Rules
Question").

The remainder of this file (decision review, numbered script, Verified Gate, etc.) describes the
milestone-chunk path — read it as conditioned on the gate above.

## Reviewing the Decisions

Every blocking playtest opens with the decisions the build took without stopping: every
`DECISIONS.md` entry whose `- Designer review:` reads `pending`, from this chunk and every chunk
built since the last blocking playtest (`build/ask.md` "The Write Sequence"). Present them as one
short numbered list in the designer's language (`reporting.md`), each with the choice taken and
the alternative, and ask which they want changed. They are reviewed together, once, here, never
one at a time as they were made.

For each, record the designer's verdict in its `- Designer review:` line, once:
`approved at <this chunk> playtest`, or `rejected at <this chunk> playtest — fix chunk <slug>`.
A rejected decision becomes a fix chunk: insert it with `bs-insert-chunk` (under `bs-build-game`,
a dispatch at the `judgement` role, as `build-game.md` Step 6 inserts a bot chunk), placed where its
dependencies allow, and name it in the verdict. A decision whose rejection breaks what the designer
is about to play (the chunk under test depends on it) is fixed before this playtest instead:
record the verdict and the reopen, and play after the fix. Then go on to the test script.

## The User Owns the Server

This chunk's `build`/`test` steps (for the final-acceptance chunk, its `final-acceptance` step)
already completed; `Status: built` is on CHUNK.md. Playtest
hands the user ONE command they run themselves — `npx boardsmith dev` — plus the URL it prints,
and nothing more. The skill never starts, stops, or otherwise controls that server; it is not
a process an agent was dispatched to run, it is the user's own terminal session for as long as they want
to keep playing. If the orchestrator needs a dev server for any other step (e.g. an audit or
design-review agent's automated capture), that server is a separate, agent-owned process that
was already started and killed before this step began — this step never touches it.

## Inputs

The orchestrator reads CHUNK.md's `## Build Manifest` (the file-by-file record `build/build.md`
wrote) and the prior chunk's still-open regression items (its own `## Playtest Test Script`
regression-check line, if this is not the first chunk) directly — the sanctioned state-file read
defined in `build-chunk.md`'s Context-Economics Hard Rule. There is no Dispatch Template here and
no fresh-context agent to seed: the orchestrator that ran `build`/`test` for this chunk is the
same orchestrator that presents this script, in the same session or a resumed one.

## The Numbered Click-By-Click Test Script

This is the designer's main gate, so `reporting.md`'s "lead with the ask" applies literally: the
message opens by naming the one thing they're being asked to do — play this and tell me if it
looks right — then what changed since they last played, then the script. What was built, tested,
audited, and recorded to get here is not part of that message.

Fill CHUNK.template.md's `## Playtest Test Script` section — cite its shape, do not redefine it.
State the seat count explicitly, then give per-seat numbered steps, each ending in an
observable, outcome-based "expect:" clause (describe what should be observed, not just what to
click):

> 1. As seat 1, click the top card of the draw pile. — expect: a new card appears in your hand
>    and the draw pile's count decreases by one.
> 2. As seat 2, ask seat 1 for a rank. — expect: seat 1 sees your request and either hands over
>    a matching card or says "go fish."

**Dev-host affordances, taught once.** Teach the dev-host affordances the human needs at the top
of the script, in one place, not repeated per numbered step. Real-time game (`boardsmith.json`
`backend` is `"realtime"`): its dev host has no seat picker, and `--bot`
only when the game defines `botInput`, so
teach the one-page-per-seat way `realtime.md` "Running the Game" gives instead of what follows.
The literal commands available:

```
npx boardsmith dev                    # opens one browser tab, at the fewest seats the game takes
npx boardsmith dev --players <count>  # states the seat count for this chunk
```

The designer plays every seat no bot plays in the one tab, which follows whose turn it is. The
address `/?seat=2` stops the tab on one seat with no bot; the bar's seat menu starts it following
again, and choosing a seat there seats the game's bot, if it has one, in the seats no tab has open.
`--bot <seats>` gives seats to the game's bot when its rules declare one. Also teach, once, the
rest of the bar: **New game** starts a new game with a new deal (click twice), **Moves** goes back
to any earlier move when one is clicked (a move made from there replaces the later ones),
**Table setup** shows the seed and deals again from a chosen seed, player count, options and, for a game that declares `scenarios`, a scenario (kept by New game, a rules save and Save as test, which saves from an edit instead once Debug edits the state; reloaded rules that drop it deal from the game's own setup, with a notice; a campaign sitting dealt from one carries nothing forward and leaves the campaign's store as it was), **Undo** in the Action Panel takes back the seat's own
last move, **Run out the timer** (shown while a time limit runs) makes the idle move now rather than at the deadline, where dev makes it by itself as the platform's clock does, **Run next wake** (shown in a world while a wake is pending) moves dev's clock to that wake and runs it, and **Save as test** writes the moves so far to `tests/recordings/`, which
`boardsmith test` replays from then on: a position worth keeping is one click away from being a
regression test. Saving a rules file replays the moves so far into the new rules.

## Build-Stamp Freshness (no on-screen indicator — hard reload instead)

There is no build-stamp UI element anywhere in the dev host's chrome — no version, commit, or
build indicator is displayed on screen. Fill the template's `Build stamp:` field with the actual
commit hash the orchestrator captured for this chunk's `build`/`test` completion (a textual
field the human never has to look up themselves). Because Vite HMR can keep a long-open browser
tab's JS live-patched against a stale module graph, and a tab left open from a previous session
can carry a stale connection across a dev-server restart, instruct the human directly:
close any existing `boardsmith dev` browser tab(s) and open a fresh one (a hard reload —
Cmd+R / Ctrl+R, or closing and reopening the tab) after this chunk's build and test steps have
completed, before starting the numbered script above. Do not tell the user to "check the build
stamp on screen" — there is nothing to check there.

**Freshness guard reinforced against a non-exercising run.** A stale tab is one
failure mode this hard-reload instruction already catches; a second, distinct failure mode is a
human playtest that LOOKS complete but never actually reached this chunk's new behavior — the
human clicked through the numbered script on a stale build that silently fell back to prior-chunk
behavior, or a script step was skipped/misread so the new move was never made. This is the
human-playtest analog of `npx --no-install boardsmith-pipeline test-step-check`'s rule that a test plays every move
the chunk adds (`build/test.md` item 2(c)): the freshness guard above (fresh tab, fresh module graph) plus the
Verified Checklist's item-by-item confirmation (`## The Verified Gate` below — never a whole-script
"looks good") together are what prevent a quietly-passing playtest that never exercised its
target. If the human's confirmed script does not include at least one step that exercises this
chunk's new move, that is itself a script-authoring gap — go back and correct the numbered
script before treating any confirmation as valid, rather than accepting a clean run that tested
nothing new.

## Regression Check and Taste Check

Fill the template's standing one-line regression check ("does everything that worked in prior
chunks still work?") and its standing taste-check line, verbatim:

```
Regression check: <!-- one line -->
Taste check: does anything look off, cramped, or unreadable?
```

## Second-Seat Leak Check (Hidden-Info Chunks Only)

For chunks whose `## Visibility Declaration` is non-empty (hidden information exists — an
opponent's hand, a face-down card, a secret role), the script includes a second-seat leak
check (a real-time game uses `realtime.md` "Visibility" instead): in the other seat's tab (opened
at `/?seat=2`, which seats no bot), describe the outcome to look for, not a gesture to perform — "you
should NOT see the other player's hand — only its back/count." This is a plain visual check;
there is no dedicated leak-inspector panel in the dev host, only the seat's tab plus looking at
what renders. For chunks with no hidden information, fill this line with "n/a — no hidden info in
this chunk" instead of omitting the line entirely.

## The Animation Playtest

The sketch's animation chunk (`Milestone: animation`) builds the motion intents in `DESIGN.md`'s
"## Motion Intents" and ends here, with the designer choosing between motions they can see. For
each key interaction it builds two or three motion variants (for example a quick slide, an arc
with a settle, a flip) as CSS transitions on the board, each under its own class, with the one
shown named by a single exported constant in `src/ui/motion.ts`. The numbered script names each
interaction and the variants to compare, and asks which one the designer wants to see; the
orchestrator sets that constant, and the open tabs reload with it while the dev host keeps the
game, so the designer compares the variants live on the same position. A
real-time game: its page reads the variant from the address's query (`?motion=slide`), and the
script gives the address for each.

After the designer chooses, the chosen variant becomes the game's motion, the other variants and
the constant are deleted (no dead code), and the choices are recorded in `DESIGN.md`'s
"## Motion Intents" (a design change, under `state-machine.md` "Restyle Rule"). Reduced motion
still holds for every variant: `build/test.md`'s A11y Floor item 5 checks every transition sits
behind `prefers-reduced-motion`, so a variant that ignores it fails before the designer ever sees
it.

## 5-Person Silent Phone Usability Gate (Final Acceptance)

For `Milestone: final-acceptance`, the designer's own playthrough is paired with the **5-person
silent phone usability gate** (`build/final-acceptance.md`,
`node_modules/@boardsmith/engine/docs/ui.md` "Check it on a real phone"): hand a real phone
running the game to 5 unfamiliar players, say nothing, and watch them play from Turn 1. Any point
where 2 or more players hesitate or quit routes to `build/revise.md` and is fixed before closing
final acceptance.

## The Verified Gate (Gate-Before-Write) — milestone chunks only

This gate applies to a milestone chunk with visible UI, per the "Milestone/UI Gate" above.

Present the numbered script, the human plays it and answers item by item as they go — this is
not a vibe check, it is an explicit item-by-item checklist confirmed one at a time. Fill
CHUNK.template.md's `## Verified Checklist` with one line per script item, and check off each
line only as the human confirms that specific item worked as expected. Do not mark the whole
checklist done because the human said "looks good" once; walk it one at a time.

**In orchestrated mode this gate is returned, not conducted** (`build-chunk.md` "Orchestrated
Mode"): a dispatched subagent has no human to walk the script with, so it stops here and returns the
numbered script verbatim as its report's `gate.payload` with `gate.kind: playtest`. The orchestrator
walks it with the designer item by item and the next dispatch writes the confirmed checklist. A
subagent must never fill the `## Verified Checklist`, write `Status: verified`, or infer a waiver
from silence — no human confirmed anything, and a self-confirmed playtest is exactly the fabricated
verification this gate exists to prevent.

Presenting the script is not verifying it. Only the designer's explicit, item-by-item
confirmation (or the designer's explicit waiver) authorizes the write. An orchestrated run that has
no designer to walk the script with leaves the chunk parked at this gate; it never signs it off.

Only after every `## Verified Checklist` item is individually confirmed by the designer, record the
sign-off:

```bash
npx --no-install boardsmith-pipeline chunk-signoff <slug> --by "<designer's name>" --observed 1,2,3
```

`--observed` lists every checklist item the designer confirmed. The command refuses when any item is
missing (that chunk goes to `build/revise.md` instead), when `--by` names the run rather than a
person, or when the chunk is not `built`. Every `chunk-signoff` (designer, waiver or automated) also
refuses unless the commit checked out, on a clean tree, passed `boardsmith verify --chunk <slug>`,
the chunk's fast checks: commit what the gate wrote (`QUESTIONS.md`, the rulings), run
`npx boardsmith verify --chunk <slug>` (`state-machine.md` "Git Protocol"), then sign off. On success it records who, when and which items, writes
`Status: verified` to CHUNK.md last, then mirrors SKETCH.md's derived pointer (`state-machine.md`
"Write Order"). Never write the `Status:` line or the `## Sign-off` block by hand.

**If the designer explicitly chooses to skip playtesting**, that is a waiver, and it is theirs to
grant. Record it with the chunks they named and the date it ends:

```bash
npx --no-install boardsmith-pipeline chunk-waiver --chunks <slug>[,<slug>...] --by "<designer's name>" --expires YYYY-MM-DD --reason "<what they said>"
npx --no-install boardsmith-pipeline chunk-signoff <slug> --waiver W<n>
```

The second command derives `Status: verified (user-waived)`. It refuses a waiver that does not name
this chunk or has expired: a waiver the designer gave for one chunk is never stretched to cover the
next, and a waiver for a chunk not yet built is only valid if the designer named that chunk. A waiver
is never inferred from silence, from a standing decision, or from an earlier chunk's waiver.

## Light-Path Bookkeeping

For a chunk running the light path (`build, test, playtest` — no `close` step of its own), this
same `playtest` step also performs `close`'s bookkeeping once the Verified Checklist is
confirmed: `build/close.md`'s `## Bookkeeping Sequence` (verified-hash capture, provenance record,
Status write order, decision rollup, ledger reconciliation, and terminal lock release to
`Session Lock: none`), the exact **six-item** sequence `state-machine.md` "Step Names (exact,
light path — trivial chunks)" lists. It does **not** detail the sketch tail: tail re-derivation is
`close`'s user-gated `## Sketch-Tail Delta Gate`, which the light path does not run
(`build-chunk.md` Step 1's lazy tail-entry detailing covers any undetailed tail entry instead).
After the sequence, the light path ends exactly as a full close does, with `build/close.md`'s
`## The Done Gate`: commit, verify, and `npx boardsmith verify --check --chunk <slug>` as the last command.

## If the Human Reports Issues

Any deviation the human reports during the script — something that didn't work as expected,
looked wrong, or surfaced an idea for later — is not resolved here. It is handed to
`build/revise.md`'s triage. If the human confirms the whole script clean, a full-ceremony chunk
goes to `build/close.md`.
