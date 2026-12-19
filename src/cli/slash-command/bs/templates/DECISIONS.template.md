# Decisions

<!-- "state-machine.md" in this file refers to the bs- skills' shared reference file, installed
     alongside the bs- skills themselves (the skill instructions state its installed location).
     Decision: it is NOT copied into the game project — a copy would drift from the shipped
     authority; the skills resolve the reference. -->

<!-- This is an append-only ledger of implementation decisions: data-model choices, naming,
     and invariants. Unlike RULINGS.md (which records designer/rules-interpretation calls
     against the rulebook), this file records engineering decisions about how the rules are
     represented in code — the kind of thing a future contributor needs to know before they
     "fix" what looks like a bug but is actually a deliberate invariant.

     WHO WRITES HERE:
     - The `ask` step, recording each chunk's interpretation and every default it took instead
       of stopping to ask (build/ask.md "The Write Sequence"). These carry
       `- Designer review: pending` until the designer reviews them in one batch at the next
       blocking playtest (build/playtest.md "Reviewing the Decisions").
     - The `build` step, as data-model/naming/invariant decisions are made while implementing
       a chunk.
     - The `close` step, as a rollup — summarizing/confirming the decisions the chunk actually
       shipped with, in case build-time notes drifted from the final implementation.

     Sessions fill this ledger, never restructure it. Entries are append-only — never edit or
     delete a prior entry, even if a later decision supersedes it (supersession is itself a new
     entry that references the one it supersedes).

     SUPERSESSION TAKES TWO WRITES, one on each entry: the new entry says "Supersedes Decision M."
     in its Decision, and the old entry gets one line added in place, `- Superseded by: Decision N`.
     A decision the code no longer honours is superseded this way the moment the code changes;
     left unmarked, the next chunk cites it as authority.

     The only sanctioned edits to a prior entry are the `- Superseded by:` line, filling a
     `- Designer review: pending` line once with the designer's verdict, and correcting a
     cited file in place: a path or line range that names the wrong file is fixed where it
     stands, since it points at the evidence and is not the decision. The decision and its
     reasons stay as written.

     CHECKED AS CODE: `boardsmith-pipeline ledger-check` fails on a decision number used twice (take the
     next unused number, never reuse one), on a "Supersedes Decision M" whose Decision M lacks the
     `- Superseded by:` line, and on either naming a decision that does not exist. -->

<!-- PARSE CONTRACT (TMPL-02): this file must contain, in order: this H1, the "## Ledger"
     heading, and (once populated) entries each carrying Decision / Rationale / Invariant. If
     this file exists but "## Ledger" is missing, a resuming session STOPS and asks the user —
     it never guesses the intended state. See state-machine.md "Cold-Resume Parse Contract". -->

## Ledger

<!-- Each entry is a numbered "### Decision N" section with exactly these fields:
     - Decision: the data-model / naming / invariant choice itself
     - Rationale: why this representation was chosen over an alternative
     - Invariant: the specific invariant this decision establishes (what must always hold true
       elsewhere in the codebase because of this choice) — or "n/a — naming only, no invariant"
       if the decision is purely a naming convention with no enforced invariant
     - Designer review (on entries the `ask` step writes): `pending` until the next blocking
       playtest, then filled once: `approved at <checkpoint chunk> playtest` or
       `rejected at <checkpoint chunk> playtest — fix chunk <slug>`. A rejected decision is
       superseded by the fix chunk's own decision when that chunk lands.

     Example shape (illustrative only — not real content, delete-and-replace guidance stays):

     ### Decision 1
     - Decision: Money is a plain `number` property on `Player`, not a dedicated `Wallet` element.
     - Rationale: Money never needs to be a targetable/movable board element (no piece
       represents it, no action selects "the money" as a target) — a plain property is simpler
       and avoids an element with no meaningful selection surface.
     - Invariant: `player.money` is always a non-negative integer; any action that would reduce
       it below zero must be rejected before it mutates state, not clamped after.

     ### Decision 2
     - Decision: Board spaces are indexed 0-39, with index 0 = GO.
     - Rationale: Matches the rulebook's own space numbering exactly, so citations in
       RULINGS.md/CHUNK.md that reference "space 12" need no translation layer.
     - Invariant: Space traversal always computes `(currentIndex + steps) % 40`; no code path
       may special-case wraparound past space 39 back to 0.
     - Superseded by: Decision 3

     ### Decision 3
     - Decision: Board spaces are indexed 1-40, with index 1 = GO. Supersedes Decision 2.
     - Rationale: The move-counting UI shows the space number the rulebook prints, and a 0-based
       index leaked into every label as an off-by-one.
     - Invariant: Space traversal always computes `((currentIndex - 1 + steps) % 40) + 1`; no code
       path may special-case wraparound past space 40 back to 1.
-->
