# Investigate — Claims-List Interpretation (BUILD-02)

Referenced by `build-chunk.md` Step 2 (`investigate`, first of the `{investigate, redteam, ask}`
session step group — see `state-machine.md` "Session Handoff Seams"). This is the interpretation
engine of the build-chunk pipeline: it turns a chunk's cited rulebook slices plus the project's
accumulated ledgers into a numbered, citation-backed claims list and an explicit
hidden-information visibility declaration — the input `redteam.md` independently reviews and
`ask.md` presents to the user. Mirrors `ingest/transcription.md`'s fan-out-dispatch idiom.

## Context-Economics Hard Rule (restated here — this is where the temptation is strongest)

**The orchestrator never reads the chunk's cited slices, the INDEX-discovered slices,
RULINGS.md, DECISIONS.md, the required BoardSmith docs, or DESIGN.md itself.** Every fact the
orchestrator needs about this chunk's rules content comes from the structured summary the
subagent returns, plus ONE sanctioned state-file read: after the subagent finishes, the
orchestrator reads CHUNK.md's `## Interpretation` and `## Visibility Declaration` sections
(CHUNK.md is a state file; reading state files is the orchestrator's job — see
`build-chunk.md`'s Context-Economics Hard Rule) so it can embed the numbered claims list in the
redteam dispatch prompts and restate it at the ask step. The same sanctioned channel covers all
the chunk-state sections the group-1 steps consume — at the ask step it extends to CHUNK.md's
`## Redteam Rounds`, the persisted round record the gate reads (see `build-chunk.md`'s
Context-Economics Hard Rule). That bounded read — one chunk's state,
never the slices, docs, or ledgers behind it — is NOT the failure mode this rule guards
against. The failure mode is re-opening the chunk's *sources* to "double-check" the subagent's
work: that silently reintroduces the exact context-exhaustion problem the fan-out design exists
to avoid. If something looks wrong in a returned summary or in the written claims, dispatch a
narrower follow-up subagent of the `judgement` role, the role of the investigate it follows up
(`routing.md`), or ask the user — never fall back to reading the chunk's sources yourself.

## Required Reading (cite verbatim — do not re-derive)

This step is the permanent, durable owner of the doc-reading discipline `ingest/scaffold.md`
handed off ("this scaffold step's concern is limited to... `/bs-build-chunk`'s own `investigate`
step owns the full required-reading discipline for chunk work"). Every investigate dispatch
names, by exact filename, the docs relevant to this chunk:

- `node_modules/boardsmith/docs/getting-started.md`, `node_modules/boardsmith/docs/rules.md`,
  `node_modules/boardsmith/docs/kit.md`, `node_modules/boardsmith/docs/ui.md` and
  `node_modules/boardsmith/docs/testing.md` — always. The game is written with `boardsmith/next`:
  rules in `src/rules/index.ts`, the board in `src/ui/Board.vue`, tests through `table(...)`.
- `node_modules/boardsmith/docs/bots.md` — when the chunk gives the game a bot.
- `node_modules/boardsmith/docs/tutorials.md` — when the chunk writes the game's tutorial.
- `node_modules/boardsmith/docs/persistent-worlds.md` — when the game is a persistent world
  (`boardsmith.json` `backend` is `"world"`).
- For a real-time game (`boardsmith.json` `backend` is `"realtime"`, chosen as `realtime.md`
  "Choosing the Backend" says), `node_modules/boardsmith/docs/realtime-games.md` in place of `rules.md`, `kit.md` and `ui.md`.
- `DESIGN.md` and the theme file it names — for `ui: touches` or `ui: major` chunks. (`DESIGN.md`
  is written by the design session after ingest, which is why `ingest/scaffold.md` could not
  name it.)

Also carry `build/build.md`'s "## Boundaries" rule forward into this chunk's interpretation:
`node_modules/boardsmith` is the client's BoardSmith, an installed copy or a link to their
checkout — READ-ONLY, never patched. Any interpretation this step writes stays inside the game's own project source; it
never proposes a fix that lives under `node_modules/boardsmith`.

## Inputs to Read

A fresh-context subagent of the `judgement` role (`routing.md`) reads, for this chunk:

1. The chunk's cited slices — the `rulebook/NN-topic.md` files this CHUNK.md already cites.
2. INDEX-discovered slices — search `rulebook/INDEX.md` for this chunk's key terms and read any
   additional slice the search surfaces that isn't already cited.
3. `RULINGS.md` — rulings outrank the rulebook; the rulebook plus `RULINGS.md` together form the
   composite source of truth (`state-machine.md` "Rulings Outrank Rulebook").
4. `DECISIONS.md` — prior house-rule/design decisions this chunk must stay consistent with.
5. The Required Reading docs above, resolved for this chunk's tags.
6. `DESIGN.md` — for `ui: touches|major` chunks only.

## Fan-Out Dispatch

Dispatch one fresh subagent as the `judgement` role's agent (`npx --no-install boardsmith-pipeline agent judgement`),
recorded as a `### Dispatch N` entry in the chunk's run log. Fill `{gameName}`, `{slug}`, the
resolved slice paths, and the resolved doc list from above; a fresh-context subagent has no
inherited knowledge of where this chunk's sources live:

```
Work package: {slug}

Investigate the rules interpretation for {gameName}, chunk "{slug}". Read the following, issuing
the reads together rather than one after another (none depends on another):
  - Cited slices: {citedSlicePaths}
  - INDEX-discovered slices (search rulebook/INDEX.md for this chunk's key terms): any
    additional slice the search surfaces
  - RULINGS.md (rulings outrank the rulebook — read it as the composite source of truth
    together with the slices above)
  - DECISIONS.md
  - {resolvedDocList} (node_modules/boardsmith/docs/getting-started.md, rules.md, kit.md, ui.md
    and testing.md, and any of node_modules/boardsmith/docs/bots.md / tutorials.md /
    persistent-worlds.md that apply to this chunk)
  - DESIGN.md (only if this chunk's `## ui:` tag is touches or major)

WRITE directly into this chunk's CHUNK.md — do not return this content, write it yourself:
  1. `## Interpretation` — a numbered list of factual claims this chunk's design rests on. EVERY
     claim carries the exact source passage it rests on and where that passage is, in this
     shape (one or more quote + Source pairs per claim):

       3. **Ties go against combatant 1.** Any explanation you need.
          > Ties favour combatant 2: an equal roll sends damage to combatant 1.
          Source: rulebook/08-combat.md §"The exchange"

     A claim is any line that starts with its number (`3. `); bold is optional, and every such
     line is a claim that owes its quote. Copy the quote character for character from the file you have open — never from memory,
     never paraphrased, and at least 3 words. A `Source:` path that names a design record (`rulebook/...`, `RULINGS.md`,
     `chunks/...`) or climbs out of design/ (`../src/...`) is read from design/; any other path
     (`src/...`, `tests/...`, `design/NOTES.md` for a design file of your own) is read from the
     project root, the same way `ledger-check` reads it. Cite a Markdown source (a
     rulebook slice, RULINGS.md, DECISIONS.md) by its heading, `§"<heading text>"`, or by line
     range. Cite code by file and line: `Source: ../old/lib/combat.pm:101-135`. Cite BoardSmith's
     own source or docs from the installed package, the version this project runs:
     `Source: ../node_modules/boardsmith/src/next/undo.ts:40-52`, never
     `BoardSmith:src/...`, which names no file this project has. A claim about code this chunk
     replaces ("the draw path returns a loss today") stays quoted as it was: once build has
     changed the line, pin the location to a commit of this chunk that still has it, with
     `@<commit>` before the line location: `Source: ../src/rules/damage.ts@611dc8e:42`. The
     commit must be the chunk's base commit (the parent of its first `chunk-{slug}/` commit) or
     one of its own `chunk-{slug}/` commits, and the check reads the file there from git. When a
     quote is not at its unpinned location, `claim-quote-check` names the pinned location that
     still has it, if any; copy that.
     A claim resting on a slice line marked `Derived` or `Named-but-undefined` must say so
     explicitly, and a `Named-but-undefined` rule can only feed an open question, never a claim.
     If no passage in the sources backs something this chunk needs, it is NOT a claim: never
     invent the rule, the text or the numbers. Write it as an open question instead, listing
     every place you looked:

       Q1. **Does armour reduce healing?** The combat and healing sections do not say.
          Searched: rulebook/08-combat.md §"Armour"
          Searched: rulebook/09-healing.md §"Healing"

     Never write that the source is missing without those `Searched:` lines: a gap you did not
     show is a gap nobody can check. Append new claims after any already present — never
     renumber existing claims (CHUNK.template.md's parse contract). When you are done, run
     `boardsmith-pipeline claim-quote-check {slug}` and fix every claim it refuses before you return.
  2. `## Visibility Declaration` — what is hidden from whom, keyed to the claim numbers above
     (e.g. "claim 3: the drawn card is hidden from all other seats until played"). If this chunk
     has no hidden information, write that explicitly ("none — no hidden information in this
     chunk") rather than leaving the section blank.
  3. `## Newly Discovered Citations` — append any INDEX-discovered slice not already cited by
     the chunk, so the record shows what search surfaced beyond the original citations. Cite it
     by section or by line (`rulebook/<file>.md §"<section>"`, `rulebook/<file>.md:N-M`): a bare
     slice path claims the whole page, and `boardsmith-pipeline parallel-check` then keeps this chunk from
     running beside any chunk that cites another part of that page.

Do not restructure CHUNK.md's other sections. Fill only the three named above.

Return exactly: { claimsList (a short pointer/count summary, e.g. "7 claims written, see
## Interpretation"), visibilityDeclaration (the declaration text or a pointer to it),
newlyDiscoveredCitations (the list of any newly discovered citations, or empty) }
```

The subagent is the sole writer of `## Interpretation`, `## Visibility Declaration`, and
`## Newly Discovered Citations`. What flows back **through the return value** is the short
structured summary above — the subagent never hands the full claims text back through its
return. This is the same discipline that fixed `142-REVIEW-FIX.iter2.md`'s CR-03
("`sectionText` defeated context economics") — a subagent writes state directly; it does not
duplicate its output back through the orchestrator's context. The full claims text reaches
redteam and ask through a different, sanctioned channel: once this step completes, the
orchestrator reads CHUNK.md's `## Interpretation` and `## Visibility Declaration` (a bounded
state-file read — see the Context-Economics Hard Rule above) and embeds that text verbatim as
`{numberedClaimsList}` in the redteam dispatch prompts.

## Quoted Claims, Checked as Code

Every rule claim carries its exact quote and location, and a claim the sources do not back is an
open question (`Q<N>.`) that shows where it looked (the shape is in the dispatch prompt above).
`boardsmith-pipeline claim-quote-check <slug>` enforces this: it re-opens every cited location and refuses
a claim with no quote, a quote that is not at its citation, a location that does not exist, and an
open question with no `Searched:` line. It works the same for a rulebook-sourced project (cite a
heading) and a code-sourced one (cite file and lines).

The orchestrator runs `boardsmith-pipeline claim-quote-check <slug>` itself once the investigate subagent
returns, before checking off `investigate`, and before it fills that dispatch's run log Outcome.
A non-zero exit means the claims are not done, and the investigate (or re-investigate) dispatch
has failed at `judgement`: record its Outcome `failed` with the refusals in its Detail. The claims
get one retry at the `judgement` role (`routing.md` "When a Step Fails"): the same Work again,
`Retry of: Dispatch N` naming the refused dispatch, handed only the refusals, and it fixes each
quote or location, or turns the claim into an open question. Run the check again; if it still
refuses, stop and ask the designer, then the designer decides what happens to the claims. That
retry is the claims' one retry at `judgement`, so a red team round that then refutes them sends
the dispute to the designer too. Never check off `investigate`, and never dispatch redteam, while it exits
non-zero. Open questions go to `build/ask.md` as part
(b) questions; the agent never settles them by inventing a rule.

### Chunks Verified Before Claims Carried Quotes

A chunk verified before #289 has claims with no quotes. The one-time `boardsmith-pipeline
chunk-gate-transition` (`build/playtest.md` "Chunks Verified Before the Gates") records each such
claim with a hash of its text in `design/GATE-TRANSITION.md`, and from then on `claim-quote-check`
accepts it, reported `preGate`, while its text is unchanged. A repair or re-audit of such a chunk
owes quotes only for the claims it adds or changes: a claim appended by a re-investigate round
needs its quote like any new claim, and a recorded claim whose text was edited is refused until it
has one. Do not re-quote the recorded claims, and do not send the chunk back to investigate for
them. Before the transition is recorded, the check refuses every unquoted claim of a verified chunk
and names the command.

## Re-Investigate Round Behavior (redteam refuted-once path)

When `redteam.md` returns a refuted-once verdict on a claim, the re-investigate round (dispatched
at the `judgement` role again, the claims' one retry in `routing.md`) APPENDS a
new claim noting supersession of the objected claim — it does NOT renumber or silently rewrite
the existing numbered list. Concretely: if claim 7 is refuted with a specific objection and
re-investigation concludes the objection is valid, the subagent appends a new claim (e.g. claim
12) whose text states what claim 7 should have said and explicitly notes "supersedes claim 7 per
redteam objection," leaving claim 7's original text and number untouched in place. This keeps the
append-only philosophy that governs the Revision Rounds and Findings Ledger sections of
CHUNK.template.md consistent across every append-only section in the file — no numbered claim's
text is ever edited or removed once written; correction always takes the form of a new, later
claim that supersedes it.

## Orchestrator Records (one sanctioned CHUNK.md read; never the sources)

The investigate subagent writes every section named above; the orchestrator accumulates the
returned `claimsList`, `visibilityDeclaration`, and `newlyDiscoveredCitations` fields, then
performs the sanctioned bounded read of CHUNK.md's `## Interpretation` and `## Visibility
Declaration` to obtain the numbered claims list text it will embed in the redteam dispatch
prompts and restate at ask. Before that it runs `boardsmith-pipeline claim-quote-check <slug>` (see
"Quoted Claims, Checked as Code" above); a non-zero exit blocks the check-off. It never re-opens the chunk's sources — slices, docs, RULINGS.md,
DECISIONS.md, DESIGN.md — to verify the subagent's work. If a returned summary or the written
claims look incomplete or wrong, dispatch a narrower follow-up investigate subagent of the
`judgement` role rather than reading the sources to verify. Once the return is recorded, the orchestrator checks off
`investigate` on CHUNK.md's Step Checklist **before** dispatching redteam — every step persists
its completion to CHUNK.md before the next step starts (see `build-chunk.md` "Step Group 1
Dispatch"), so a cold resume never re-runs a completed investigate and appends a duplicate
claims list.

## Downstream Shape (cite, never restate)

The claims list this step writes into CHUNK.md's `## Interpretation` and `## Visibility
Declaration` feeds `build/redteam.md` — the 3 fresh-context adversarial reviewers (2 refuters + 1
coverage adversary) that independently check this interpretation next — and, once redteam
clears it, `build/ask.md`'s user-facing presentation. This file does not restate either
consumer's structure. The transport is the orchestrator: it reads the claims text from CHUNK.md
(the sanctioned state-file read above) and embeds it as `{numberedClaimsList}` in `redteam.md`'s
dispatch prompts; `ask.md`'s presentation restates the same text in designer language. The
redteam subagents themselves receive only raw slice paths plus the embedded claims list — they
never open CHUNK.md.
