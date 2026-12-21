---
name: bs-insert-chunk
description: Add, reorder, split, or remove a chunk in a BoardSmith game's sketch, re-validating dependency order and flagging citation overlaps with closed chunks. Use when the designer wants to reshape the plan.
---

# `/bs-insert-chunk` — Reshape the Sketch

This file is an EDITOR of `SKETCH.md`/`CHUNK.md` state: it reads those state files directly and
performs the citation-overlap diff below INLINE, in the context that edits, never in a further
subagent. `state-machine.md` and `templates/*.template.md` own the rules it applies; cite them,
never restate them.
This skill FLAGS overlaps; it does not trigger revise rounds, re-investigate a chunk, or dispatch
a redteam round itself — those remain `/bs-build-chunk`'s job.

Run any time the designer wants to add, reorder, split, or remove a chunk from the sketch.

## Typed by the Designer

The designer's session writes no file (`${CLAUDE_SKILL_DIR}/../bs-shared/routing.md` "The
Designer's Session Writes No File"). So when the designer typed `/bs-insert-chunk`, this session
runs Steps 0a and 0, works the reshape out with the designer through operations (a) and (b), which
only read, and once they agree dispatches the `judgement` role's agent, with the reshaped chunk's
slug as the work package, handed the resolved absolute path of this file and the agreed reshape
in the designer's words. The brief says Steps 0a and 0 and the lock check have run and the
designer agreed the reshape, so the agent skips them, runs operations (a) to (e), and makes the
writes; if it finds anything that needs the designer (a dependency violation, a mandated chunk the
reshape would break, a live lock that appeared since), it writes nothing and returns that. This
session relays what it returns and prints the Close step's next command. Dispatched (by
`/bs-build-game`, or by this hand-off), the agent does everything below itself. A reshape is one
piece of work, on the `insert-chunk-<slug>` branch the dispatching session makes from `main`
before the dispatch, and the agent lands it at Close (`${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md`
"Branches and Landing").

## How to Talk to the Designer

Everything the designer reads follows `${CLAUDE_SKILL_DIR}/../bs-shared/reporting.md`. In short:
lead with what they need to do, or say plainly that there's nothing; describe the plan change in
terms of what the game will and won't do, not in terms of sketch state; keep internal ids, file
paths, status spellings, and step names out of the body; never narrate bookkeeping. A citation
overlap is reported as what it means for their game ("this overlaps something you already tested —
you may need to play that part again"), never as a raw diff.

## Model Routing

Which role does each piece of work, when review may start, and what happens when a step fails:
`${CLAUDE_SKILL_DIR}/../bs-shared/routing.md`, the one authority.
In the designer's session nothing is written by hand: `${CLAUDE_SKILL_DIR}/../bs-shared/routing.md`
"The Designer's Session Writes No File".
On entry, run `npx --no-install boardsmith-pipeline agents-check` before this skill dispatches anything,
and stop if it refuses (`${CLAUDE_SKILL_DIR}/../bs-shared/routing.md` "Before the First Dispatch").

A sketch reshape touches the plan the designer approved, so under `/bs-build-game` it is
dispatched as the `judgement` role's agent, with the work package the reshaped chunk's slug.

## Step 0a: Layout Check on Entry

Before anything else, run:

```bash
npx --no-install boardsmith-pipeline doctor
```

Every design artifact this skill reads — `SKETCH.md`, `chunks/<slug>/CHUNK.md`, `ASSETS.md`,
`RULINGS.md`, `rulebook/` — lives under the project's `design/` directory, and every path named in
this file is written relative to it (see `${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md`
"Project Layout"): prepend `design/` whenever you actually Read one. `doctor` exits non-zero when
an artifact is still loose in the project root, which is the layout every game built before
`design/` existed has. On a non-zero exit run `npx --no-install boardsmith-pipeline doctor --fix` — it moves everything
into place with `git mv` and deletes nothing — then continue. Never hand-move these files.

## Step 0: Consistency Check on Entry

On entry, before any other work, run the consistency check described in `${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md`
("Consistency Check (every bs- entry point, before proceeding)"). Use literal `ls <file>` checks
in the current directory, never `**/glob` patterns. Report any problems found and confirm with the
user how to proceed before continuing — this skill never silently repairs a problem it finds
outside the scope of the reshape it was asked to perform.

**Live session-lock check (this skill WRITES state, so it must resolve a live lock).** The
consistency check's lock item (`${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md` "Consistency
Check" item 4) only detects a *stale* lock (>24h). If the `SKETCH.md` `Session Lock:` note
names ANY chunk and the lock is NOT stale, warn the user and STOP for their decision before writing
anything, never silently clobbering it (`${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md`
"Session Lock"). The condition is deliberately broad, not limited to a chunk this reshape touches,
because this reshape rewrites the whole `## Ordered Chunk List` and can overlap any live
session's SKETCH.md write. Never touch, take, refresh, or clear the lock — only read it and warn.

## The Operations

Every reshape (add, reorder, split, remove) runs all of the following, in the order shown. The
letters are stable ids, not a write sequence: (e) is listed before (d) because that is the write
order ("Write Order" below).

**(a) Dependency-order re-validation.** Compare the moved/new chunk's `- Citations:` (from its
SKETCH.md entry) — or, if it is already detailed, its `## Interpretation` citations (from
`chunks/<slug>/CHUNK.md`) — against the ordered positions of chunks covering the same rulebook
section. A chunk that cites rules a not-yet-`verified`/`verified (user-waived)` chunk covers is a
dependency-order violation — name it concretely and propose the minimal prerequisite.
**Negotiation posture:** the user's ordering wins unless a hard dependency is violated, in which
case name the dependency concretely and propose the minimal prerequisite (same posture
`ingest-rules.md`'s Step 6 Approval Gate uses).

The same operation keeps the sketch's `- Depends on:` lines true (`ingest/sketch-derivation.md`
"The `Depends on:` Line"): a new or split entry gets one naming the chunks it builds on, a removed
chunk is taken out of every line that named it (its dependents now depend on what it depended on),
and a reorder never places a chunk above one it depends on. These lines are what
`npx --no-install boardsmith-pipeline parallel-check` reads, together with the same citation set operation (b) below
intersects, to decide which chunks may be built at the same time; an entry missing its line is
never built beside another.

