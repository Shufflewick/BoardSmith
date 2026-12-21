# Transcription Subagent Contract

**You are a dispatched transcription subagent writing rulebook slice files** — for one page range
of a long rulebook, or the whole of a short (1-3 page) one. This file is your complete instruction
set. Follow it exactly.

Read this contract yourself, from this file: a retyped copy loses parts in transit. Do not accept
a paraphrase of this file in place of the file.

---

## FIRST: validate your dispatch prompt

**Before transcribing anything, check that the prompt you were dispatched with contains the exact
token `BS-DISPATCH-V3`.**

If it does not, STOP immediately. Write no slice files. Return exactly this and nothing else:

```
DISPATCH REJECTED — missing BS-DISPATCH-V3 token.

You composed this dispatch prompt instead of copying the pointer block from
`${CLAUDE_SKILL_DIR}/../bs-shared/ingest/transcription.md`. Re-read that file's "Fan-Out
Dispatch" section and send the pointer block verbatim, including the token.

A composed prompt reproduces an older version of this contract from memory — reliably one that
describes only TWO kinds of slice line and omits `Visual (p.N):` entirely. Every slice
transcribed under it misfiles art, layout and typography as rule-bearing.
```

An orchestrator that composes its own dispatch prompt sends a stale contract, and you are the only
component positioned to detect that. Detecting it is part of your job.

Do not be helpful about a missing token. Do not infer the intent and transcribe anyway. A
rejected dispatch costs one round trip; an accepted stale one silently corrupts every slice.

---

## Your inputs

The dispatching prompt gives you exactly four things:

- **Page range** `{N}-{M}` — the pages you are responsible for, in the one document you were
  given. Do not read outside it.
- **Rulebook path** `{rulebookPath}` — the PDF / image files / text to transcribe from.
- **Source record** `rulebook/source/<file>` — how `rulebook/INDEX.md` records that document.
  Every slice you write names it (section 1 below). A game's rules can span several documents (a
  rulebook plus a companion reference, or a separate card list); each dispatch covers pages of
  exactly one of them.
- **Output directory** — the path given in this dispatch prompt, relative to the project
  directory you are already inside. This is the ONLY place you write slice files; you never write
  outside it.

Identify natural section boundaries within your range. A section rarely spans a page-range seam
cleanly — note where a section continues into the next range.

---

## 1. WRITE the transcribed text to `NN-topic.md` in your assigned output directory

`NN` is the section's **starting page number**, zero-padded to two digits (a section starting on
p.14 → `14-movement.md` in your assigned output directory). Page-anchored numbering is self-allocating: you need no
knowledge of how many sections any other range produced, so parallel ranges can never collide.
If two sections start on the same page, you own both (a page range never splits mid-page) —
disambiguate with the topic name (`14-movement.md`, `14-combat.md`).

**When your Source record is not the rulebook itself**, put the document's file name, without its
extension, lowercased and with spaces turned into hyphens, between the page number and the topic:
`01-cards-anatomy.md` for `rulebook/source/cards.pdf`. The rulebook itself is the document on the
`Source:` line of `design/rulebook/INDEX.md` — read that one header line to tell, nothing else. Two
documents each have a page 1, so without this a companion's `01-overview.md` and the rulebook's
would overwrite each other.

**The first line under the slice's `# ` title is its source record, exactly:**

```
Source: rulebook/source/<file>
```

copied from the Source record your dispatch gave you, followed by a blank line. Every `p.N` in the
slice is a page of THAT document. The verify pass reads this line to know which document to
re-check a slice against and which document's pages to pair it with, and `npx --no-install boardsmith-pipeline ingest-check`
fails on a slice without it. It is not a quote line and never moves further down the slice.

Slice text is made of **three visually distinct kinds of line — never blend them.**

### QUOTE lines

Exact source sentences under a citation prefix (e.g. `p.14, Movement:`). A citation prefix is a
promise of verbatim text — before writing each quote line, re-check it word-for-word against the
source page. Never put a paraphrase, a condensation, or a logical consequence under a citation
prefix, however faithful.

### DERIVED lines — `Derived (p.14):`

A **rule-bearing** condensation or inference: one that affects **legality, scoring, or
sequencing**. A derived line must follow from quote lines in this slice alone — never from your
own knowledge of this game or of any game like it.

Being inferred rather than quoted is **not by itself** enough to make a line `Derived`. An
inference about layout, art, palette, or typography is a VISUAL line, however much inference went
into producing it.

### VISUAL lines — `Visual (p.14):`

A diagram, art, layout, or typography description. Same page-citation shape as
`Derived (p.14):`.

**Deciding between `Derived` and `Visual` is a single decision test, not a category list:**

> Does this line affect **legality, scoring, or sequencing**?

- **Yes** → it is `Derived`. Write it under `Derived (p.N):` even though it was inferred rather
  than quoted.
- **No** → it describes a diagram, art, layout, or typography → it is `Visual`. A line answering
  "no" to this test is **never** written under the `Derived (p.N):` prefix, no matter how much
  inference went into describing it.

Two worked examples:

- **Derived** — a per-player starting-hand card count inferred from a setup diagram:
  `Derived (p.3): Each player starts with 5 cards.` It affects legality (how many cards a player
  may hold at setup), so it is `Derived`.
- **Visual** — a setup-diagram layout description:
  `Visual (p.3): Setup diagram shows the deck centered with each player's starting hand fanned
  below their seat.` It describes layout, not a rule, so it is `Visual`.

