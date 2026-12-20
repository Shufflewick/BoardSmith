# Rulebook Index — <!-- game name -->

<!-- Copy this file to `rulebook/INDEX.md` and fill its placeholders; never edit the shipped
     template itself. On the rulebook path `boardsmith init --rulebook` (`npx --no-install boardsmith-pipeline
     ingest-archive`) writes this same shape, so only the interview path copies this file. -->

<!-- This is the rulebook slice index: the first file a designer reads to understand what
     ingest produced. It is written at ingest Step 3 (Synthesis) from subagent-returned
     summaries only, never by re-reading a slice, and is updated by later steps (e.g.
     /bs-insert-chunk) that add slices. -->

<!-- PARSE CONTRACT: this file must contain, in order: this H1, the four header
     lines ("Edition:", "Source:", "Source hash:", "Transcribed:"), the "## Open Rules Gaps"
     heading, the "## Slices" heading, and the "## Term → Slice" heading. These three headings
     are LITERAL TEXT: they are never reworded, abbreviated, translated, or given a
     parenthetical suffix appended after the heading text. Fill the placeholders beneath each
     heading; do not rename the heading itself.
     `/bs-check-status` and every chunk's term→slice sweep parse the "## Slices" and
     "## Term → Slice" tables by these exact heading strings -- a renamed heading breaks both. -->

Edition: <!-- The edition/printing, from the `edition` field the opening-pages transcription
     subagent returns. If the rulebook states no edition, write exactly
     "not stated in the rulebook". IMPORTANT: "unpublished — designer statement" is the
     INTERVIEW PATH's value (no source rulebook at all) -- it must NEVER appear on this
     (rulebook) path, where a source file exists. -->

Source: <!-- The in-project archived path, exactly "rulebook/source/<original-filename>" --
     never an external absolute path (e.g. never "/Users/..." or "~/..."), and written only by
     `npx --no-install boardsmith-pipeline ingest-archive`. On the interview path, "not applicable — no source rulebook
     (interview path)". -->

Source hash: <!-- The bare 64-hex-character SHA-256 of the archived file, written only by
     `npx --no-install boardsmith-pipeline ingest-archive`. On the interview path, "not applicable — no source rulebook
     (interview path)". -->

Transcribed: <!-- The ISO date (YYYY-MM-DD) of this ingest session. -->

<!-- All four lines above are ALWAYS present -- a line is never dropped, never left blank, and
     never deleted. When a value is genuinely unknown, write the line with an explicit stated
     value (e.g. "not stated in the rulebook"), never omit it. -->

## Open Rules Gaps

<!-- MACHINE-OWNED. Do not write between the fences below, and do not move or delete them.
     `npx --no-install boardsmith-pipeline ingest-gaps`, run by the `pre-commit` hook `boardsmith init` installs, fills
     this section with every `Named-but-undefined` line in the slice files, not deduplicated,
     and `_None._` when there are none. `npx --no-install boardsmith-pipeline ingest-check` fails if the fences are gone.
     It reports what transcription MARKED as named-but-undefined, not every gap the rulebook
     has. -->

<!-- boardsmith:gaps:begin -->
_None._
<!-- boardsmith:gaps:end -->

## Slices

<!-- One row per rulebook slice file, built as slices are written -- never by re-reading a
     slice back. -->

| Slice | Pages | Covers |
|-------|-------|--------|
<!-- | 02-solo-variant.md | p.5-6 | Solo mode setup and scoring adjustments | -->

## Term → Slice

<!-- Built from the accumulated `citedTerms[]` lists the transcription subagents (or the
     interview path) return -- never by re-reading slice files. Uses the rightwards arrow
     U+2192 in the heading above, never the ASCII "->" digraph. -->

| Term | Slice(s) |
|------|----------|
<!-- | Overtime | 03-scoring.md, 02-solo-variant.md | -->
