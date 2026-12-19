# Sketch: <!-- game name -->

<!-- "state-machine.md" in this file refers to the bs- skills' shared reference file, installed
     alongside the bs- skills themselves (the skill instructions state its installed location).
     Decision: it is NOT copied into the game project — a copy would drift from the shipped
     authority; the skills resolve the reference. -->

<!-- Sketch entries below are DERIVED — each chunk's authoritative status lives in its own
     chunks/<slug>/CHUNK.md. On contradiction, CHUNK.md wins; this session logs the contradiction
     and repairs this file to match, never the reverse. See state-machine.md "Authority". -->

Sketch Version: 1
<!-- Bumped by /bs-insert-chunk on every structural change to the ordered chunk list below. -->

Session Lock: <!-- none | "<slug> @ <session-id> — locked at <ISO timestamp>" -->
<!-- A second concurrent session sees this lock note on entry and warns the user instead of
     silently clobbering the in-progress session's work. See state-machine.md "Session Lock".

     The ISO timestamp is ALWAYS produced by running `date -u +%Y-%m-%dT%H:%M:%SZ` at the moment
     the lock is taken or refreshed — never typed from memory, estimated, or otherwise fabricated;
     this is the only sanctioned source for the timestamp. `<session-id>` names which session
     holds the lock (any short session-scoped identifier generated once per session is fine) so
     the lock unambiguously names both which chunk and which session holds it.

     `none` is the released/no-lock value. A cleanly-closed chunk's `close` step sets this line
     back to `none` as its terminal write (see build/close.md's "Bookkeeping Sequence") — so a
     same-day session that later resumes a DIFFERENT next chunk finds no live lock here at all. -->

<!-- PARSE CONTRACT (TMPL-02): this file must contain, in order: "Sketch Version:", "Session Lock:",
     "## Player Counts", "## Design Session", "## Ordered Chunk List", "## Variants (deferred)",
     "## Ideas Backlog", "## Mandated Chunks". If any required heading is missing or malformed,
     a resuming session STOPS and asks the user — it never guesses the intended state. See
     state-machine.md "Cold-Resume Parse Contract". -->

## Player Counts
<!-- Min/max player counts and any per-count setup differences, recorded at ingest. -->

Min players: <!-- N -->
Max players: <!-- N -->
Per-count setup differences: <!-- e.g. "3-player variant removes the yellow deck", or "none" -->

## Design Session
<!-- The game's visual design is settled with the designer right after this sketch is approved and
     before the first chunk is built (ingest/design-session.md): five directions as throwaway
     mocks, the designer mixes and matches, and signs off. No game code is written until then.
     Every game builds its custom board from the first chunk, with the Action Panel always beside
     it. The status lives in DESIGN.md; this line is its derived pointer, like a chunk's. Any later
     change to DESIGN.md flips every chunk whose verified surface it re-styles (state-machine.md
     "Restyle Rule"). There is no silent "we'll re-verify later." -->

- Status (derived from DESIGN.md): <!-- pending | signed-off -->

## Ordered Chunk List
<!-- Keyed by stable slug, not ordinal position — reordering this list never breaks
     chunks/<slug>/ directory references. Only the next 2-3 chunks need full sketch-level detail;
     the tail stays at a coarser sketch-level description and is re-derived as a delta at each
     chunk's close gate. Each entry: what it builds, cited rulebook sections, a `ui:` tag
     (none|touches|major), a `Milestone:` flag (see below), a derived status pointer (copy
     chunks/<slug>/CHUNK.md's Status line — do not re-decide it here), and an outcome-based human
     test script (state outcomes, not gestures — "move a pawn one space; the board reflects it",
     not "click the pawn twice").

     Status-line grammar (exactly two forms, machine-distinguishable — see state-machine.md
     "Cold-Resume Parse Contract"):
     - Detailed entry: "- Status (derived from chunks/<slug>/CHUNK.md): <enum-value>"
     - Tail entry:     "- Status: proposed (sketch-level — no CHUNK.md yet)"
     No other Status-line form is valid in this file.

     Rules-Staleness-line grammar (a SIBLING derived pointer, never folded into the Status line
     above — see state-machine.md "Rules Staleness Marker"): a detailed entry additionally
     carries "- Rules Staleness (derived from chunks/<slug>/CHUNK.md): <clear | rules-stale —
     rulebook moved since this chunk was verified>", immediately after its Status line. Tail
     entries carry no Rules Staleness line at all — a tail entry has no chunks/<slug>/CHUNK.md
     to derive it from.

     Milestone-flag grammar (SKILLAUTO-01): every chunk entry — detailed or tail — carries a
     `Milestone:` line with exactly one of
     `none | core-loop | mid-build | scoring | animation | final-acceptance`. This flag is what
     state-machine.md's human-gate list, build/playtest.md's Verified Gate and `boardsmith-pipeline
     chunk-signoff` read to decide whether a chunk gets the human client-playtest stop — it is set
     explicitly HERE, at sketch-derivation time (see ingest/sketch-derivation.md), and approved by
     the designer with the sketch, never inferred at runtime. Only the checkpoints named in
     "## Mandated Chunks" below ever carry a non-`none` value; every other chunk is
     `Milestone: none`.

     Depends-on grammar (#294): every chunk entry — detailed or tail — carries a `Depends on:` line
     naming, comma-separated, the chunks whose work it builds on (their state, verbs, or rules), or
     `none`. This is the sketch's dependency graph. `boardsmith-pipeline parallel-check` reads it to decide
     whether chunks may be built at the same time; an entry without the line is treated as depending
     on every chunk before it, so it is only ever built in order.

     Citations grammar (#415): name the sections of a slice the chunk implements, comma-separated:
     `rulebook/<file>.md §"<section>"` (repeat `§"<section>"` after one path for several), where a
     section is a heading's text or a citation prefix without its page (`p.2, Designer Decisions >
     Economy:` is `§"Designer Decisions > Economy"`), or `rulebook/<file>.md:N-M` for lines. A bare
     `rulebook/<file>.md`, with or without a note after it, cites the whole page. `boardsmith-pipeline
     parallel-check` builds two chunks together only when they cite no section in common, so a
     whole-page citation of a page other chunks also cite keeps this chunk from running beside them. -->

### <!-- slug -->
- What it builds: <!-- one-line description -->
- Citations: <!-- rulebook section(s) -->
- Depends on: <!-- none | comma-separated chunk slugs -->
- ui: <!-- none | touches | major -->
- Milestone: <!-- none | core-loop | mid-build | scoring | animation | final-acceptance -->
- Status (derived from chunks/<!-- slug -->/CHUNK.md): <!-- proposed | approved | built | verified | verified (user-waived) | stale — re-derive before build -->
- Rules Staleness (derived from chunks/<!-- slug -->/CHUNK.md): <!-- clear | rules-stale — rulebook moved since this chunk was verified -->
- Test script (outcome-based): <!-- "move a pawn one space; the board reflects it" style description -->

<!-- Repeat one "### <slug>" block per chunk, in list order. Tail entries beyond the next 2-3
     chunks may omit Citations/Test script detail and stay at sketch-level. A tail entry has NO
     chunks/<slug>/ directory and NO CHUNK.md yet (ingest does not create stubs for the tail);
     its Status line uses exactly the sketch-level marker below, which exempts it from
     consistency-check item 1 (see state-machine.md "Consistency Check"). When the entry is
     detailed at a close gate, its directory + CHUNK.md are created and this Status line is
     rewritten to the derived form used above. Its Milestone flag carries forward unchanged. -->

### <!-- slug (tail entry, sketch-level only) -->
- What it builds: <!-- one-line description -->
- Depends on: <!-- none | comma-separated chunk slugs -->
- ui: <!-- none | touches | major -->
- Milestone: <!-- none | core-loop | mid-build | scoring | animation | final-acceptance -->
- Status: proposed (sketch-level — no CHUNK.md yet)

## Variants (deferred)
<!-- Out-of-scope-by-default variant/optional/advanced rules from the rulebook. Listed here so
     they are acknowledged and deliberately deferred, not silently dropped. -->

- <!-- variant name --> — <!-- rulebook citation -->

## Ideas Backlog
<!-- Fed by the revise step's triage category (b): "future scope" items surfaced during
     playtest that are real but out of scope for the current chunk. Append-only. -->

- <!-- idea, with source chunk if known -->

## Mandated Chunks
<!-- Every sketch must satisfy these structural requirements regardless of game specifics: -->

- The first chunk in the Ordered Chunk List above is always the core event loop.
- The sketch must contain a game-end / scoring / winner-determination chunk.
- The sketch must contain an animation chunk, after the game-end/scoring chunk and before the
  bot-opponent chunk (if any) and final acceptance: it builds the motion intents DESIGN.md
  records, once the screens and state changes are stable.
- The sketch must contain a final-acceptance chunk: the full game played start-to-finish, a
  coverage check confirming every non-variant rulebook slice was built, plus the design-QA/a11y
  audit (gated by any chunk tagged `ui: touches` or `ui: major`).

These chunks are the sketch's planned **checkpoints** (SKILLAUTO-01), where the run stops for the
designer to play the game: the core event loop (`Milestone: core-loop`), the mid-build
checkpoints (`Milestone: mid-build`, placed by ingest/sketch-derivation.md "Mid-Build
Checkpoints": after the first chunk of each major mechanic family lands, at most about one per
quarter of the chunk list), game-end/scoring (`Milestone: scoring`), animation
(`Milestone: animation`), and final acceptance (`Milestone: final-acceptance`). They are the ONLY
chunks that ever carry a non-`none` `Milestone:` value. Every other chunk entry's `Milestone:` line
MUST be `none`. These are the only chunks where a human client-playtest stop occurs by default, and
`boardsmith-pipeline chunk-signoff` refuses an automated sign-off for any of them that has visible UI — see
state-machine.md's human-gate list and build/playtest.md's Verified Gate.