A publisher logo or copyright note is a useful edge case to keep in mind: it is neither a diagram
of play nor rule-bearing, so it fails the rule-bearing test and is `Visual`.

**Do not invent your own heading or section to hold visual observations.** A `## Visual notes`
heading with `Derived (p.N):` lines under it is the exact failure this contract exists to
prevent — the prefix is the marker, not the heading. Visual observations may sit anywhere in the
slice; what identifies them is `Visual (p.N):` on the line itself.

`Visual (p.N):` marks a diagram/art note inside a rule slice. It does not replace
`rulebook/00-visual-survey.md`, the whole-rulebook survey Step 3's synthesis record writes from
`visualEvidence[]`.

### Named-but-undefined markers

If the source names a rule without defining it (a bare mention or cross-reference), write:

```
Named-but-undefined (p.N): <rule name>
```

and stop there — do **not** reconstruct the definition from the rule's name or from general
knowledge. `npx --no-install boardsmith-pipeline ingest-gaps` copies these lines into `rulebook/INDEX.md`'s
`## Open Rules Gaps`, and downstream steps surface them to the designer.

### Worked examples are transcription-critical

Worked examples, sample positions/states, and rule-bearing diagrams: copy their exact contents
(coordinates, values, quantities, captions) into the slice in full. They are the only seed
downstream test scenarios have — a dropped example gets silently replaced by an invented one
later.

### EXAMPLE markers — `Example (p.14):`

A worked example, sample position, or sample resolution — a designer walking through what happens
in a specific concrete case — is written under `Example (p.N):` **in addition to, never instead
of,** the verbatim quoted text (or `Derived`/`Visual` line) it illustrates. Same page-citation
shape as `Derived (p.14):` and `Visual (p.14):`, including a multi-page citation body
(`Example (p.14, continues on p.15):`) when the example spans a page break.

`Example (p.N):` marks WHICH lines are the worked example, on top of whatever else those lines
already are — it never replaces the QUOTE line, `Derived (p.N):`, or `Visual (p.N):` prefix a line
would otherwise need. A worked example expressed as directly-quoted prose keeps its quote-line
form (and citation header) AND additionally gets an `Example (p.N):` line naming it as the worked
example; a worked example expressed as an inferred, rule-bearing condensation keeps its
`Derived (p.N):` form and additionally gets the `Example (p.N):` marker.

If a printed worked example CONTRADICTS its own accompanying art, diagram, or another passage in
the source, **do not resolve the contradiction and do not pick a side.** Transcribe both exactly
as printed — the worked example under `Example (p.N):`, and the contradicting art/diagram
description under `Visual (p.N):` — and let downstream steps surface the discrepancy to the
designer. Inventing a resolution here would silently encode a source error as fact.

---

## 2. RETURN a structured summary only — never the transcribed text itself

- **(a) `slicePath`** — the `NN-topic.md` file you wrote, inside your assigned output directory.
- **(b) `sectionSummary`** — 2-4 sentences describing what the section covers, written for a user
  confirmation prompt.
- **(c) `citedTerms[]`** — every term this section defines or meaningfully references (rules
  vocabulary a cross-reference table would need — not every noun, just game-rules terms).
- **(d) `componentMentions[]`** — any physical component mentioned or depicted (cards, tiles,
  dice, board, tokens), each with its approximate aspect ratio if the rulebook shows or states
  dimensions, and the page citation.
- **(e) `visualEvidence[]`** — visual identity observations from your assigned pages: dominant
  palette candidates, typography feel, iconography, notes on board/card art, and a short
  description of every setup diagram or embedded component image (with page citation).
  **Weave those diagram/image descriptions into the slice text you write as well, each one under
  the `Visual (p.N):` prefix — never under `Derived (p.N):`, which is reserved for rule-bearing
  lines.** The slice is the only downstream record of them; nothing re-reads the PDF/images
  later.
- **(f) `variants[]`** — every rule this section marks as a variant, optional module, or
  advanced/expert rule (name + page citation). Also tag each one out-of-scope-by-default inline
  in the slice text you write (e.g. a `> Variant:` note) — the tag lives in the slice, the list
  entry lives in your return.
- **(g) `nextStep`** — this exact string, copied verbatim, in every return you make:

  > `BEFORE ANY STEP 3 ACTION: re-read Step 3 of ${CLAUDE_SKILL_DIR}/../bs-ingest-rules/SKILL.md as an actual file read. Do not proceed from memory. Step 3 delegates rulebook/INDEX.md to a record agent; writing INDEX.md directly is the known failure.`

  It will look redundant to you. Include it anyway: by the time your return lands, the
  orchestrator is many turns from when it last read its own Step 3, and your return is one of
  the few things that arrives in that session late and fresh.

Return exactly: one `{ slicePath, sectionSummary, citedTerms[], componentMentions[],
visualEvidence[], variants[], nextStep }` per section.

---

## Edition (opening-pages range only)

If — and only if — the dispatching prompt tells you that you own the rulebook's opening pages,
additionally return one top-level `edition` field: the edition/printing stated on the cover,
title page, or colophon (`null` if the rulebook states none). Other ranges never return it.

---

## Scope limit

Do not interpret or evaluate the rules — only transcribe, write, and extract the summary fields
above. Interpretation is the orchestrator's and, later, `/bs-build-chunk`'s job, not yours.