Fold in the `## Mandated Chunks` invariant guard here (`${CLAUDE_SKILL_DIR}/../bs-shared/templates/SKETCH.template.md`
"## Mandated Chunks"): a reshape must never leave the sketch without all three
mandated chunks, and must never change their required positions. Apply ONE consistent rule to every
mandated chunk — reject both any `remove` targeting it AND any `reorder` that displaces it:
- The core-event-loop chunk (the first chunk) must remain present AND stay at position one — reject
  any remove targeting it and any reorder that moves it off position one.
- The game-end/scoring/winner-determination chunk must remain present — reject any remove targeting
  it.
- The final-acceptance chunk must remain present AND stay the last entry (the tail) — reject any
  remove targeting it and any reorder that moves it off the tail.

`remove` is one of the four reshape types operation (e) performs (add / reorder / split / remove),
so a "remove the final-acceptance chunk" or "remove the core-event-loop chunk" request is a
reachable delete path this guard must block — not merely a reorder. Removing a mandated chunk is permitted ONLY when the user explicitly
replaces it with another chunk serving the same mandated role in the same required position — never
as a silent drop. Flag any violation concretely rather than allowing the reshape to silently break a
mandated structural invariant.

**(b) Closed-chunk citation-overlap diff.** For each CLOSED chunk (`Status` reads `verified` or
`verified (user-waived)` — `${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md` "Status Enum (exact)"), union its `## Interpretation`
citations with its `## Newly Discovered Citations` citations (both sections of `chunks/<slug>/
CHUNK.md`, `${CLAUDE_SKILL_DIR}/../bs-shared/templates/CHUNK.template.md`) into one citation set. Intersect that set with the new/edited chunk's citations. Flag
every overlap by name, in the plan's own example shape: "chunk `movement` implemented
05-movement.md; your insertion also cites it — that chunk may need a revise round." This
operation only flags — resolving an overlap (a revise round) is a later `/bs-build-chunk` session's
job, not this skill's.

**(c) Stale-marking.** For any already-DETAILED PENDING chunk — it has a `chunks/<slug>/`
directory and its Status is not `verified` or `verified (user-waived)` — that the sketch change
invalidates, set that `CHUNK.md`'s `Status:` line to `stale — re-derive before build` (byte-exact,
em-dash). Only the `Status:` line changes; the rest of the chunk's content (Interpretation,
Redteam Rounds, Findings Ledger, etc.) is preserved untouched, never wiped. `build-chunk.md`
already documents the consumer side of this marker (a chunk whose Status reads `stale — re-derive
before build` stops routing rather than being resumed as an ordinary pending chunk) — this skill
is the PRODUCER of that marker; it does not restate the consumer behavior.

**(e) Ordered Chunk List edit — the reshape itself.** Actually add / reorder / split / remove the
entry in `SKETCH.md`'s `## Ordered Chunk List` (`${CLAUDE_SKILL_DIR}/../bs-shared/templates/SKETCH.template.md` "## Ordered Chunk
List"). This is the entire point of the skill and must never be left implicit or skipped. It lands
in the same `SKETCH.md` write as the version bump (operation d). Never bump the version stamp
without rewriting the list.

**(d) Version-stamp bump.** Increment `SKETCH.md`'s `Sketch Version: N` field to
`N+1` (see `${CLAUDE_SKILL_DIR}/../bs-shared/templates/SKETCH.template.md`'s `Sketch Version:` field and its inline comment: "Bumped
by `/bs-insert-chunk` on every structural change to the ordered chunk list"). This is what lets a concurrently resumed
`/bs-build-chunk` session detect that the sketch changed under it. Preserve the adjacent
`Session Lock:` line exactly as found — this operation never touches the lock.

## Write Order

Per `${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md` "Write Order": `CHUNK.md` edits
(operation c) land first, then one `SKETCH.md` write carrying the `## Ordered Chunk List` edit
(operation e) and, last, the `Sketch Version:` line (operation d).

## Close

After all operations land, commit them and land the `insert-chunk-<slug>` branch on `main`
(`state-machine.md` "Branches and Landing"). Then print the exact next command: most reshapes end with
`/bs-build-chunk` (to continue building), but if more reshaping is queued in the same
conversation, the next command is another `/bs-insert-chunk`.
