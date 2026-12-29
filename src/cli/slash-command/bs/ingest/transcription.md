# Transcription — Fan-Out Subagent Dispatch

This is the written-rulebook input path: the orchestrator (`ingest-rules.md` Step 2) delegates
here when the designer has a rulebook (PDF/images/text) to transcribe. The project scaffold
(`ingest-rules.md` Step 1) has already run — every `rulebook/NN-topic.md` write below targets
the scaffolded project directory the session is now inside, never its parent.

The orchestrator never reads the rulebook or re-reads whole slices, here more than anywhere:
`ingest-rules.md` "Context-Economics Hard Rule".

## Who transcribes — read this before choosing

**Slices are always written by a dispatched subagent, governed by
`${CLAUDE_SKILL_DIR}/../bs-shared/ingest/transcription-subagent.md`.** That subagent reads the
contract first, in full, as an actual file read. There is no path where slices get written from a
recollection of what a transcription prompt looks like, and no path where this session writes one:
rulebook transcription is always dispatched (`routing.md` "When to Delegate and When to Write
Directly").

- **Rulebook of 4+ pages → fan-out.** Dispatch one subagent of the `judgement` role per page
  range, as below. Context economics require it: the orchestrator cannot hold a long rulebook and
  still run the rest of the skill.
- **Rulebook of 1-3 pages → one dispatch.** Dispatch one subagent of the `judgement` role for
  the whole document, its range being every page, with the same pointer block below. At that size
  fan-out buys nothing, but the dispatch still does: it carries the token, so the contract, not a
  memory of it, reaches the transcriber. This session never opens the rulebook to transcribe it.

## Fan-Out Dispatch (4+ pages)

Divide the rulebook into page ranges (e.g. pp. 1-8, 9-16, 17-24, ...) sized so each subagent's
read stays bounded regardless of total rulebook length. **When `rulebook/INDEX.md` records more
than one document** (the `Source:` header plus each row of `## Additional Sources`: a companion
reference, a separate card list), divide and dispatch EACH document the same way. A range is
always pages of one document, and every dispatch names that one document. The total page count needed to divide
the ranges comes from the user or from file metadata (a file listing for page images, PDF
metadata for a PDF) — never from opening the rulebook content itself. Dispatch one subagent per
page range, in parallel where the harness allows it,
each as the agent `npx --no-install boardsmith-pipeline agent judgement` names (`routing.md`), with `Work package:
ingest-rules` as its prompt's first line and a `### Dispatch N` entry (`Work: transcribe <document> pp. <N>-<M>`) in
`design/run-log/ingest-rules.md`. **The subagent writes the slice files itself** — the transcribed text never flows
back through the orchestrator's context.

**Do not compose, restate, or summarize the transcription contract in the dispatch prompt.** The
contract lives in `${CLAUDE_SKILL_DIR}/../bs-shared/ingest/transcription-subagent.md`; the
subagent reads it directly. Each dispatch prompt is short, and carries only the four
substitutions the subagent cannot know on its own:

```
BS-DISPATCH-V3

Read `${CLAUDE_SKILL_DIR}/../bs-shared/ingest/transcription-subagent.md` in full and follow it
exactly.

Your page range: {N}-{M}
Rulebook path:   {rulebookPath}
Source record:   {sourceRecord}
Write slices to: design/rulebook/
```

`Write slices to:` is a per-dispatch substitution, not a constant — it is the one place a real
on-disk path appears rather than a design-relative one, because the subagent has no project
context to resolve it against. This ingest path always fills it with `design/rulebook/`; the verify orchestrator (`bs/verify/*.md`) is the other caller of this
same contract and fills it with a staging path instead.

**The `BS-DISPATCH-V3` token is required and the subagent validates it.** A dispatch without it is
rejected unread. A prompt composed from memory reproduces a superseded contract that drops
`Visual (p.N):`; you cannot produce the token from memory, so carrying it is the proof you copied
this block rather than recalled one. Copy the block; do not retype it, and do not "simplify" the
pointer back into an inline copy of the contract: a retyped contract loses parts in transit, and
a pointer cannot.

Fill `{rulebookPath}` with the actual path to the PDF/image files/text and `{N}`-`{M}` with the
range — a fresh-context subagent has no inherited knowledge of where the source lives. Fill
`{sourceRecord}` with that same document as `rulebook/INDEX.md` records it: the `Source:` header
value for the rulebook, or the `## Additional Sources` row for any other document
(`rulebook/source/<file>`; a `\|` in that row stands for a `|` in the file name). The subagent writes it as each slice's `Source:` line, which is how
every later step knows which document a slice's `p.N` citations belong to.

**Edition (opening-pages range only):** for the subagent assigned the rulebook's first pages,
append this line to the dispatch prompt above — it is not part of the base dispatch, so the other
ranges never return it:

```
You own the rulebook's opening pages: additionally return the top-level `edition` field
described in the contract.
```

If it comes back null, the orchestrator asks the user. Step 3's synthesis record writes it as a
header line in `rulebook/INDEX.md` (e.g. `Edition: 2nd edition, 2019 printing`) so every later citation is anchored to the exact text that was transcribed. On
the interview path the line reads `Edition: unpublished — designer statement`.

**Slice numbering is page-anchored** (specified in `ingest/transcription-subagent.md` section 1)
because it is self-allocating: parallel ranges never collide on a prefix and the files sort in
page order with no coordination between subagents. Do not substitute a sequential "numbering base"
scheme — the orchestrator cannot know a range's section count before dispatching the next range,
so sequential bases duplicate or go out of order under parallel dispatch.
`rulebook/00-visual-survey.md` is reserved for the orchestrator's Step 3 visual identity
survey — page numbering starts at 1, so no slice can collide with it. (The interview path
numbers by question group instead — see `ingest/interview-fallback.md` "Output Re-Target";
the two paths are mutually exclusive, so the schemes never mix in one project.)

## Per-Rulebook-Section User Confirmation

Confirmation is batched per-section (per rulebook section), not per page and not one bulk gate
for the whole rulebook. As each section's `sectionSummary` lands, present it to the user:

> "Here's what I read on pages {N}-{M} ({section name}) — does this match your understanding of
> the rule?"

Wait for confirmation before moving to the next section's summary, and never accumulate several
sections' worth of confirmations into a single end-of-rulebook checkpoint. If the user corrects a
specific line or detail, read and fix the cited lines in the already-written slice yourself;
dispatch a follow-up subagent of the `judgement` role only if the correction requires re-reading
the source pages or rewriting a whole section. Never re-read the whole slice or source, and never
hold unconfirmed transcription text in your own context awaiting confirmation.

**Every subagent return carries a `nextStep` field. Act on it.** When the last section is
confirmed, do not continue from memory. Re-open `${CLAUDE_SKILL_DIR}/../bs-ingest-rules/SKILL.md` and re-read Step 3
as an actual file read before taking any Step 3 action (`ingest-rules.md` Step 3 says why).
Leaving this loop is the highest-risk handoff in the skill.

## Orchestrator Records (never writes slices, never re-reads them)

The subagents write every `rulebook/NN-topic.md`; the orchestrator only accumulates the
summary fields. For each confirmed section:

1. Record `slicePath` against the section so INDEX entries and sketch citations can point at it.
2. Accumulate `citedTerms[]` into the running term → slice-file map that becomes
   `rulebook/INDEX.md`.
3. Accumulate `componentMentions[]` (with aspect ratios) into the running component inventory
   that seeds `ASSETS.md` (see `templates/ASSETS.template.md` for the ledger shape this
   feeds — cite it, do not restate its columns here).
4. Accumulate `visualEvidence[]` into the running visual identity survey, which Step 3 item 6
   in `ingest-rules.md` writes to `rulebook/00-visual-survey.md`.
5. Accumulate `variants[]` for the sketch's "Variants (deferred)" listing (`ingest-rules.md`
   Step 3).

Interpretation is not the transcription subagent's job; it is the orchestrator's and, later,
`bs-build-chunk`'s. These fields feed Step 3 (Synthesis) in `ingest-rules.md`.
