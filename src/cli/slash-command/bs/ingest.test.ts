// Every read() is inside its it(), so a missing file fails one assertion, not the whole collection.
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { SKILL_FILES, flat, skillMarkdown } from '../skill-markdown.test-helper.js';
import { createProgram } from '../../cli.js';

// Links the files this test reads by path, so `--changed` runs it when one alone changes (#1418).
import.meta.glob(['../../../../scripts/ingest-harness/check.mjs', '../../cli.ts', '../../commands/dev-next.ts', '../../commands/ingest-archive.ts', '../../commands/init.ts']);

const __dirname = dirname(fileURLToPath(import.meta.url));

function read(relativePath: string): string {
  return skillMarkdown(`bs/${relativePath}`);
}

const SKETCH_LEVEL_MARKER = 'Status: proposed (sketch-level — no CHUNK.md yet)';

const UI_TAG_REGEX = /none *\| *touches *\| *major/;

const REFERENCED_PATHS = [
  'ingest/transcription.md',
  'ingest/interview-fallback.md',
  'ingest/sketch-derivation.md',
  'ingest/scaffold.md',
  'state-machine.md',
  'templates/SKETCH.template.md',
  'templates/ASSETS.template.md',
  'templates/INDEX.template.md',
] as const;

describe('INGEST-01 — transcription per-section confirmation', () => {
  it('ingest-rules.md references ingest/transcription.md', () => {
    const ingestRules = read('ingest-rules.md');
    expect(ingestRules).toContain('ingest/transcription.md');
  });

  it('transcription.md documents a per-section (not per-page, not bulk) confirmation protocol', () => {
    const transcription = read('ingest/transcription.md');
    expect(transcription).toMatch(/per[- ]section/i);
    expect(transcription).not.toMatch(/per[- ]page confirmation/i);
  });
});

describe('INGEST-02 — synthesis artifact list', () => {
  it('names INDEX.md', () => {
    const ingestRules = read('ingest-rules.md');
    expect(ingestRules).toContain('INDEX.md');
  });

  it('names variant/edition tagging', () => {
    const ingestRules = read('ingest-rules.md');
    expect(ingestRules).toMatch(/variant/i);
  });

  it('names component inventory + aspect ratio(s)', () => {
    const ingestRules = read('ingest-rules.md');
    expect(ingestRules).toMatch(/component inventory/i);
    expect(ingestRules).toMatch(/aspect ratio/i);
  });

  it('names ASSETS.md', () => {
    const ingestRules = read('ingest-rules.md');
    expect(ingestRules).toContain('ASSETS.md');
  });

  it('names the visual identity survey', () => {
    const ingestRules = read('ingest-rules.md');
    expect(ingestRules).toMatch(/visual identity survey/i);
  });

  it('gives the survey a durable write target consumed by the first UI chunk ask (CR-01)', () => {
    const ingestRules = read('ingest-rules.md');
    expect(ingestRules).toContain('rulebook/00-visual-survey.md');
    const transcription = read('ingest/transcription.md');
    expect(transcription).toContain('rulebook/00-visual-survey.md');
  });

  it('names player-count / min-max', () => {
    const ingestRules = read('ingest-rules.md');
    expect(ingestRules).toMatch(/min(?:imum)?\s*\/?\s*max(?:imum)?\s*player/i);
  });
});

describe('INGEST-03 — interview fallback', () => {
  it('ingest-rules.md references ingest/interview-fallback.md', () => {
    const ingestRules = read('ingest-rules.md');
    expect(ingestRules).toContain('ingest/interview-fallback.md');
  });

  it('interview-fallback.md outputs rulebook/ files, not PROJECT.md prose', () => {
    const interviewFallback = read('ingest/interview-fallback.md');
    expect(interviewFallback).toContain('rulebook/');
    expect(interviewFallback).not.toMatch(/Outputs?:?\s*PROJECT\.md/);
  });
});

describe('INGEST-04 — scaffold with compile+serve verification', () => {
  it('ingest-rules.md references ingest/scaffold.md', () => {
    const ingestRules = read('ingest-rules.md');
    expect(ingestRules).toContain('ingest/scaffold.md');
  });

  it('scaffold.md names boardsmith init, vue-tsc --noEmit, and an explicit kill instruction', () => {
    const scaffold = read('ingest/scaffold.md');
    expect(scaffold).toContain('boardsmith init');
    expect(scaffold).toContain('boardsmith typecheck');
    expect(scaffold).toMatch(/kill/i);
  });
});

describe('#303 — every compile gate in the skill text is vue-tsc', () => {
  it('no skill file names plain `tsc --noEmit`', () => {
    const offenders = SKILL_FILES.flatMap((file) =>
      skillMarkdown(file)
        .split('\n')
        .map((line, i) => ({ line, at: `${file}:${i + 1}` }))
        .filter(({ line }) => /(?<!vue-)\btsc --noEmit/.test(line))
        .map(({ at }) => at),
    );
    expect(offenders).toEqual([]);
  });
});

