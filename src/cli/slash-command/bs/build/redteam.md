# Redteam — Independent Adversarial Review (BUILD-03)

Referenced by `build-chunk.md` Step 3 (`redteam`, second of the `{investigate, redteam, ask}`
session step group — see `state-machine.md` "Session Handoff Seams"). This is the
independent-review gate that catches misinterpretations before the human ever sees a proposal:
`build/investigate.md`'s numbered claims list is checked by 3 fresh-context adversarial agents
(2 refuters + 1 coverage adversary) before `build/ask.md` ever presents it to the user. Mirrors
`ingest/transcription.md`'s fan-out dispatch mechanics; escalation authority follows
`state-machine.md`.

## Context-Economics Hard Rule (restated here — this is where the temptation is strongest)

**The orchestrator never reads the chunk's cited slices or any other rules source itself.** The
numbered claims list text it embeds in each dispatch prompt comes from the one sanctioned
state-file read — CHUNK.md's `## Interpretation` and `## Visibility Declaration`, read after
investigate completes (see `build-chunk.md`'s Context-Economics Hard Rule) — and every fact the
orchestrator needs about this round's outcome comes from the structured verdicts each subagent
returns. Do not add a "let me double-check the claims against the rulebook" pass after the
agents return — re-opening the slices silently reintroduces the exact context-exhaustion failure
mode the fan-out design exists to avoid. If a returned verdict looks wrong, dispatch a narrower
follow-up subagent of the `judgement` role, the role of the refuter it follows up (`routing.md`),
or escalate to the user — never fall back to reading the sources yourself.

## Independence: Fresh-Context, No-Framing Dispatch

Redteam runs 3 independent fresh-context agents — 2 refuters plus 1 coverage adversary — on the
claims list produced by `build/investigate.md`. Each of the 3 agents is a SEPARATE dispatch of
the `judgement` role's agent (`npx --no-install boardsmith-pipeline agent judgement`, `routing.md`), and all 3 are
dispatched in one message, so they run at the same time: none reads
another's verdict, so waiting for one before starting the next buys nothing
(`build-chunk.md` "Concurrency Within a Chunk"). The dispatch prompt for every agent contains ONLY the raw slice path(s) and the
numbered claims list text (the text the orchestrator read from CHUNK.md's `## Interpretation` —
the sanctioned state-file read above) — never the orchestrator's running conversation, never the
investigate subagent's own prompt or rationale, and never a peer agent's verdict. This is
`transcription.md`'s "the transcribed text never flows back through the orchestrator's context"
discipline applied one hop further: the investigator's framing must never flow to redteam,
because framing is exactly what defeats independent review.

Concretely: prohibit confidence adjectives in the dispatch prompt. Never write "the investigator
believes this is correct," "likely correct," or anything that signals the claims list's author
already thinks it's right. Present the claims as bare numbered assertions with citations, nothing
more — the agent's job is to independently re-derive whether the citation supports the claim, not
to grade the investigator's confidence.

## Three Dispatch Templates

Fill the slots: `{verifyResult}` is the brief `npx --no-install boardsmith-pipeline review-gate <slug>` printed, word for
word (see "Gate Before Dispatch" below); `{numberedClaimsList}` is the claims text.

**Refuter × 2 (identical prompt, independent dispatch):**

```
Work package: {slug}

You are reviewing a rules interpretation for {gameName}, chunk "{slug}". The fast checks
are done. Every quote below was already checked, by code, to be at its cited location word for
word, and this is what `boardsmith verify --chunk` found for the commit under review:

{verifyResult}

Read the following rulebook slice(s): {slicePaths}. Also read RULINGS.md in this project;
rulings outrank the rulebook (see state-machine.md "Rulings Outrank Rulebook"); the rulebook plus
RULINGS.md together form the composite source of truth.

Here is a numbered list of factual claims. Each claim carries one or more quoted passages
(`> ` lines) and a `Source:` naming where each passage is. For each claim, RE-OPEN every cited
Source location yourself and read the text there, and around it, rather than the claim text (a
location pinned to a commit, `<path>@<commit>:<lines>`, is read with
`git show <commit>:<path from the project root>`).

Judgement checks (the only ones you make):
  - Does the passage, read in its own context (plus RULINGS.md), say what the claim says? A
    claim that adds, drops, or reverses anything the passage says is refuted.
  - A claim that rests on something no quoted passage says is refuted: the source does not back
    it, so it must become an open question for the designer, never a rule an agent fills in.
Default to REFUTED if you are uncertain — do not give the benefit of the doubt. Every objection
quotes the source text it rests on, with its location.

{numberedClaimsList}

Return exactly: a list of { claimNumber, verdict: 'stands' | 'refuted', objection } — one
entry per claim (objection is required when verdict is 'refuted', empty otherwise).
```

**Coverage adversary (separate prompt, independent dispatch):**

```
Work package: {slug}

You are reviewing a rules interpretation for {gameName}, chunk "{slug}" for COMPLETENESS, not
correctness. The fast checks are done. This is what `boardsmith verify --chunk` found for the
commit under review:

{verifyResult}

Read rulebook/INDEX.md and RULINGS.md.

Judgement checks (the only ones you make):
  - Search INDEX.md for rules that interact with this chunk's topic but are cited by no claim in
    the list below.

{numberedClaimsList}

Return exactly: { missingInteractions: [{ ruleDescription, citation }, ...] } — empty array if
none found.
```

This is the concrete pattern to copy: 3 independent dispatches, each prompt containing only the
verify brief, slice paths + the numbered claims list, and no investigator rationale, no framing.

## Gate Before Dispatch: Verify, Then Quotes, Checked as Code

No review step starts until the chunk's fast checks, `boardsmith verify --chunk <slug>`, have
passed for the commit under review (`routing.md` "No Review Before Verify"). Before the round's dispatch the orchestrator commits
the chunk's work (`chunk-<slug>/step-investigate`), runs `npx boardsmith verify --chunk <slug>`,
then `npx --no-install boardsmith-pipeline review-gate <slug>`. The chunk has no tests yet (`spec` writes them), and
verify asks for none while its commits are only investigate, redteam and ask steps
(`state-machine.md` "Git Protocol"). A refusal means no reviewer is dispatched: fix what
verify names and run both again. Open, the brief it prints fills `{verifyResult}` in all three
prompts, and the round is recorded as a `### Review Round N` entry (`Step: redteam`,
`Reviewed: Dispatch M` for the `investigate` or `re-investigate` dispatch that last wrote the
claims) in the chunk's run log (`templates/RUN-LOG.template.md`) before the agents are dispatched.

Before that, the orchestrator runs `boardsmith-pipeline claim-quote-check <slug>`. It
re-opens every claim's cited location and refuses a claim with no quote, a quote that is not at
its citation, or an open question that does not show where it looked (see `build/investigate.md`
"Quoted Claims, Checked as Code"). A non-zero exit is a failure of the dispatch that wrote the
claims: they get one retry at the `judgement` role (`routing.md` "When a Step Fails"), handed only
the refusals, and if the check still refuses, then the designer decides.
Redteam is never dispatched on claims that fail it. The check proves the
quote is THERE; the refuters judge whether it SAYS what the claim says, which is why they re-open
the source rather than the claim text. A claim refuted because no passage backs it is resolved by
turning it into an open question (`Q<N>.`) for the ask step, never by writing a rule the source
does not contain. A claim the check reports as `preGate` was recorded without a quote by the
gate transition and is unchanged since (`build/investigate.md` "Chunks Verified Before Claims
Carried Quotes"); a refuter re-opens the slice the claim cites instead.

## Default-to-Refuted

Refuters default to REFUTED when uncertain rather than defaulting to stands. An unclear or
ambiguous match between a claim and its citation is not evidence the claim is correct — it is
evidence the claim needs more scrutiny, so the refuter treats uncertainty as a finding, not as a
pass.

## Escalation Logic (cite, never restate)

See `state-machine.md` "Redteam Escalation" and "Repair Loop Bound" for the governing rules —
this file does not restate the max-1-round bound or the refuted-twice rule, it applies them:

- **Refuted once** (one refuter, or the coverage adversary alone, flags a claim/gap): hand off
  to `build/investigate.md`'s re-investigate behavior with the specific objection(s) attached —
  maximum ONE re-investigate round. It is dispatched at the `judgement` role again, the claims' one
  retry (`routing.md`): the claims were written at `judgement`, and a first failure is retried
  once at the same role. If the claims already used that retry on a `claim-quote-check` refusal,
  the refutation goes to the designer instead. Its run log entry is `Work: re-investigate`,
  `Retry of: Review Round N` naming this round. Round 2 is a review
  like round 1: commit the re-investigation (`chunk-<slug>/step-investigate`), and it waits for `npx boardsmith verify --chunk
  <slug>` and `npx --no-install boardsmith-pipeline review-gate <slug>` exactly as "Gate Before Dispatch" says, and is
  recorded as its own `### Review Round N` entry in the run log. Re-investigation appends a superseding claim; it never
  renumbers or edits the original (see `build/investigate.md` "Re-Investigate Round Behavior").
- **Refuted twice** (both refuters agree a claim is refuted, or a refuter and the coverage
  adversary flag the same claim/gap on the re-investigate round): that is by definition an
  ambiguity. Escalate to the user — disputes go to the human, never to more agents.

**Round-2 dispatch vs superseded claims:** the re-investigate round appends a superseding claim
and leaves the refuted original untouched in place (append-only — see `build/investigate.md`
"Re-Investigate Round Behavior"). When the round-2 agents are dispatched, the claims list
embedded in their prompts marks every superseded claim in place — e.g.
`7. [superseded by claim 12 — do not review] <original text>` — and the prompt instructs the
agents that a claim marked "supersedes claim N" replaces claim N for review purposes:
superseded claims receive **no verdict**, and re-refuting one is not a finding. Without this
marking, fresh-context round-2 agents would correctly re-refute the original (it is still
wrong, by design) and manufacture a spurious refuted-twice escalation on every re-investigate
round.

## Persisting the Round (write at the end of EACH round — never deferred past a re-investigate)

The orchestrator appends a `### Redteam Round N` entry to CHUNK.md's `## Redteam Rounds`
section (`templates/CHUNK.template.md`) at the end of **each** round — per-claim verdicts,
objection text, the coverage adversary's findings, and the round's disposition. Concretely:

- **Round 1, refuted-once path:** append `### Redteam Round 1` with disposition
  `re-investigate dispatched`, and fill the run log's `### Review Round N` Outcome with `changes
  requested`, **before** dispatching the re-investigate subagent — never
  deferred until the re-investigate round completes. A crash mid-re-investigate must not lose
  Round 1's verdicts while the re-investigate subagent's superseding claim (written directly to
  `## Interpretation`) survives.
- **Round 2, or a Round 1 that clears or escalates:** append that round's entry when its 3
  agents have returned and its escalation logic has resolved, with disposition `cleared` or
  `escalation open at ask`, **before** the ask step starts. The run
  log's `### Review Round N` entry for the round gets its Outcome (`clean`, or `changes
  requested`) at the same time.

This is a state-file write and is what makes every round cold-resumable: a crash or session
handoff at any seam — mid-re-investigate, or between redteam and ask — must not lose an already
resolved round's verdicts. **Resume rule:** a session resuming at redteam (unchecked) that finds
a round entry with disposition `re-investigate dispatched` — or a claim in `## Interpretation`
noting "supersedes claim N" — dispatches a **round-2** review with every superseded claim marked
(see "Round-2 dispatch vs superseded claims" above), never a fresh Round 1; without the round
record, the resume could not know the marking applies, both refuters would re-refute the
superseded original, and a spurious refuted-twice escalation would be manufactured through the
crash seam. Vote-privacy (below) governs what is *shown to the user*, not what is *written to
state* — the recorded entry is internal, and the ask step still distills it into designer
language. After the final round's entry lands, the orchestrator checks off `redteam` on
CHUNK.md's Step Checklist.

## Vote-Privacy

Per-agent verdicts are internal signal the orchestrator holds until all 3 agents have returned,
then records durably in CHUNK.md's `## Redteam Rounds` (see "Persisting the Round" above).
Never show the user a raw vote tally or an agent transcript — not "2 of 2 refuters rejected
claim 7," not the objection text verbatim from an agent. When escalation triggers, the
orchestrator distills the disagreement into a single plain-language question with concrete
options, in the register a designer would use, never engine or agent vocabulary:

> "The rulebook doesn't say whether a player who draws a card they can't use has to reveal it.
> Option A: keep it hidden until played (matches how the rest of hidden info works here).
> Option B: reveal it immediately (matches the printed sequence on p.9). Or is this a house-rule
> choice you want to make either way?"

## Recording the Ruling

The user's answer to a refuted-twice escalation is recorded as a `### Ruling N` entry in
`RULINGS.md` — fill `templates/RULINGS.template.md`'s Decision / Citation interpreted or
overridden / Rationale shape exactly; never restructure the header, and never overwrite or
renumber a prior entry (RULINGS.md is append-only).

## Downstream Shape (cite, never restate)

`build/investigate.md` is the upstream claims producer and the owner of re-investigate behavior
on a refuted-once round (see its "Re-Investigate Round Behavior" section). Once a round of
redteam clears with no unresolved refuted-twice escalations, the settled interpretation flows to
`build/ask.md`, the downstream consumer that presents it to the user for approval. This file
does not restate either file's structure.