describe('INGEST-05 — sketch derivation heuristic', () => {
  it('ingest-rules.md references ingest/sketch-derivation.md', () => {
    const ingestRules = read('ingest-rules.md');
    expect(ingestRules).toContain('ingest/sketch-derivation.md');
  });

  it('sketch-derivation.md contains the byte-identical sketch-level marker', () => {
    const sketchDerivation = read('ingest/sketch-derivation.md');
    expect(sketchDerivation).toContain(SKETCH_LEVEL_MARKER);
  });

  it('sketch-derivation.md contains the ui: none|touches|major tag values', () => {
    const sketchDerivation = read('ingest/sketch-derivation.md');
    expect(sketchDerivation).toMatch(UI_TAG_REGEX);
  });

  it('sketch-derivation.md mandates core-event-loop-first, game-end, and final-acceptance chunks', () => {
    const sketchDerivation = read('ingest/sketch-derivation.md');
    expect(sketchDerivation).toMatch(/core event loop/i);
    expect(sketchDerivation).toMatch(/game-end/i);
    expect(sketchDerivation).toMatch(/final-acceptance/i);
  });
});

describe('INGEST-06 — checkpoints, no UI strategy (#1660)', () => {
  it('places the checkpoints in the proposed sketch, and offers no UI strategy choice', () => {
    const ingestRules = flat(read('ingest-rules.md'));
    expect(ingestRules).toContain('## Step 5: Place the Checkpoints');
    expect(ingestRules).toMatch(/There is no UI strategy to choose\. Every game builds its custom board from the first chunk/);
    expect(ingestRules).not.toMatch(/autoui-with-cutover|custom-from-chunk-1|## UI Strategy/);
  });

  it('writes the design session as pending, and hands the build to a run that opens with it', () => {
    const ingestRules = flat(read('ingest-rules.md'));
    expect(ingestRules).toMatch(/the `## Design Session` status `pending`/);
    expect(ingestRules).toMatch(/opens with the design session \(`\/bs-build-game` Step 1b\)/);
  });

  it('no skill text keeps the AutoUI-then-cutover strategy, beyond converting an old sketch', () => {
    const upgrade = /## Upgrading State Written Before the Design Session[\s\S]*?(?=\n## )/;
    for (const path of SKILL_FILES) {
      expect(skillMarkdown(path).replace(upgrade, ''), path).not.toMatch(/autoui-with-cutover|custom-from-chunk-1|Restyle\/Cutover/);
    }
  });
});

describe('INGEST-07 — state detection', () => {
  it('names the re-run guard (existing SKETCH.md)', () => {
    const ingestRules = read('ingest-rules.md');
    expect(ingestRules).toContain('SKETCH.md');
    expect(ingestRules).toMatch(/re-run/i);
  });

  it('names the old-project migration trio: PROJECT.md, STATE.md, HISTORY.md', () => {
    const ingestRules = read('ingest-rules.md');
    expect(ingestRules).toContain('PROJECT.md');
    expect(ingestRules).toContain('STATE.md');
    expect(ingestRules).toContain('HISTORY.md');
  });
});

const RETURN_SHAPE_FIELDS = [
  'slicePath',
  'sectionSummary',
  'citedTerms[]',
  'componentMentions[]',
  'visualEvidence[]',
  'variants[]',
  'openGaps[]',
] as const;

describe('SKILLAUTO-01 — milestone-chunk mandates', () => {
  it('sketch-derivation.md instructs setting the milestone flag on the core-loop chunk at sketch time', () => {
    const sketchDerivation = read('ingest/sketch-derivation.md');
    expect(sketchDerivation).toMatch(/milestone/i);
    expect(sketchDerivation).toMatch(/set the milestone flag/i);
  });

  it('sketch-derivation.md instructs setting the milestone flag on the scoring/endgame and final-acceptance anchor chunks', () => {
    const sketchDerivation = read('ingest/sketch-derivation.md');
    expect(sketchDerivation).toContain('Milestone: scoring');
    expect(sketchDerivation).toContain('Milestone: final-acceptance');
    expect(sketchDerivation).toContain('sketch-derivation time');
  });

  it('sketch-derivation.md cites SKETCH.template.md\'s Milestone field by name', () => {
    const sketchDerivation = read('ingest/sketch-derivation.md');
    expect(sketchDerivation).toContain('Milestone');
  });

  it('sketch-derivation.md places mid-build checkpoints after the first member of each major family, about one per quarter (#1660)', () => {
    const sketchDerivation = flat(read('ingest/sketch-derivation.md'));
    expect(sketchDerivation).toContain('### Mid-Build Checkpoints');
    expect(sketchDerivation).toMatch(/on the chunk that lands the \*\*first member of each major mechanic family\*\*/);
    expect(sketchDerivation).toMatch(/at most `max\(1, floor\(N \/ 4\)\)`/);
    expect(sketchDerivation).toContain('`Milestone: mid-build`');
  });

  it('sketch-derivation.md mandates the animation chunk after scoring and before the bot and final acceptance (#1660)', () => {
    const sketchDerivation = flat(read('ingest/sketch-derivation.md'));
    expect(sketchDerivation).toMatch(/An \*\*animation chunk\*\* — placed after the game-end\/scoring chunk and before the bot-opponent chunk/);
    expect(sketchDerivation).toContain('`Milestone: animation`');
  });

  it('sketch-derivation.md assigns `none` as the milestone value for non-milestone chunks', () => {
    const sketchDerivation = read('ingest/sketch-derivation.md');
    expect(sketchDerivation).toMatch(/`none`/);
  });
});

describe('v4.9 INGEST-02 — Derived/Visual line-prefix split', () => {
  it('the subagent contract defines the Visual (p. prefix', () => {
    const contract = read('ingest/transcription-subagent.md');
    expect(contract).toContain('Visual (p.');
  });

  it('the subagent contract defines the Derived (p. prefix', () => {
    const contract = read('ingest/transcription-subagent.md');
    expect(contract).toContain('Derived (p.');
  });

  it('the subagent contract states the rule-bearing decision test verbatim', () => {
    const contract = read('ingest/transcription-subagent.md');
    expect(contract).toContain('legality, scoring, or sequencing');
  });

  it('the subagent contract still cites rulebook/00-visual-survey.md (split does not retire the survey slice)', () => {
    const contract = read('ingest/transcription-subagent.md');
    expect(contract).toContain('rulebook/00-visual-survey.md');
  });

  it('the dispatch does NOT inline the contract -- transcription.md carries no line-prefix bullets', () => {
    const transcription = read('ingest/transcription.md');
    expect(transcription).not.toContain('- QUOTE lines:');
    expect(transcription).not.toContain('- DERIVED lines:');
    expect(transcription).not.toContain('Return exactly:');
  });

  it('the dispatch points at the contract file and forbids restating it', () => {
    const transcription = read('ingest/transcription.md');
    expect(transcription).toContain('ingest/transcription-subagent.md');
    expect(transcription).toMatch(/Do not compose, restate, or summarize the transcription contract/);
  });

  it('the contract file tells the subagent to read it in full rather than accept a paraphrase', () => {
    const contract = flat(read('ingest/transcription-subagent.md'));
    expect(contract).toContain('Do not accept a paraphrase of this file in place of the file');
  });

  it('the DERIVED bullet is self-limiting: its own definition carries the rule-bearing qualifier', () => {
    const contract = read('ingest/transcription-subagent.md');
    const derivedSection = flat(
      contract.slice(contract.indexOf('### DERIVED lines'), contract.indexOf('### VISUAL lines')),
    );
    expect(derivedSection).not.toBe('');
    expect(derivedSection).toContain('rule-bearing');
    expect(derivedSection).toContain('legality, scoring, or sequencing');
    expect(derivedSection).toMatch(/not by itself/i);
  });

  it('the visualEvidence[] weave instruction names the Visual (p.N): prefix at its own site', () => {
    const contract = read('ingest/transcription-subagent.md');
    const weaveIdx = contract.indexOf('Weave those diagram/image descriptions');
    expect(weaveIdx).toBeGreaterThan(-1);
    const weaveInstruction = flat(contract.slice(weaveIdx, weaveIdx + 400));
    expect(weaveInstruction).toContain('Visual (p.N):');
    expect(weaveInstruction).toContain('never under `Derived (p.N):`');
  });

  it('the contract forbids the invented ## Visual notes heading the failing runs produced', () => {
    const contract = read('ingest/transcription-subagent.md');
    expect(contract).toContain('Visual notes');
    expect(flat(contract)).toContain('prefix is the marker, not the heading');
  });
});

describe('v4.9 INGEST-03 — openGaps[] return-field transport', () => {
  it('the subagent contract defines openGaps[]', () => {
    const contract = read('ingest/transcription-subagent.md');
    expect(contract).toContain('openGaps[]');
  });

  it('the subagent contract still contains the Named-but-undefined marker', () => {
    const contract = read('ingest/transcription-subagent.md');
    expect(contract).toContain('Named-but-undefined');
  });

  it('the Return exactly: enumeration line names openGaps[] in the same statement', () => {
    const contract = read('ingest/transcription-subagent.md');
    expect(contract).toMatch(/Return exactly:[\s\S]*?openGaps\[\][\s\S]*?\}/);
  });

  it('does not instruct re-reading the slice to collect gaps', () => {
    const transcription = read('ingest/transcription.md');
    expect(transcription).not.toMatch(/re-read(ing)? the slice[^.]*gap/i);
  });
});

describe('178-01 (CHECK-06/TEST-01) — Example (p.N): worked-example marker (PROC-01 prose pin)', () => {
  it('the subagent contract defines the Example (p. prefix', () => {
    const contract = read('ingest/transcription-subagent.md');
    expect(contract).toMatch(/Example \(p\./);
  });

  it('the marker is a sibling of Named-but-undefined and Visual, anchored at the worked-examples section', () => {
    const contract = read('ingest/transcription-subagent.md');
    const idx = contract.indexOf('### Worked examples are transcription-critical');
    expect(idx).toBeGreaterThan(-1);
    const afterSection = contract.slice(idx);
    expect(afterSection).toMatch(/### EXAMPLE markers/);
  });

  it("marks the example IN ADDITION TO, never instead of, the quote/Derived/Visual line it illustrates", () => {
    const contract = read('ingest/transcription-subagent.md');
    expect(flat(contract)).toContain('in addition to, never instead of,** the verbatim quoted text');
  });

  it('tolerates a multi-page citation body, same shape as Derived (p.N, continues on p.M):', () => {
    const contract = read('ingest/transcription-subagent.md');
    expect(contract).toContain('Example (p.14, continues on p.15):');
  });

  it('instructs never resolving a contradiction between a printed example and its accompanying art — transcribe both', () => {
    const contract = read('ingest/transcription-subagent.md');
    const flatContract = flat(contract);
    expect(flatContract).toContain('do not resolve the contradiction and do not pick a side');
    expect(flatContract).toContain('Visual (p.N):');
  });

  it('the contract still defines Named-but-undefined and Visual after the Example section is added', () => {
    const contract = read('ingest/transcription-subagent.md');
    expect(contract).toContain('Named-but-undefined');
    expect(contract).toContain('Visual (p.');
  });
});

describe('transcription-subagent.md — output directory is a dispatch input (VERIFY-07, decision 15)', () => {
  it('the write-instruction section names the assigned output directory, not a hardcoded rulebook/', () => {
    const contract = read('ingest/transcription-subagent.md');
    expect(contract).toContain('WRITE the transcribed text to `NN-topic.md` in your assigned output directory');
    expect(contract).not.toMatch(/WRITE the transcribed text to `rulebook\//);
  });

  it('slicePath\'s description references the assigned output directory, not a hardcoded rulebook/', () => {
    const contract = read('ingest/transcription-subagent.md');
    expect(contract).toContain('`slicePath`** — the `NN-topic.md` file you wrote, inside your assigned output directory');
    expect(contract).not.toMatch(/`slicePath`\*\* — the `rulebook\//);
  });

  it('the ## Your inputs block enumerates exactly four dispatch inputs (Source record added by #311)', () => {
    const contract = read('ingest/transcription-subagent.md');
    const inputsIdx = contract.indexOf('## Your inputs');
    expect(inputsIdx).toBeGreaterThan(-1);
    const nextSectionIdx = contract.indexOf('---', inputsIdx);
    const inputsSection = contract.slice(inputsIdx, nextSectionIdx);
    const bulletCount = (inputsSection.match(/^- \*\*/gm) ?? []).length;
    expect(bulletCount).toBe(4);
    expect(inputsSection).toContain('**Page range**');
    expect(inputsSection).toContain('**Rulebook path**');
    expect(inputsSection).toContain('**Source record**');
    expect(inputsSection).toContain('**Output directory**');
  });

  it('still contains the rulebook/00-visual-survey.md reference verbatim (generalization did not over-reach)', () => {
    const contract = read('ingest/transcription-subagent.md');
    expect(contract).toContain('rulebook/00-visual-survey.md');
  });

  it('ingest/transcription.md fills Write slices to: with the real on-disk design/rulebook/ path', () => {
    const transcription = read('ingest/transcription.md');
    expect(transcription).toContain('Write slices to: design/rulebook/');
  });

  it('transcription.md names the verify orchestrator as the other caller of this dispatch input', () => {
    const transcription = flat(read('ingest/transcription.md'));
    expect(transcription).toMatch(/verify orchestrator/i);
    expect(transcription).toContain('per-dispatch substitution');
  });

  it('no verify-side fork exists: no file under bs/verify/ restates the transcription contract body', () => {
    const verifyFiles = SKILL_FILES.filter((file) => file.startsWith('bs/verify/'));
    if (verifyFiles.length === 0) return;

    const CONTRACT_BODY_MARKERS = [
      'legality, scoring, or sequencing',
      'Do not accept a paraphrase of this file in place of the file',
    ];

    for (const filePath of verifyFiles) {
      const text = skillMarkdown(filePath);
      for (const marker of CONTRACT_BODY_MARKERS) {
        expect(
          text,
          `${filePath} restates the transcription contract body ("${marker}") instead of ` +
            'pointing at ingest/transcription-subagent.md -- decision 15 forbids a verify-side fork.',
        ).not.toContain(marker);
      }
    }
  });
});

describe('v4.9 PROC-01 — synthesis runs via a pre-commit hook, not an instruction', () => {
  it('scaffold.md documents the hook as an effect, not as a step to perform', () => {
    const scaffold = flat(read('ingest/scaffold.md'));
    expect(scaffold).toMatch(/init` also installs a `pre-commit` hook/);
    expect(scaffold).toMatch(/You do not need to invoke it/);
    expect(scaffold).toMatch(/not as a step to perform/);
  });

  it('Step 3 states synthesis runs itself and keeps the manual escape hatch', () => {
    const ingestRules = flat(read('ingest-rules.md'));
    expect(ingestRules).toMatch(/Synthesis runs itself — you do not need to invoke it/);
    expect(read('ingest-rules.md')).toContain('npx --no-install boardsmith-pipeline ingest-gaps');
  });
});

describe('v4.9 INGEST-02 — relabel command and shared lexicon', () => {
  it('synthesis is ONE command — relabel is folded into ingest-gaps', () => {
    const ingestRules = read('ingest-rules.md');
    expect(ingestRules).toContain('npx --no-install boardsmith-pipeline ingest-gaps');
    expect(ingestRules).not.toContain('npx boardsmith ingest-relabel');
    const cmd = readFileSync(join(__dirname, '../../commands/ingest-archive.ts'), 'utf-8');
    expect(cmd).toMatch(/if \(!options\.skipRelabel\) \{[\s\S]{0,120}?relabelDerivedLines\(/);
  });

  it('the presentation lexicon is identical in the command and the checker', () => {
    // Two copies because scripts/*.mjs cannot import src/*.ts without a build step.
    const cmd = readFileSync(join(__dirname, '../../commands/ingest-archive.ts'), 'utf-8');
    const checker = readFileSync(
      join(__dirname, '../../../../scripts/ingest-harness/check.mjs'),
      'utf-8',
    );
    const extract = (src: string) => {
      const decl = /(?:export\s+)?const\s+PRESENTATION_LEXICON\s*=\s*(?:Object\.freeze\(\s*)?\[/.exec(src);
      if (!decl) throw new Error('PRESENTATION_LEXICON declaration not found');
      const open = decl.index + decl[0].length - 1;
      const close = src.indexOf(']', open);
      return src
        .slice(open + 1, close)
        .split('\n')
        .filter((line) => !line.trim().startsWith('//'))
        .join('\n')
        .split(',')
        .map((t) => t.trim().replace(/^['"]|['"]$/g, ''))
        .filter(Boolean)
        .sort();
    };
    const fromCmd = extract(cmd);
    const fromChecker = extract(checker);
    expect(fromCmd.length).toBeGreaterThan(5);
    expect(fromCmd).toEqual(fromChecker);
    for (const banned of ['depicted', 'illustration', 'shown']) {
      expect(fromCmd, `"${banned}" must not be in the lexicon`).not.toContain(banned);
    }
  });
});

describe('v4.9 INGEST-02 — a short rulebook is one dispatch, never transcribed inline (#1674)', () => {
  it('transcription.md defines who transcribes before describing fan-out', () => {
    const transcription = read('ingest/transcription.md');
    const whoIdx = transcription.indexOf('## Who transcribes');
    const fanIdx = transcription.indexOf('## Fan-Out Dispatch');
    expect(whoIdx).toBeGreaterThan(-1);
    expect(fanIdx).toBeGreaterThan(whoIdx);
  });

  it('every slice is written by a dispatched subagent bound by the contract file', () => {
    const transcription = flat(read('ingest/transcription.md'));
    expect(transcription).toMatch(/Slices are always written by a dispatched subagent/);
    expect(transcription).toMatch(/no path where this session writes one/);
  });

  it('a 1-3 page rulebook is one dispatch for the whole document, not an inline transcription', () => {
    const transcription = flat(read('ingest/transcription.md'));
    expect(transcription).toMatch(/Rulebook of 1-3 pages → one dispatch/);
    expect(transcription).not.toMatch(/may transcribe inline/);
  });

  it('the contract addresses only a dispatched subagent, which always validates its token', () => {
    const contract = flat(read('ingest/transcription-subagent.md'));
    expect(contract).toMatch(/You are a dispatched transcription subagent/);
    expect(contract).not.toMatch(/orchestrator transcribing inline/);
  });
});

describe('v4.9 INGEST-02 — BS-DISPATCH-V3 handshake', () => {
  // The token cannot be guessed from memory, so its presence proves the block was copied.

  it('the pointer block carries the token', () => {
    const transcription = read('ingest/transcription.md');
    expect(transcription).toContain('BS-DISPATCH-V3');
  });

  it('transcription.md explains why the token cannot be produced from memory', () => {
    const transcription = flat(read('ingest/transcription.md'));
    expect(transcription).toMatch(/subagent validates it/);
    expect(transcription).toMatch(/cannot produce the token from memory/);
  });

  it('the subagent validates the token before transcribing anything', () => {
    const contract = read('ingest/transcription-subagent.md');
    expect(contract).toContain('BS-DISPATCH-V3');
    expect(flat(contract)).toMatch(/FIRST: validate your dispatch prompt/);
    expect(flat(contract)).toMatch(/DISPATCH REJECTED/);
  });

  it('the subagent is told not to be helpful about a missing token', () => {
    const contract = flat(read('ingest/transcription-subagent.md'));
    expect(contract).toMatch(/Do not be helpful about a missing token/);
    expect(contract).toMatch(/Write no slice files/);
  });

  it('the rejection message names the two-kinds-of-line signature of a stale prompt', () => {
    const contract = flat(read('ingest/transcription-subagent.md'));
    expect(contract).toMatch(/TWO kinds of slice line/);
  });
});

describe('#311 — every slice records the document it was transcribed from', () => {
  it('the dispatch block carries the Source record substitution', () => {
    const transcription = read('ingest/transcription.md');
    expect(transcription).toContain('Source record:   {sourceRecord}');
    expect(flat(transcription)).toMatch(/divide and dispatch EACH document/);
  });

  it('the contract puts the Source line directly under the title and scopes p.N to that document', () => {
    const contract = flat(read('ingest/transcription-subagent.md'));
    expect(contract).toMatch(/The first line under the slice's `# ` title is its source record/);
    expect(contract).toContain('Source: rulebook/source/<file>');
    expect(contract).toMatch(/Every `p\.N` in the slice is a page of THAT document/);
  });

  it('the contract names a non-rulebook document\'s slices so two documents\' page 1s cannot collide', () => {
    const contract = flat(read('ingest/transcription-subagent.md'));
    expect(contract).toContain('`01-cards-anatomy.md` for `rulebook/source/cards.pdf`');
  });

  it('build-chunk tells a session how to record a missing Source line, and never to guess it', () => {
    const buildChunk = flat(read('build-chunk.md'));
    expect(buildChunk).toContain('npx --no-install boardsmith-pipeline ingest-slice-source');
    expect(buildChunk).toMatch(/never infer it from the file name/);
  });
});

describe('v4.9 PROC-01 — re-read gates at the long-session handoff', () => {
  it('Step 3 opens with a re-read gate naming SKILL.md as an actual file read', () => {
    const ingestRules = read('ingest-rules.md');
    const step3 = flat(
      ingestRules.slice(ingestRules.indexOf('## Step 3: Synthesis'), ingestRules.indexOf('## Step 4:')),
    );
    expect(step3).toMatch(/STOP\. Re-read this step from the file before doing anything in it/);
    expect(step3).toContain('SKILL.md');
    expect(step3).toMatch(/Do not proceed from memory/);
  });

  it('the Step 3 gate states the measured decay rather than generic caution', () => {
    const ingestRules = read('ingest-rules.md');
    const step3 = flat(
      ingestRules.slice(ingestRules.indexOf('## Step 3: Synthesis'), ingestRules.indexOf('## Step 4:')),
    );
    expect(step3).toMatch(/one turn/i);
    expect(step3).toMatch(/13-turn|13 turn/);
  });

  it('the subagent return shape carries a nextStep re-read carrier', () => {
    const contract = read('ingest/transcription-subagent.md');
    expect(contract).toContain('nextStep');
    expect(flat(contract)).toMatch(/BEFORE ANY STEP 3 ACTION/);
    expect(flat(contract)).toMatch(/arrives in that session late and fresh/);
    expect(contract).toMatch(/openGaps\[\], nextStep \}/);
  });

  it('the orchestrator is told the returns carry nextStep and to act on it', () => {
    const transcription = flat(read('ingest/transcription.md'));
    expect(transcription).toMatch(/Every subagent return carries a `nextStep` field/);
    expect(transcription).toMatch(/Act on it/);
  });

  it('the confirmation loop hands off with its own re-read instruction', () => {
    const transcription = flat(read('ingest/transcription.md'));
    expect(transcription).toMatch(/When the last section is confirmed, do not continue from memory/);
    expect(transcription).toContain('SKILL.md');
    expect(transcription).toMatch(/highest-risk handoff/);
  });
});

describe('v4.9 INGEST-01 — optional rulebook path + archive scheduled in Step 1', () => {
  it('the skill documents an optional rulebook-path argument', () => {
    const ingestRules = read('ingest-rules.md');
    expect(ingestRules).toContain('## Invocation');
    expect(ingestRules).toMatch(/\/bs-ingest-rules \[path-to-rulebook\]/);
  });

  it('a supplied path resolves to absolute before Step 1 cds into the project', () => {
    const ingestRules = flat(read('ingest-rules.md'));
    expect(ingestRules).toMatch(/Resolve it to an \*\*absolute\*\* path immediately, before Step 1 runs/);
    expect(ingestRules).toMatch(/expanding a leading `~`/);
  });

  it('a supplied-but-unreadable path stops rather than falling through to the interview', () => {
    const ingestRules = flat(read('ingest-rules.md'));
    expect(ingestRules).toMatch(/STOP and say so, naming the path/);
    expect(ingestRules).toMatch(/Do not fall through to the structured interview/);
  });

  it('Step 2 skips the rulebook question when a path was supplied', () => {
    const ingestRules = flat(read('ingest-rules.md'));
    expect(ingestRules).toMatch(/If a rulebook path was supplied at invocation, skip this question/);
  });

  it('Step 3 fills the existing scaffold rather than creating INDEX.md', () => {
    const ingestRules = flat(read('ingest-rules.md'));
    expect(ingestRules).toMatch(/`rulebook\/INDEX.md` already exists: Step 1 created it/);
    expect(ingestRules).toMatch(/The record agent's job is to fill those sections, not to create the file/);
  });

  it('create-game forwards a supplied rulebook path', () => {
    const createGame = flat(read('create-game.md'));
    expect(createGame).toMatch(/If they gave a path to a rulebook file/);
    expect(createGame).toMatch(/do not let the path arrive only at Step 2/);
  });
});

describe('v4.9 INGEST-01 — command ownership of the mechanical contract', () => {
  it('the superseded synthesis-subagent contract is gone, not left as a second path', () => {
    expect(existsSync(join(__dirname, 'ingest/synthesis-subagent.md'))).toBe(false);
    const ingestRules = read('ingest-rules.md');
    expect(ingestRules).not.toContain('synthesis-subagent');
  });

  it('the archive is a --rulebook flag on the init command line, not a separate step', () => {
    const scaffold = read('ingest/scaffold.md');
    expect(scaffold).toContain('npx boardsmith init <name> --next --rulebook');
    expect(scaffold).not.toContain('4. **Archive the source rulebook');
    expect(flat(scaffold)).toMatch(/all three steps have completed/);
  });

  it('scaffold.md states the flag is not optional-when-convenient', () => {
    const scaffold = flat(read('ingest/scaffold.md'));
    expect(scaffold).toMatch(/is part of this command line whenever a rulebook path is known/);
    expect(scaffold).toMatch(/not a separate step and not optional-when-convenient/);
  });

  it('scaffold.md records why a flag survives where a step did not, and forbids re-splitting', () => {
    const scaffold = flat(read('ingest/scaffold.md'));
    expect(scaffold).toMatch(/skipped item 4/);
    expect(scaffold).toMatch(/Do not split this back out into its own step/);
  });

  it('scaffold.md still covers the two legitimate no-path cases', () => {
    const scaffold = flat(read('ingest/scaffold.md'));
    expect(scaffold).toMatch(/interview path writes the header values itself/);
    expect(scaffold).toMatch(/supply a path later at Step 2/);
  });
});

describe('v4.9 INGEST-04 — INDEX.md header block (template fill)', () => {
  it('ingest-rules.md Step 3 cites templates/INDEX.template.md, the same citation form used for ASSETS.template.md', () => {
    const ingestRules = read('ingest-rules.md');
    expect(ingestRules).toContain('${CLAUDE_SKILL_DIR}/../bs-shared/templates/INDEX.template.md');
    expect(ingestRules).toContain('${CLAUDE_SKILL_DIR}/../bs-shared/templates/ASSETS.template.md');
  });

  it('ingest-rules.md no longer enumerates the four header labels as prose instructions', () => {
    const ingestRules = read('ingest-rules.md');
    expect(ingestRules).not.toMatch(/^\s*-\s*`Edition:`/m);
    expect(ingestRules).not.toMatch(/^\s*-\s*`Source hash:`/m);
  });

  it('interview-fallback.md cites templates/INDEX.template.md and contains the same four header labels plus the interview-path not-applicable value', () => {
    const interviewFallback = read('ingest/interview-fallback.md');
    expect(interviewFallback).toContain('templates/INDEX.template.md');
    for (const label of ['Edition:', 'Source:', 'Source hash:', 'Transcribed:']) {
      expect(interviewFallback, `interview-fallback.md must contain "${label}"`).toContain(label);
    }
    expect(interviewFallback).toContain('not applicable — no source rulebook (interview path)');
  });
});

describe('v4.9 INGEST-03 — ## Open Rules Gaps section (template fill)', () => {
  it('INDEX.template.md and the command agree on every heading', () => {
    const template = read('templates/INDEX.template.md');
    const cmd = readFileSync(join(__dirname, '../../commands/ingest-archive.ts'), 'utf-8');
    for (const heading of ['## Open Rules Gaps', '## Slices', '## Term → Slice']) {
      expect(template, `template must contain "${heading}"`).toContain(heading);
      expect(cmd, `command must contain "${heading}"`).toContain(heading);
    }
    for (const label of ['Edition:', 'Source:', 'Source hash:', 'Transcribed:']) {
      expect(template, `template must contain "${label}"`).toContain(label);
      expect(cmd, `command must contain "${label}"`).toContain(label);
    }
  });

  it('the gaps section is filled by a command that sweeps the slices, not from openGaps[] by hand', () => {
    const ingestRules = read('ingest-rules.md');
    expect(ingestRules).toContain('npx --no-install boardsmith-pipeline ingest-gaps');
    expect(flat(ingestRules)).toMatch(/Synthesis runs itself/);
    const cmd = readFileSync(join(__dirname, '../../commands/ingest-archive.ts'), 'utf-8');
    expect(cmd).toContain('Named-but-undefined');
    expect(cmd).toMatch(/NOT deduplicated/i);
  });

  it('interview-fallback.md also emits ## Open Rules Gaps by filling the template, on the same always/_None._ terms', () => {
    const interviewFallback = read('ingest/interview-fallback.md');
    expect(interviewFallback).toContain('## Open Rules Gaps');
    expect(interviewFallback).toContain('templates/INDEX.template.md');
  });
});

describe('return-shape field names — pinned across the file set (WR-07)', () => {
  it('the transcription subagent contract defines every return-shape field', () => {
    const contract = read('ingest/transcription-subagent.md');
    for (const field of RETURN_SHAPE_FIELDS) {
      expect(contract, `transcription-subagent.md must define "${field}"`).toContain(field);
    }
  });

  it('ingest-rules.md consumes the synthesis-facing fields by the same names', () => {
    const ingestRules = read('ingest-rules.md');
    for (const field of ['citedTerms[]', 'componentMentions[]', 'visualEvidence[]', 'variants[]']) {
      expect(ingestRules, `ingest-rules.md must reference "${field}"`).toContain(field);
    }
  });

  it('openGaps[] is still pinned in the transcription contract even though INDEX no longer reads it', () => {
    const contract = read('ingest/transcription-subagent.md');
    expect(contract).toContain('openGaps[]');
  });

  it('interview-fallback.md produces the same citedTerms[]/componentMentions[] shape by name', () => {
    const interviewFallback = read('ingest/interview-fallback.md');
    expect(interviewFallback).toContain('citedTerms[]');
    expect(interviewFallback).toContain('componentMentions[]');
  });
});

describe('CLI string claims in scaffold.md match the CLI source (WR-07)', () => {
  it('init.ts still emits the already-exists error scaffold.md quotes', () => {
    const initSrc = readFileSync(join(__dirname, '../../commands/init.ts'), 'utf-8');
    expect(initSrc).toContain('Directory "${name}" already exists');
    const scaffold = read('ingest/scaffold.md');
    expect(scaffold).toContain('already exists');
  });

  it('scaffold.md offers --into-existing for a game that already lives in a git repo (#304)', () => {
    const cli = readFileSync(join(__dirname, '../../cli.ts'), 'utf-8');
    expect(cli).toContain("'--into-existing'");
    const scaffold = read('ingest/scaffold.md');
    expect(scaffold).toContain('npx boardsmith init <name> --next --rulebook <absolute-rulebookPath> --into-existing');
    expect(scaffold).not.toContain('There is no in-place mode');
    expect(read('ingest-rules.md')).toContain('init --into-existing');
    const initSrc = readFileSync(join(__dirname, '../../commands/init.ts'), 'utf-8');
    expect(initSrc).toContain('not the top folder of a git repository');
    expect(scaffold).toContain('not the top folder of a git repository');
    expect(initSrc).toContain('already exist here, so nothing was changed');
    expect(scaffold).toContain('already exist here, so nothing was changed');
  });

  it('scaffold.md states the <name> rule the CLI actually enforces (#240)', () => {
    const scaffold = read('ingest/scaffold.md');
    expect(scaffold).toContain('kebab-case');
    expect(scaffold).toContain('`<name>` is a NAME and never a path');
  });

  it('scaffolds a boardsmith/next game: every init line carries --next, with flags the CLI takes', () => {
    const init = createProgram().commands.find((command) => command.name() === 'init')!;
    const known = new Set(init.options.map((option) => option.long));
    const lines = [...read('ingest/scaffold.md').matchAll(/npx boardsmith init <name>[^`\n#]*/g)].map((match) => match[0].trim());
    expect(lines.length).toBeGreaterThan(3);
    for (const line of lines) {
      expect(line, line).toContain(' --next');
      for (const flag of line.match(/--[a-z-]+/g) ?? []) expect(known.has(flag), `${line}: ${flag}`).toBe(true);
    }
  });

  it('keeps a table game display name in the rules, a real-time game one in boardsmith.json, and corrects it on the ingest branch', () => {
    const scaffold = flat(read('ingest/scaffold.md'));
    expect(scaffold).toContain('the `name` given to `rules.game({ name })` in `src/rules/index.ts`, and never `displayName` in `boardsmith.json`');
    expect(scaffold).toContain('For a real-time game (`--realtime`) it is `displayName` in `boardsmith.json`');
    expect(scaffold).toContain('Once the verification sequence has passed and the `ingest-rules` branch exists');
  });

  it('points code-writing sessions at the boardsmith/next docs', () => {
    const scaffold = read('ingest/scaffold.md');
    for (const doc of ['getting-started', 'rules', 'kit', 'ui', 'testing']) {
      expect(scaffold).toContain(`node_modules/boardsmith/docs/${doc}.md`);
    }
  });

  it('dev-next.ts still emits the load-bearing ready line scaffold.md waits for verbatim', () => {
    const devSrc = readFileSync(join(__dirname, '../../commands/dev-next.ts'), 'utf-8');
    const readyLine = 'Ready! Press Ctrl+C to stop.';
    expect(devSrc).toContain(readyLine);
    const scaffold = read('ingest/scaffold.md');
    expect(scaffold).toContain(readyLine);
  });
});

describe('reference-file cross-citations resolve (WR-07)', () => {
  it('transcription.md cites templates/ASSETS.template.md, which exists', () => {
    const transcription = read('ingest/transcription.md');
    expect(transcription).toContain('templates/ASSETS.template.md');
    expect(existsSync(join(__dirname, 'templates/ASSETS.template.md'))).toBe(true);
  });

  it('sketch-derivation.md cites templates/SKETCH.template.md, which exists', () => {
    const sketchDerivation = read('ingest/sketch-derivation.md');
    expect(sketchDerivation).toContain('templates/SKETCH.template.md');
    expect(existsSync(join(__dirname, 'templates/SKETCH.template.md'))).toBe(true);
  });

  it('scaffold.md cites src/cli/lib/project-scaffold.ts, which exists', () => {
    const scaffold = read('ingest/scaffold.md');
    expect(scaffold).toContain('src/cli/lib/project-scaffold.ts');
    expect(existsSync(join(__dirname, '../../lib/project-scaffold.ts'))).toBe(true);
  });
});

describe('cross-file consistency — aspects reference (WR-04)', () => {
  it('interview-fallback.md cites aspects/index.md by its resolvable relative path', () => {
    const interviewFallback = read('ingest/interview-fallback.md');
    expect(interviewFallback).toContain('../aspects/index.md');
  });

  it('../aspects/index.md exists on disk (relative to bs/)', () => {
    expect(existsSync(join(__dirname, '../aspects/index.md'))).toBe(true);
  });
});

describe('cross-file consistency — every referenced path resolves on disk', () => {
  it('ingest-rules.md cites every reference path (contains the pointer string)', () => {
    const ingestRules = read('ingest-rules.md');
    for (const path of REFERENCED_PATHS) {
      expect(ingestRules, `ingest-rules.md must cite "${path}"`).toContain(path);
    }
  });

  for (const path of REFERENCED_PATHS) {
    it(`${path} exists on disk`, () => {
      expect(existsSync(join(__dirname, path)), `${path} must exist`).toBe(true);
    });
  }
});

describe('the ingest→build seam — ingest-rules.md', () => {
  it('treats the ingest→build seam as a continuation seam, not a session terminus', () => {
    const ingestRules = flat(read('ingest-rules.md'));
    expect(ingestRules).toMatch(/continuation seam, not a session terminus/i);
    expect(ingestRules).toMatch(/auto-advance straight into the build in the same session/i);
    expect(ingestRules).toMatch(/bs-build-game\/SKILL\.md/);
    expect(ingestRules).toMatch(/Do not end the turn telling the designer to `\/clear`/i);
  });

  it('state-machine.md names the ingest→build seam, and ingest stops there only for a real stop condition', () => {
    const stateMachine = flat(read('state-machine.md'));
    expect(stateMachine).toMatch(/ingest→build seam is a continuation seam/i);
    const ingestRules = flat(read('ingest-rules.md'));
    expect(ingestRules).toMatch(/the designer said stop, or an automated step is stuck\. There is no context stop/);
  });
});

describe('#2023 — ingest skills require portrait one-thumb first and a one-sentence firstTurnTip', () => {
  it('sketch-derivation.md requires every new game to author a one-sentence firstTurnTip and build portrait one-thumb first in the core-loop chunk', () => {
    const sketch = flat(read('ingest/sketch-derivation.md'));
    expect(sketch).toMatch(/one-sentence `firstTurnTip`/);
    expect(sketch).toMatch(/portrait.{0,20}one-thumb/i);
    expect(sketch).toMatch(/390[×x]844/);
  });
});
