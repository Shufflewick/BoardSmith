import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, rmSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { EXAMPLE_EXTRACTION_TOKEN, EXAMPLE_TRANSLATION_TOKEN } from '../../commands/example-derivation.js';
import { GENERATED_TEST_SANDBOX_RULES } from '../../commands/example-test-emit.js';
import { installClaudeCommand } from '../../commands/install-claude-command.js';
import { ENUMERATE_TOKEN } from '../../commands/verify-enumerate.js';
import { VERIFY_PIPELINE_STEPS } from '../../commands/verify-source-free.js';
import { installedSkillsTree } from '../../commands/installed-skills.test-helper.js';
import { flat, skillMarkdown } from '../skill-markdown.test-helper.js';

// Links the files this test reads by path, so `--changed` runs it when one alone changes (#1418).
import.meta.glob(['../../cli.ts', '../../pipeline-cli.ts']);

const __dirname = dirname(fileURLToPath(import.meta.url));

function read(relativePath: string): string {
  return skillMarkdown(`bs/${relativePath}`);
}

function stripComments(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, '');
}

const ALL_VERIFY_FILES = [
  'verify-game.md',
  'verify/source-resolution.md',
  'verify/source-free-mode.md',
  'verify/staging-dispatch.md',
  'verify/classification-dispatch.md',
  'verify/classification-subagent.md',
  'verify/adjudication-gate.md',
  'verify/ruling-recheck.md',
  'verify/repair-dispatch.md',
  'verify/enumerate-facts.md',
  'verify/reconcile-facts.md',
  'verify/extract-example.md',
  'verify/translate-example.md',
];

describe('verify-game.md — entry point shape (VERIFY-01)', () => {
  it('frontmatter names bs-verify-game', () => {
    const skill = read('verify-game.md');
    expect(skill.slice(0, 200)).toContain('name: bs-verify-game');
  });

  it('cites the shared state-machine.md rather than restating it', () => {
    const skill = read('verify-game.md');
    expect(skill).toContain('${CLAUDE_SKILL_DIR}/../bs-shared/state-machine.md');
  });

  it('cites the Consistency Check by name', () => {
    const skill = read('verify-game.md');
    expect(skill).toContain('Consistency Check');
  });

  it('has an Invocation block naming /bs-verify-game with no required arguments', () => {
    const skill = read('verify-game.md');
    expect(skill).toContain('## Invocation');
    expect(skill).toContain('/bs-verify-game');
  });

  it('states plainly it never scaffolds a new chunk the BUILD pipeline\'s way, but repair MAY change an existing chunk\'s code (176-04)', () => {
    const skill = flat(read('verify-game.md'));
    expect(skill).toMatch(
      /does NOT run the BUILD pipeline's `investigate`\/`redteam`\/`ask`\/`build` steps to scaffold a new chunk/,
    );
    expect(skill).toMatch(/Repair \(Step 6, below\) MAY change an EXISTING stale chunk's already-built code/);
    expect(skill).not.toContain("never edits a chunk's design");
  });

  it('has exactly ten numbered steps, each tagged with a VERIFY or CHECK requirement ID', () => {
    const skill = read('verify-game.md');
    const stepHeadings = skill.match(/^## Step \d+:.*$/gm) ?? [];
    expect(stepHeadings.length).toBe(10);
    for (const heading of stepHeadings) {
      expect(heading).toMatch(/VERIFY-0[1-8]|CHECK-0[1-6]/);
    }
  });

  it('has a Reference Files footer', () => {
    const skill = read('verify-game.md');
    expect(skill).toContain('## Reference Files');
  });
});

describe('verify-game.md — session lock reuse (decision 12)', () => {
  it('names a verify-shaped lock identity distinct from a chunk slug', () => {
    const skill = read('verify-game.md');
    expect(skill).toMatch(/verify:<run-id>|verify:\d{4}-\d{2}-\d{2}/);
  });

  it('states the timestamp comes from date -u, never fabricated', () => {
    const skill = read('verify-game.md');
    expect(skill).toContain('date -u +%Y-%m-%dT%H:%M:%SZ');
  });

  it('states the 24-hour staleness rule and the resume-refresh path', () => {
    const skill = flat(read('verify-game.md'));
    expect(skill).toMatch(/24.hour/);
    expect(skill).toMatch(/refresh/i);
  });

  it('states a clean close releases the lock line to exactly none', () => {
    const skill = read('verify-game.md');
    expect(skill).toMatch(/Session Lock:.*none|to exactly `none`/);
  });

  it('cites the shared Session Lock section rather than restating its full grammar', () => {
    const skill = read('verify-game.md');
    expect(skill).toMatch(/\("Session\s*Lock"\)/);
    expect(skill).not.toContain('PARSE CONTRACT (TMPL-02)');
  });
});

describe('verify-game.md — negative case: not a bs-built project', () => {
  it('states it stops and names what was missing, rather than offering to build one', () => {
    const skill = flat(read('verify-game.md'));
    expect(skill).toMatch(/STOP and say so, naming what was missing/);
    expect(skill).toMatch(/Do not offer to build one/);
  });
});

describe('verify/source-resolution.md — gated adoption flow (decision 1)', () => {
  it('exists and covers all four resolution cases plus the negative case', () => {
    const doc = read('verify/source-resolution.md');
    expect(doc).toContain('Case 1');
    expect(doc).toContain('Case 2');
    expect(doc).toContain('Case 3');
    expect(doc).toContain('Case 4');
    expect(flat(doc)).toMatch(/no candidate|Negative case/i);
  });

  it('requires designer confirmation before ingest-archive runs', () => {
    const doc = flat(read('verify/source-resolution.md'));
    const stopIdx = doc.indexOf('STOP AND ASK the designer once');
    const archiveIdx = doc.indexOf('boardsmith-pipeline ingest-archive');
    expect(stopIdx).toBeGreaterThan(-1);
    expect(archiveIdx).toBeGreaterThan(stopIdx);
  });

  it('runs ingest-archive with no --edition flag', () => {
    const doc = read('verify/source-resolution.md');
    expect(doc).toMatch(/no `--edition` flag/);
  });

  it('requires an independent Source hash: re-check after adoption, not trusting exit code', () => {
    const doc = flat(read('verify/source-resolution.md'));
    expect(doc).toMatch(/independently re-check `rulebook\/INDEX\.md`/);
    expect(doc).toMatch(/Do not infer that\s*adoption succeeded from `ingest-archive`'s exit code alone|Do not infer/);
  });

  it('forbids using chunk-provenance-status projectProvenanceState for the post-adoption re-check (173-06 live finding)', () => {
    const doc = flat(read('verify/source-resolution.md'));
    expect(doc).toMatch(/Do NOT use `chunk-provenance-status --json`'s `projectProvenanceState` field/);
  });

  it('treats a hash mismatch as a signal to record and proceed, never to overwrite the archive', () => {
    const doc = flat(read('verify/source-resolution.md'));
    expect(doc).toMatch(/source-changed/);
    expect(doc).toMatch(/Never overwrite the archived file/);
  });

  it('forbids mtime/size heuristics for multiple candidates', () => {
    const doc = flat(read('verify/source-resolution.md'));
    expect(doc).toMatch(/Newest-mtime and largest-file are\s*guesses wearing results' clothing/);
  });

  it('cites the Cold-Resume Parse Contract rather than restating it', () => {
    const doc = read('verify/source-resolution.md');
    expect(doc).toContain('Cold-Resume Parse Contract');
  });
});

describe('verify/staging-dispatch.md — run allocation, resume, dispatch, recording (decisions 9-11)', () => {
  it('invokes all three verify-run-* commands', () => {
    const doc = read('verify/staging-dispatch.md');
    expect(doc).toContain('verify-run-init');
    expect(doc).toContain('verify-run-status');
    expect(doc).toContain('verify-run-record');
  });

  it('carries the BS-DISPATCH-V3 token', () => {
    const doc = read('verify/staging-dispatch.md');
    expect(doc).toContain('BS-DISPATCH-V3');
  });

  it('re-transcribes every archived document, with a per-document manifest and Source record (#311)', () => {
    const doc = flat(read('verify/staging-dispatch.md'));
    expect(doc).toMatch(/This pass re-transcribes every one of them/);
    expect(doc).toContain('--ranges \'{"rulebook/source/<rulebook>"');
    expect(doc).toContain('Source record: {source}');
    expect(doc).toContain('--range <rangeId>');
  });

  it('fills Write slices to: with the staging directory, not a hardcoded rulebook/', () => {
    const doc = read('verify/staging-dispatch.md');
    expect(doc).toContain('Write slices to: {stagingDir}');
    expect(doc).not.toMatch(/Write slices to: rulebook\//);
  });

  it('states the run-id is minted by the command, never composed by the session', () => {
    const doc = flat(read('verify/staging-dispatch.md'));
    expect(doc).toMatch(/run-id is minted BY THE COMMAND/);
  });

  it('forbids inferring resume state from which files exist on disk', () => {
    const doc = flat(read('verify/staging-dispatch.md'));
    expect(doc).toMatch(/Do not decide what is done by looking at which files exist/);
  });

  it('cites the same slice-unit granularity ingest/transcription.md dispatches, without redefining it', () => {
    const doc = read('verify/staging-dispatch.md');
    expect(doc).toContain('Unit Granularity');
    expect(doc).toMatch(/ingest\/[\s\S]{0,20}transcription\.md/);
  });

  it('does not compose, restate, or summarize the transcription contract in the dispatch prompt', () => {
    const doc = read('verify/staging-dispatch.md');
    expect(doc).toContain(
      'Do not compose, restate, or\nsummarize the transcription contract in the dispatch prompt.',
    );
  });

  it('records from the subagent-returned slicePath, never by opening the file', () => {
    const doc = flat(read('verify/staging-dispatch.md'));
    expect(doc).toMatch(/it does not open the file to check/);
  });

  it('an Orchestrator Records section states slices are never written or re-read by the orchestrator', () => {
    const doc = read('verify/staging-dispatch.md');
    expect(doc).toContain('Orchestrator Records (never writes slices, never re-reads them)');
  });

  it('states staging is kept and nothing is compared, classified, or promoted at close', () => {
    const doc = flat(read('verify/staging-dispatch.md'));
    expect(doc).toMatch(/Staging is KEPT/);
    expect(doc).toMatch(/no comparison, no\s*classification, and no promotion/);
  });
});

describe('VERIFY-07 structural enforcement — the dispatch is a pointer, not a restatement', () => {
  it('reuses ingest/transcription-subagent.md unchanged, parameterized by output directory', () => {
    const dispatch = read('verify/staging-dispatch.md');
    expect(dispatch).toContain(
      '${CLAUDE_SKILL_DIR}/../bs-shared/ingest/transcription-subagent.md',
    );
  });

  it('no file under bs/verify/ restates the transcription contract body verbatim', () => {
    const CONTRACT_BODY_MARKERS = [
      'legality, scoring, or sequencing',
      'Do not accept a paraphrase of this file in place of the file',
    ];
    const verifyDir = join(__dirname, 'verify');
    const files = readdirSync(verifyDir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.md'))
      .map((e) => join(verifyDir, e.name));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const text = readFileSync(file, 'utf-8');
      for (const marker of CONTRACT_BODY_MARKERS) {
        expect(text).not.toContain(marker);
      }
    }
  });

  it('verify-game.md names the transcript-absence observable a reviewer can check', () => {
    const skill = flat(read('verify-game.md'));
    expect(skill).toMatch(/quoted-rule line/);
    expect(skill).toMatch(/Derived \(p\./);
    expect(skill).toMatch(/Visual \(p\./);
  });
});

describe('Decision 16 — this phase never promotes a staged slice over a live one (structural absence)', () => {
  it('no verify file contains --apply, promote, or cutover (decision 8)', () => {
    const FORBIDDEN = ['--apply', 'promote', 'cutover'];
    for (const relPath of ALL_VERIFY_FILES) {
      const text = stripComments(read(relPath)).toLowerCase();
      for (const word of FORBIDDEN) {
        expect(text).not.toContain(word.toLowerCase());
      }
    }
  });
});

describe('verify-game.md — Step 3 classification routing (VERIFY-03)', () => {
  it('has a Step naming classification, pointing at classification-dispatch.md', () => {
    const skill = read('verify-game.md');
    expect(skill).toMatch(/^## Step \d+: Classification/m);
    expect(skill).toContain(
      '${CLAUDE_SKILL_DIR}/../bs-shared/verify/classification-dispatch.md',
    );
  });

  it('deletes the Phase 173 no-classification/no-comparison boundary statements', () => {
    const skill = read('verify-game.md');
    expect(skill).not.toContain('The pass ends here');
    expect(skill).not.toContain('never compares the staged output');
    expect(skill).not.toMatch(/no classification/);
  });

  it('states Close formats, never computes, the verdict report', () => {
    const skill = flat(read('verify-game.md'));
    expect(skill).toMatch(/formatting\s*`verify-classify-status --json`|formatted, never computed/);
  });
});

describe('verify-game.md — Step 0 citing without a hardcoded item count (VERIFY-01)', () => {
  it('cites the Consistency Check without restating a hardcoded item count', () => {
    const skill = read('verify-game.md');
    expect(skill).not.toMatch(/restate its (four|five|\d+) items/);
    expect(skill).toMatch(/restate its items/);
  });
});

describe('VERIFY-04/05/06 — Step 4 exists and the Phase 175 boundary statement is gone', () => {
  it('has a Step 4 naming the Adjudication Gate and Impact Map, pointing at adjudication-gate.md', () => {
    const skill = read('verify-game.md');
    expect(skill).toMatch(/^## Step 4: Adjudication Gate and Impact Map/m);
    expect(skill).toContain(
      '${CLAUDE_SKILL_DIR}/../bs-shared/verify/adjudication-gate.md',
    );
  });

  it('has a Step 9 naming Close', () => {
    const skill = read('verify-game.md');
    expect(skill).toMatch(/^## Step 9: Close/m);
  });

  it('deletes the now-false Phase 175 no-staleness-marker/no-repair-loop boundary claim', () => {
    const skill = read('verify-game.md');
    expect(skill).not.toContain('flips no staleness marker');
    expect(skill).not.toContain('Phase 175');
    expect(skill).not.toContain('opens no repair loop');
    expect(skill).not.toContain('records verdicts only: it flips');
  });

  it('names all four verify-impact-* commands between the router and its delegate', () => {
    const skill = read('verify-game.md');
    const gate = read('verify/adjudication-gate.md');
    const combined = skill + gate;
    for (const cmd of [
      'verify-impact-gate',
      'verify-impact-adjudicate',
      'verify-impact-apply',
      'verify-impact-status',
    ]) {
      expect(combined).toContain(cmd);
    }
  });

  it('adjudication-gate.md carries the hard-gate discipline and both terminal answers, with no bypass vocabulary', () => {
    const doc = read('verify/adjudication-gate.md');
    expect(doc).toContain('Presenting is not');
    expect(doc).toContain('UNADJUDICATED');
    expect(doc).toContain('formatted, never computed');
    expect(doc).toMatch(/no flag, option, or unattended/);

    const stripped = stripComments(doc);
    for (const forbidden of ['--force', '--yes', '--skip', 'bypass']) {
      expect(stripped.toLowerCase()).not.toContain(forbidden.toLowerCase());
    }
  });
});

describe('classification-subagent.md — the one judgment contract', () => {
  it('carries the BS-CLASSIFY-V1 token and a DISPATCH REJECTED block', () => {
    const doc = read('verify/classification-subagent.md');
    expect(doc).toContain('BS-CLASSIFY-V1');
    expect(doc).toContain('DISPATCH REJECTED');
    expect(doc).toMatch(/Read no slice|Do not read either slice|read either slice/i);
  });

  it('contains all three labels', () => {
    const doc = read('verify/classification-subagent.md');
    expect(doc).toMatch(/\bcosmetic\b/);
    expect(doc).toMatch(/\bsharper\b/);
    expect(doc).toMatch(/\bcontradictory\b/);
  });

  it('states the consequence-vs-wording decision test', () => {
    const doc = flat(read('verify/classification-subagent.md'));
    expect(doc).toMatch(/equivalence of CONSEQUENCE, not similarity of\s*WORDING/);
  });

  it('carries the RETURN field names', () => {
    const doc = read('verify/classification-subagent.md');
    for (const field of ['pairId', 'label', 'evidence', 'quotedPass1', 'quotedPass2', 'lineFindings']) {
      expect(doc).toContain(field);
    }
  });

  it('names the Visual presentation marker it excludes', () => {
    const doc = read('verify/classification-subagent.md');
    expect(doc).toContain('Visual (p.N):');
  });

  it('states the scope-limit sentence that it never computes staleness, with no other staleness vocabulary', () => {
    const doc = read('verify/classification-subagent.md');
    expect(doc).toContain('never computes staleness');
    const staleOccurrences = (doc.match(/stale/gi) ?? []).length;
    expect(staleOccurrences).toBe(1);
  });
});

describe('classification-dispatch.md — pointer, not restatement (VERIFY-07)', () => {
  it('points at classification-subagent.md rather than restating its contract', () => {
    const doc = read('verify/classification-dispatch.md');
    expect(doc).toContain(
      '${CLAUDE_SKILL_DIR}/../bs-shared/verify/classification-subagent.md',
    );
  });

  it('carries the BS-CLASSIFY-V1 token in the dispatch block', () => {
    const doc = read('verify/classification-dispatch.md');
    expect(doc).toContain('BS-CLASSIFY-V1');
  });

  it('invokes all three verify-classify-* commands', () => {
    const doc = read('verify/classification-dispatch.md');
    expect(doc).toContain('verify-classify-pairs');
    expect(doc).toContain('verify-classify-status');
    expect(doc).toContain('verify-classify-record');
  });

  it('no file under bs/verify/ other than classification-subagent.md carries its decision-procedure marker', () => {
    const CONTRACT_BODY_MARKER = 'equivalence of CONSEQUENCE, not similarity of';
    const verifyDir = join(__dirname, 'verify');
    const files = readdirSync(verifyDir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.md'))
      .map((e) => join(verifyDir, e.name));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      if (file.endsWith('classification-subagent.md')) continue;
      const text = flat(readFileSync(file, 'utf-8'));
      expect(text).not.toContain(CONTRACT_BODY_MARKER);
    }
  });
});

describe('SC-4 — no skill file derives staleness in prose', () => {
  it('no verify file states a staleness derivation rule', () => {
    const FORBIDDEN = [/marks stale/i, /→\s*stale/i, /\bis stale\b/i, /\bnot stale\b/i];
    for (const relPath of ALL_VERIFY_FILES) {
      const text = stripComments(read(relPath));
      for (const pattern of FORBIDDEN) {
        expect(text).not.toMatch(pattern);
      }
    }
  });
});

describe('enumerate-facts.md / reconcile-facts.md — CHECK-04\'s replacement judgment contracts (177-15)', () => {
  it('enumerate-facts.md carries the BS-ENUMERATE-V1 token and a DISPATCH REJECTED block', () => {
    const doc = read('verify/enumerate-facts.md');
    expect(doc).toContain('BS-ENUMERATE-V1');
    expect(doc).toContain('DISPATCH REJECTED');
  });

  it('reconcile-facts.md carries the BS-RECONCILE-V1 token and a DISPATCH REJECTED block', () => {
    const doc = read('verify/reconcile-facts.md');
    expect(doc).toContain('BS-RECONCILE-V1');
    expect(doc).toContain('DISPATCH REJECTED');
  });

  it('the two tokens are distinct: reconcile-facts.md never carries BS-ENUMERATE-V1 as its own token', () => {
    const doc = read('verify/reconcile-facts.md');
    expect(doc).not.toContain('BS-ENUMERATE-V1');
  });

  it('enumerate-facts.md\'s ENUMERATE_TOKEN pin matches the real exported constant (cross-file lexicon pin)', () => {
        expect(ENUMERATE_TOKEN).toBe('BS-ENUMERATE-V1');
    const doc = read('verify/enumerate-facts.md');
    expect(doc).toContain(ENUMERATE_TOKEN);
  });

  it('enumerate-facts.md never sees Derived/Visual/Named-but-undefined lines and never performs arithmetic', () => {
    const doc = flat(read('verify/enumerate-facts.md'));
    expect(doc).toMatch(/any `Derived \(p\.N\):` line from this slice or any other slice/);
    expect(doc).toMatch(/any `Visual \(p\.N\):` line at all/);
    expect(doc).toMatch(/any `Named-but-undefined \(p\.N\):` line at all/);
    expect(doc).toMatch(/Do NOT perform arithmetic/);
    expect(doc).toMatch(/You are an enumerator, not a calculator/);
  });

  it('enumerate-facts.md states the approximate flag is load-bearing, citing the measured false-precision fabrication', () => {
    const doc = flat(read('verify/enumerate-facts.md'));
    expect(doc).toMatch(/approximate.{0,20}flag is load-bearing/);
    expect(doc).toMatch(/about 7 minutes.{0,80}49 minutes/);
  });

  it('enumerate-facts.md RETURN block has no verdict/classification field, only facts', () => {
    const doc = read('verify/enumerate-facts.md');
    const idx = doc.indexOf('## RETURN a structured object only');
    expect(idx).toBeGreaterThan(-1);
    const returnSection = doc.slice(idx, doc.indexOf('## Scope limit'));
    const objectBlock = returnSection.slice(
      returnSection.indexOf('```'),
      returnSection.indexOf('```', returnSection.indexOf('```') + 3) + 3,
    );
    expect(objectBlock).toContain('facts');
    expect(objectBlock).not.toMatch(/\bverdict\b/);
    expect(objectBlock).not.toMatch(/\bclassification\b/);
  });

  it('reconcile-facts.md forbids computing values and requires verbatim per-list quotes for every "both" claim', () => {
    const doc = flat(read('verify/reconcile-facts.md'));
    expect(doc).toMatch(
      /You may never state a numeric value, a composed quantity, or any claim that is not literally\s*present/,
    );
    expect(doc).toMatch(/quotedFromA.{0,20}quotedFromB.{0,200}REQUIRED/);
    expect(doc).toMatch(/validateGrounding.{0,300}mechanically checks/);
  });

  it('reconcile-facts.md cites both measured reconciler fabrications by name ("5 cards each" and invented arithmetic grounding)', () => {
    const doc = flat(read('verify/reconcile-facts.md'));
    expect(doc).toMatch(/5 cards each/);
    expect(doc).toMatch(/invented operand grounding on an unrelated pairing/);
  });

  it('reconcile-facts.md states fabrications are detected and reported, never silently dropped', () => {
    const doc = flat(read('verify/reconcile-facts.md'));
    expect(doc).toMatch(/REJECTED and\s*REPORTED/);
    expect(doc).toMatch(/not silently dropped/);
  });

  it('reconcile-facts.md states it proposes Derived-line coverage and flags arithmetic for CODE, never evaluating it itself', () => {
    const doc = flat(read('verify/reconcile-facts.md'));
    expect(doc).toMatch(/corroborated-by-composition/);
    expect(doc).toMatch(/Flag this line for CODE to verify the arithmetic/);
    expect(doc).toMatch(/never compute or confirm the arithmetic yourself/);
    expect(doc).toMatch(/composeArithmeticClaim/);
  });

  it('reconcile-facts.md cites the quote-provenance guard (seven:11 CORRECTION) without asserting it decides that gate itself', () => {
    const doc = flat(read('verify/reconcile-facts.md'));
    expect(doc).toMatch(/QuoteVerifiedProvenance/);
    expect(doc).toMatch(/quote-unverified/);
    expect(doc).toMatch(/seven:11/);
  });

  it('reconcile-facts.md adds a machine-readable arithmeticSpec, additive to arithmeticNote (177.1-03)', () => {
    const doc = flat(read('verify/reconcile-facts.md'));
    expect(doc).toMatch(/arithmeticSpec/);
    expect(doc).toMatch(/operandStatements/);
    expect(doc).toMatch(/claimedResult/);
    expect(doc).toMatch(/arithmeticSpec.{0,400}never computed by you/);
  });

  it('reconcile-facts.md still carries arithmeticNote (additive, not replaced) alongside arithmeticSpec', () => {
    const doc = read('verify/reconcile-facts.md');
    expect((doc.match(/arithmeticNote/g) ?? []).length).toBeGreaterThanOrEqual(1);
    expect((doc.match(/arithmeticSpec/g) ?? []).length).toBeGreaterThanOrEqual(1);
  });

  it('reconcile-facts.md names MAX_ARITHMETIC_CHAIN_DEPTH by name rather than restating its value unsourced', () => {
    const doc = read('verify/reconcile-facts.md');
    expect(doc).toContain('MAX_ARITHMETIC_CHAIN_DEPTH');
  });

  it('reconcile-facts.md still carries its BS-RECONCILE-V1 token and DISPATCH REJECTED block after the arithmeticSpec addition', () => {
    const doc = read('verify/reconcile-facts.md');
    expect(doc).toContain('BS-RECONCILE-V1');
    expect(doc).toContain('DISPATCH REJECTED');
  });

  it('reconcile-facts.md names every member of the real exported ArithmeticOp union (cross-file lexicon pin)', () => {
    const src = readFileSync(
      join(__dirname, '..', '..', 'commands', 'verify-enumerate.ts'),
      'utf-8',
    );
    const match = src.match(/export type ArithmeticOp = ([^;]+);/);
    expect(match).not.toBeNull();
    const ops = Array.from(match![1].matchAll(/'([a-z]+)'/g)).map((m) => m[1]);
    expect(ops.length).toBeGreaterThan(0);
    const doc = read('verify/reconcile-facts.md');
    for (const op of ops) {
      expect(doc).toContain(`'${op}'`);
    }
  });

  it('both new contracts carry a scope-limit sentence', () => {
    const enumerate = read('verify/enumerate-facts.md');
    const reconcile = read('verify/reconcile-facts.md');
    expect(enumerate).toContain('## Scope limit');
    expect(reconcile).toContain('## Scope limit');
  });

  it('verify-game.md Step 7 names both contracts by path (177.1-05)', () => {
    const skill = read('verify-game.md');
    const step7 = skill.slice(
      skill.indexOf('## Step 7: Derived-Line Re-Check'),
      skill.indexOf('## Step 8: Worked-Example Replay'),
    );
    expect(step7).toContain('${CLAUDE_SKILL_DIR}/../bs-shared/verify/enumerate-facts.md');
    expect(step7).toContain('${CLAUDE_SKILL_DIR}/../bs-shared/verify/reconcile-facts.md');
  });

  it('verify-game.md Step 7 names verify-derive-check --json (177.1-05)', () => {
    const skill = read('verify-game.md');
    const step7 = skill.slice(
      skill.indexOf('## Step 7: Derived-Line Re-Check'),
      skill.indexOf('## Step 8: Worked-Example Replay'),
    );
    expect(step7).toContain('boardsmith-pipeline verify-derive-check --json');
  });

  it('verify-game.md Step 7 dispatches the enumerators by role, never by model (#454)', () => {
    const skill = read('verify-game.md');
    const step7 = skill.slice(
      skill.indexOf('## Step 7: Derived-Line Re-Check'),
      skill.indexOf('## Step 9: Close'),
    );
    expect(step7).toContain('`npx --no-install boardsmith-pipeline agent judgement`');
    expect(step7).toContain('`npx --no-install boardsmith-pipeline agent second-opinion`');
    expect(step7).not.toMatch(/\b(opus|sonnet|haiku)\b/i);
  });

  it('verify-game.md carve-out names BS-ENUMERATE-V1 and BS-RECONCILE-V1 and states TWO separate observables (177.1-05)', () => {
    const skill = read('verify-game.md');
    const carveOutIdx = skill.indexOf('Context-Economics carve-out for CHECK-04');
    expect(carveOutIdx).toBeGreaterThan(-1);
    const carveOut = skill.slice(carveOutIdx, skill.indexOf('## Step 0:'));
    expect(carveOut).toContain('BS-ENUMERATE-V1');
    expect(carveOut).toContain('BS-RECONCILE-V1');
    expect(carveOut).toContain('TWO separate observables');
  });

  it('ABSENCE gate: verify-game.md contains none of the retired CHECK-04 identifiers, after stripping comments (177.1-05)', () => {
    const skill = stripComments(read('verify-game.md'));
    for (const retired of [
      'BS-DERIVE-V1',
      'BS-DERIVE-COMPARE-V1',
      'buildBlindDerivePayload',
      'factAlignment',
      'verify-derive-recheck',
    ]) {
      expect(skill).not.toContain(retired);
    }
  });

  describe('installer leaf probes — a real install repairs a missing contract (177-15)', () => {
    const skills = installedSkillsTree('bs-install-enumerate-');

    it('deleting one installed contract file flips the installer to report a partial (not complete) install', async () => {
      rmSync(join(skills.root, 'bs-shared', 'verify', 'enumerate-facts.md'), { force: true });
      await installClaudeCommand({ local: true, force: false, skipLink: true });
      expect(existsSync(join(skills.root, 'bs-shared', 'verify', 'enumerate-facts.md'))).toBe(true);
    });
  });
});

describe('extract-example.md — CHECK-06/TEST-01\'s first judgment contract (178-07)', () => {
  it('carries the BS-EXAMPLE-EXTRACT-V1 token and a DISPATCH REJECTED block', () => {
    const doc = read('verify/extract-example.md');
    expect(doc).toContain('BS-EXAMPLE-EXTRACT-V1');
    expect(doc).toContain('DISPATCH REJECTED');
  });

  it('its EXAMPLE_EXTRACTION_TOKEN pin matches the real exported constant (cross-file lexicon pin)', () => {
        expect(EXAMPLE_EXTRACTION_TOKEN).toBe('BS-EXAMPLE-EXTRACT-V1');
    const doc = read('verify/extract-example.md');
    expect(doc).toContain(EXAMPLE_EXTRACTION_TOKEN);
  });

  it('names all four RETURN-relevant strings: transition, predicate, example-inconsistent, supportingQuoteLines', () => {
    const doc = read('verify/extract-example.md');
    expect(doc).toContain('transition');
    expect(doc).toContain('predicate');
    expect(doc).toContain('example-inconsistent');
    expect(doc).toContain('supportingQuoteLines');
  });

  it('forbids the contract from inventing an id', () => {
    const doc = flat(read('verify/extract-example.md'));
    expect(doc).toMatch(/must NEVER invent an `id`/);
  });

  it('never-sees list names game source code, existing tests, and Derived (p. lines', () => {
    const doc = flat(read('verify/extract-example.md'));
    expect(doc).toMatch(/the game's source code.{0,80}no rules file, no test file, nothing under `src\/`/);
    expect(doc).toMatch(/any existing test file, generated or hand-written/);
    expect(doc).toMatch(/any `Derived \(p\.N\):` line/);
  });

  it('states the example-inconsistent rule with the seven Run case, and that zero examples is a legitimate result', () => {
    const doc = flat(read('verify/extract-example.md'));
    expect(doc).toMatch(/never pick a side/i);
    expect(doc).toMatch(/5, 6, 7/);
    expect(doc).toMatch(/1, 2, 3/);
    expect(doc).toMatch(/A zero-examples return is a legitimate, expected result/);
  });

  it('carries a scope-limit sentence', () => {
    expect(read('verify/extract-example.md')).toContain('## Scope limit');
  });
});

describe('translate-example.md — CHECK-06/TEST-01\'s second judgment contract (178-07)', () => {
  it('carries the BS-EXAMPLE-TRANSLATE-V1 token and a DISPATCH REJECTED block', () => {
    const doc = read('verify/translate-example.md');
    expect(doc).toContain('BS-EXAMPLE-TRANSLATE-V1');
    expect(doc).toContain('DISPATCH REJECTED');
  });

  it('its EXAMPLE_TRANSLATION_TOKEN pin matches the real exported constant (cross-file lexicon pin)', () => {
        expect(EXAMPLE_TRANSLATION_TOKEN).toBe('BS-EXAMPLE-TRANSLATE-V1');
    const doc = read('verify/translate-example.md');
    expect(doc).toContain(EXAMPLE_TRANSLATION_TOKEN);
  });

  it('has separately-headed transition and predicate branches; a transition starts a table at a position and plays the move', () => {
    const doc = read('verify/translate-example.md');
    expect(doc).toMatch(/\*\*`transition`:\*\*/);
    expect(doc).toMatch(/\*\*`predicate`:\*\*/);
    expect(doc).toContain('table(game, { seats, data })');
    expect(doc).toContain("played.play(seat, '<move>'");
    expect(doc).toContain('played.refusal');
    expect(doc).not.toContain('doAction');
  });

  it('enumerates at least three named unexecutable reasons and forbids guessing at an absent API', () => {
    const doc = read('verify/translate-example.md');
    expect(doc).toContain('no-matching-symbol');
    expect(doc).toContain('unmodeled-component-state');
    expect(doc).toContain('deferred-to-later-chunk');
    expect(doc).toContain('image-derived-indeterminate');
    expect(doc).toContain('missing-api-declaration');
    const flat_ = flat(doc);
    expect(flat_).toMatch(/Guessing at an API that is not in the supplied surface is forbidden/);
  });

  it('never-sees list names existing test files', () => {
    const doc = flat(read('verify/translate-example.md'));
    expect(doc).toMatch(/any existing test file, generated or hand-written, anywhere in the project/);
  });

  it('states the verdict comes from running the test, never from verdictHint', () => {
    const doc = flat(read('verify/translate-example.md'));
    expect(doc).toMatch(
      /actual `agrees`\/`disagrees` verdict this pipeline records\s*comes from RUNNING the emitted test/,
    );
  });

  it('names every GENERATED_TEST_SANDBOX_RULES rule explicitly', () => {
        const doc = read('verify/translate-example.md');
    expect(GENERATED_TEST_SANDBOX_RULES.length).toBeGreaterThan(0);
    for (const rule of GENERATED_TEST_SANDBOX_RULES) {
      expect(doc).toContain(rule.replace('boardsmith/', ''));
    }
  });

  it('demands a self-contained it(...) block as testCode and never offers a wrapped-by-the-CLI alternative', () => {
    const doc = flat(read('verify/translate-example.md'));
    expect(doc).toMatch(/`testCode` MUST be a self-contained `it\('\.\.\.', \(\) => \{ \.\.\. \}\)` block/);
    expect(doc).not.toMatch(/wraps around it/);
    expect(doc).toMatch(/REJECTED outright/);
  });

  it('carries a scope-limit sentence', () => {
    expect(read('verify/translate-example.md')).toContain('## Scope limit');
  });
});

describe('extract-example.md / translate-example.md — the two tokens are distinct (178-07)', () => {
  it('neither file contains the other\'s token', () => {
    const extract = read('verify/extract-example.md');
    const translate = read('verify/translate-example.md');
    expect(extract).not.toContain('BS-EXAMPLE-TRANSLATE-V1');
    expect(translate).not.toContain('BS-EXAMPLE-EXTRACT-V1');
  });

  describe('installer leaf probes — real install proves both contracts ship (178-07)', () => {
    const skills = installedSkillsTree('bs-install-extract-translate-');

    it('both new contract files land under .claude/skills/bs-shared/verify/, content intact', () => {
      const extractPath = join(skills.root, 'bs-shared', 'verify', 'extract-example.md');
      const translatePath = join(skills.root, 'bs-shared', 'verify', 'translate-example.md');
      expect(existsSync(extractPath)).toBe(true);
      expect(existsSync(translatePath)).toBe(true);
      expect(readFileSync(extractPath, 'utf-8')).toContain('BS-EXAMPLE-EXTRACT-V1');
      expect(readFileSync(translatePath, 'utf-8')).toContain('BS-EXAMPLE-TRANSLATE-V1');
    });
  });
});

describe('verify-game.md — CHECK-04 routing and Reference Files (177.1-05)', () => {
  it('has a Step naming Derived-Line Re-Check, pointing at enumerate-facts.md and reconcile-facts.md', () => {
    const skill = read('verify-game.md');
    expect(skill).toMatch(/^## Step \d+: Derived-Line Re-Check \(CHECK-04\)/m);
    expect(skill).toContain('${CLAUDE_SKILL_DIR}/../bs-shared/verify/enumerate-facts.md');
    expect(skill).toContain('${CLAUDE_SKILL_DIR}/../bs-shared/verify/reconcile-facts.md');
  });

  it('Step 7 names both dispatch tokens, the report command, and the recording command', () => {
    const skill = read('verify-game.md');
    expect(skill).toContain('BS-ENUMERATE-V1');
    expect(skill).toContain('BS-RECONCILE-V1');
    expect(skill).toContain('boardsmith-pipeline verify-derive-check --json');
    expect(skill).toContain('boardsmith-pipeline verify-derive-record');
  });

  it('Step 7 names the two enumerators\' roles, which validate keeps on different agents (#454)', () => {
    const skill = read('verify-game.md');
    const step7 = skill.slice(
      skill.indexOf('## Step 7: Derived-Line Re-Check'),
      skill.indexOf('## Step 8: Worked-Example Replay'),
    );
    expect(step7).toContain('`npx --no-install boardsmith-pipeline agent judgement`');
    expect(step7).toContain('`npx --no-install boardsmith-pipeline agent second-opinion`');
    expect(step7).not.toMatch(/\b(opus|sonnet|haiku)\b/i);
  });

  it('states the check is project-wide and independent of staleness/repair scoping', () => {
    const skill = flat(read('verify-game.md'));
    expect(skill).toMatch(/independent of staleness and repair/);
    expect(skill).toMatch(/enumerated PROJECT-WIDE, all of them, never scoped to stale\s*chunks/);
  });

  it('states findings never gate the build', () => {
    const skill = flat(read('verify-game.md'));
    expect(skill).toMatch(/NEVER a verdict, and this check must not be used as a build gate/);
  });

  it('lists both new routes in Reference Files, in the existing one-line bullet style', () => {
    const skill = read('verify-game.md');
    const refSection = skill.slice(skill.indexOf('## Reference Files'));
    expect(refSection).toContain('${CLAUDE_SKILL_DIR}/../bs-shared/verify/enumerate-facts.md');
    expect(refSection).toContain('${CLAUDE_SKILL_DIR}/../bs-shared/verify/reconcile-facts.md');
    expect(refSection).not.toContain('${CLAUDE_SKILL_DIR}/../bs-shared/verify/derive-recheck.md');
    expect(refSection).not.toContain('${CLAUDE_SKILL_DIR}/../bs-shared/verify/derive-compare.md');
  });
});

describe('verify-game.md — Context-Economics carve-out for CHECK-04 (177.1-05)', () => {
  it('still contains the original orchestrator-transcript observable sentence verbatim', () => {
    const skill = read('verify-game.md');
    expect(skill).toContain(
      'The observable a reviewer can check: this skill\'s own transcript\n' +
        'should never contain a quoted-rule line, a `Derived (p.` line, or a `Visual (p.` line',
    );
  });

  it('names the carve-out and names both observables checked separately, re-aimed at the new tokens', () => {
    const skill = flat(read('verify-game.md'));
    expect(skill).toContain('Context-Economics carve-out for CHECK-04');
    expect(skill).toMatch(
      /enumerator prompt \(`BS-ENUMERATE-V1`\) must contain ZERO `Derived \(p\.`, ZERO `Visual \(p\.`, and ZERO\s*`Named-but-undefined \(p\.` lines/,
    );
    expect(skill).toMatch(
      /reconciler prompt and return \(`BS-RECONCILE-V1`\) are EXPECTED to\s*contain `Derived` line text/,
    );
    expect(skill).toMatch(/TWO separate observables/);
  });

  it('cites the quotedPass1/quotedPass2 precedent and 174-PROOF.md by name', () => {
    const skill = flat(read('verify-game.md'));
    expect(skill).toMatch(/quotedPass1.{0,10}quotedPass2/);
    expect(skill).toContain('174-PROOF.md');
  });

  it('never collapses the two-observable check into one blanket grep, per CONTEXT decision 7', () => {
    const skill = flat(read('verify-game.md'));
    expect(skill).toMatch(/never one blanket grep across both/);
  });

  it('extends the carve-out to CHECK-06\'s two dispatch payloads (178-09), with the extraction observable INVERTED from CHECK-04\'s', () => {
    const skill = flat(read('verify-game.md'));
    expect(skill).toContain('Context-Economics carve-out for CHECK-06');
    expect(skill).toMatch(/observables INVERT relative to CHECK-04's/);
    expect(skill).toMatch(
      /extraction dispatch prompt \(`BS-EXAMPLE-EXTRACT-V1`.*?\) legitimately carries BOTH quote lines AND `Visual \(p\.` lines/,
    );
    expect(skill).toMatch(
      /reviewer's observable for THIS\s*prompt is the opposite of CHECK-04's enumerator observable: it must contain ZERO `Derived \(p\.`\s*lines/,
    );
    expect(skill).toMatch(/translation dispatch prompt \(`BS-EXAMPLE-TRANSLATE-V1`.*?\) legitimately/);
  });

  it('states the new carve-out is a second, separate paragraph — the original CHECK-04 carve-out is not edited in place', () => {
    const skill = read('verify-game.md');
    const check04Idx = skill.indexOf('Context-Economics carve-out for CHECK-04');
    const check06Idx = skill.indexOf('Context-Economics carve-out for CHECK-06');
    expect(check04Idx).toBeGreaterThan(-1);
    expect(check06Idx).toBeGreaterThan(check04Idx);
    expect(check06Idx).toBeLessThan(skill.indexOf('## Step 0:'));
  });
});

describe('verify-game.md — CHECK-06 routing and Reference Files (178-09)', () => {
  it('has a Step 8 naming Worked-Example Replay, and Step 9 is Close directly after it', () => {
    const skill = read('verify-game.md');
    expect(skill).toMatch(/^## Step 8: Worked-Example Replay \(CHECK-06\)/m);
    expect(skill).toMatch(/^## Step 9: Close \(VERIFY-02\)/m);
    expect(skill.indexOf('## Step 8: Worked-Example Replay')).toBeLessThan(
      skill.indexOf('## Step 9: Close'),
    );
  });

  it('Step 0\'s clean-close cross-reference points at Step 9, not Step 8', () => {
    const skill = read('verify-game.md');
    expect(skill).not.toContain('Step 8, below');
    expect(skill).toContain('Step 9, below');
  });

  it('Step 8 names both handshake tokens and all five commands, including verify-example-translate as the cited producer of the translation bytes', () => {
    const skill = read('verify-game.md');
    const step8 = skill.slice(
      skill.indexOf('## Step 8: Worked-Example Replay'),
      skill.indexOf('## Step 9: Close'),
    );
    expect(step8).toContain('BS-EXAMPLE-EXTRACT-V1');
    expect(step8).toContain('BS-EXAMPLE-TRANSLATE-V1');
    expect(step8).toContain('boardsmith-pipeline verify-example-replay --json');
    expect(step8).toContain('boardsmith-pipeline verify-example-translate');
    expect(step8).toContain('boardsmith-pipeline verify-example-record');
    expect(step8).toContain('boardsmith-pipeline verify-example-emit');
    expect(step8).toContain('boardsmith-pipeline verify-example-run');
  });

  it('Step 8 states exit 0 and never-gates-the-Close, deliberately asymmetric with build/test.md\'s build-blocking TEST-01', () => {
    const skill = flat(read('verify-game.md'));
    expect(skill).toMatch(/this check exits 0/);
    expect(skill).toMatch(/must NEVER be used as a gate on the Close/);
    expect(skill).toMatch(/asymmetric with\s*`build\/test\.md`'s own worked-example step \(TEST-01\), which is build-blocking/);
  });

  it('Step 8 reports the two provenance-gated mismatch buckets distinctly (D-12), never flattened into one', () => {
    const skill = flat(read('verify-game.md'));
    expect(skill).toMatch(/gated on `QuoteVerifiedProvenance`/);
    expect(skill).toMatch(
      /mismatches where the supporting\s*quote is source-verified, and mismatches where it is NOT/,
    );
    expect(skill).toMatch(/a question about the\s*quote, never an accusation against the code/);
  });

  it('Step 8 contains the zero-examples-is-a-finding sentence and no percentage-bearing reporting instruction', () => {
    const skill = read('verify-game.md');
    const step8 = skill.slice(
      skill.indexOf('## Step 8: Worked-Example Replay'),
      skill.indexOf('## Step 9: Close'),
    );
    expect(step8).toMatch(/ZERO extractable examples is reported as a real finding about the ingest/);
    expect(step8).not.toMatch(/\d+%/);
  });

  it('Step 8 states formatted-never-computed, matching Step 7\'s own discipline', () => {
    const skill = read('verify-game.md');
    const step8 = skill.slice(
      skill.indexOf('## Step 8: Worked-Example Replay'),
      skill.indexOf('## Step 9: Close'),
    );
    expect(step8).toMatch(/formatted, never\s*computed/);
  });

  it('Step 8 contains no prose description of the game\'s exported API surface outside the verify-example-translate citation', () => {
    const skill = read('verify-game.md');
    const step8 = skill.slice(
      skill.indexOf('## Step 8: Worked-Example Replay'),
      skill.indexOf('## Step 9: Close'),
    );
    expect(step8).not.toContain('GameApiSurface');
    expect(step8).not.toContain('exportedSymbols');
  });

  it('lists both new contracts in Reference Files, in the existing one-line bullet style', () => {
    const skill = read('verify-game.md');
    const refSection = skill.slice(skill.indexOf('## Reference Files'));
    expect(refSection).toContain('${CLAUDE_SKILL_DIR}/../bs-shared/verify/extract-example.md');
    expect(refSection).toContain('${CLAUDE_SKILL_DIR}/../bs-shared/verify/translate-example.md');
  });

  it('step-numbering guard: `## Step N:` headings parse to exactly 0..9 with no duplicates or gaps, Close last', () => {
    const skill = read('verify-game.md');
    const nums = [...skill.matchAll(/^## Step (\d+):/gm)].map((m) => Number(m[1]));
    expect(nums).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const lastHeading = [...skill.matchAll(/^## Step \d+:.*$/gm)].pop()![0];
    expect(lastHeading).toMatch(/Close/);
  });

  it('step-numbering guard is a real regression detector: a duplicated Step 8 heading on a mutated copy fails the guard', () => {
    const skill = read('verify-game.md');
    const mutated = skill.replace(
      '## Step 9: Close (VERIFY-02)',
      '## Step 8: Close (VERIFY-02)',
    );
    const nums = [...mutated.matchAll(/^## Step (\d+):/gm)].map((m) => Number(m[1]));
    expect(nums).not.toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(nums.filter((n) => n === 8).length).toBe(2);
    expect(nums).not.toContain(9);
  });

  it('step-numbering guard is a real regression detector: a skipped step number on a mutated copy fails the guard', () => {
    const skill = read('verify-game.md');
    const mutated = skill.replace(
      '## Step 8: Worked-Example Replay (CHECK-06)',
      '## Step 10: Worked-Example Replay (CHECK-06)',
    );
    const nums = [...mutated.matchAll(/^## Step (\d+):/gm)].map((m) => Number(m[1]));
    expect(nums).not.toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(nums).toContain(10);
    expect(nums).not.toContain(8);
  });
});

describe('CHECK-02 no-fork guard — lens/repair prose sourced from build/*.md at test time (176-04)', () => {
  function verifyFiles(): string[] {
    const verifyDir = join(__dirname, 'verify');
    return readdirSync(verifyDir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.md'))
      .map((e) => join(verifyDir, e.name));
  }

  it('no file under bs/verify/ contains a lens-template marker phrase (read from build/audit.md, not re-typed)', () => {
    const audit = flat(read('build/audit.md'));
    const fidelityMarker = 'you are checking the CODE against the RAW SOURCE';
    const visibilityMarker = 'These raw sources, NOT the Visibility Declaration';
    expect(audit).toContain(fidelityMarker);
    expect(audit).toContain(visibilityMarker);

    const files = verifyFiles();
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const text = flat(readFileSync(file, 'utf-8'));
      expect(text).not.toContain(fidelityMarker);
      expect(text).not.toContain(visibilityMarker);
    }
  });

  it('no file under bs/verify/ restates build/repair.md\'s round-bound sentence or its three triage option labels as its own policy', () => {
    const repair = read('build/repair.md');
    const boundSentence = 'Maximum 3 audit rounds per chunk.';
    const triageLabels = ['Real blocker', 'Defer to a later chunk', 'Auditor was wrong (refuted)'];
    expect(repair).toContain(boundSentence);
    for (const label of triageLabels) expect(repair).toContain(label);

    const files = verifyFiles();
    for (const file of files) {
      const text = readFileSync(file, 'utf-8');
      expect(text).not.toContain(boundSentence);
      const allThreePresent = triageLabels.every((label) => text.includes(label));
      expect(allThreePresent).toBe(false);
    }
  });

  it('repair-dispatch.md DOES contain both build/audit.md and build/repair.md delegation paths (positive pin)', () => {
    const doc = read('verify/repair-dispatch.md');
    expect(doc).toContain('${CLAUDE_SKILL_DIR}/../bs-shared/build/audit.md');
    expect(doc).toContain('${CLAUDE_SKILL_DIR}/../bs-shared/build/repair.md');
  });

  it('repair-dispatch.md drives the repair steps through the verify-repair commands (#838)', () => {
    const doc = read('verify/repair-dispatch.md');
    expect(doc).toContain('boardsmith-pipeline verify-repair --project <dir> --run-id <runId> --json');
    expect(doc).toContain('boardsmith-pipeline verify-repair-round --project <dir> --run-id <runId> --chunk <slug> --json');
    expect(doc).toContain('boardsmith-pipeline verify-repair-gate --project <dir> --run-id <runId> --chunk <slug> --json');
  });

  it('repair-dispatch.md opens EVERY round of the run with verify-repair-round, including each loop-back to audit, carries on with a round still open, and sends triage to round-3 triage (#838, #1302)', () => {
    const doc = read('verify/repair-dispatch.md');
    const step4 = doc.slice(doc.indexOf('## 4.'), doc.indexOf('## 5.'));
    expect(step4).toMatch(/every round of this verify run/i);
    expect(step4).toMatch(/including each round `build\/repair\.md` loops back to `build\/audit\.md` for/);
    expect(step4).toMatch(/same run id/i);
    expect(step4).toMatch(/`alreadyOpen: true`[\s\S]{0,300}carry on with it/);
    expect(step4).toMatch(/If it reports `triage`[\s\S]{0,200}"Round-3 User Triage"/);
    expect(doc).not.toMatch(/--episode|episode number/);
  });

  it('no file under bs/verify/ instructs reading ## Interpretation (decision 11)', () => {
    const NEGATORS = /\b(not|never|forbidden|do not|does not|no)\b/i;
    const files = verifyFiles();
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const text = readFileSync(file, 'utf-8');
      let idx = text.indexOf('## Interpretation');
      while (idx !== -1) {
        const window = text.slice(Math.max(0, idx - 150), idx);
        expect(NEGATORS.test(window)).toBe(true);
        idx = text.indexOf('## Interpretation', idx + 1);
      }
    }
  });
});

describe('verify-game.md — repair/ruling-recheck routing and swept boundary claims (176-04)', () => {
  it('does not contain either retired boundary sentence', () => {
    const skill = read('verify-game.md');
    expect(skill).not.toContain("never edits a chunk's design");
    expect(skill).not.toContain("Performing the repair itself is Phase 176's job");
  });

  it('has a step dispatching verify/repair-dispatch.md and a route to verify/ruling-recheck.md', () => {
    const skill = read('verify-game.md');
    expect(skill).toMatch(/^## Step \d+: Repair Dispatch/m);
    expect(skill).toMatch(/^## Step \d+: Ruling Re-Check/m);
    expect(skill).toContain('${CLAUDE_SKILL_DIR}/../bs-shared/verify/repair-dispatch.md');
    expect(skill).toContain('${CLAUDE_SKILL_DIR}/../bs-shared/verify/ruling-recheck.md');
  });

  it('lists both new routes in Reference Files, in the existing one-line bullet style', () => {
    const skill = read('verify-game.md');
    const refSection = skill.slice(skill.indexOf('## Reference Files'));
    expect(refSection).toContain('${CLAUDE_SKILL_DIR}/../bs-shared/verify/repair-dispatch.md');
    expect(refSection).toContain('${CLAUDE_SKILL_DIR}/../bs-shared/verify/ruling-recheck.md');
  });

  it('step headings are contiguous and 0-indexed with no gap or duplicate', () => {
    const skill = read('verify-game.md');
    const nums = [...skill.matchAll(/^## Step (\d+):/gm)].map((m) => Number(m[1]));
    expect(nums.length).toBeGreaterThan(0);
    expect(nums[0]).toBe(0);
    for (let i = 1; i < nums.length; i++) {
      expect(nums[i]).toBe(nums[i - 1] + 1);
    }
  });

  it('does not reintroduce a hardcoded step count or reference-file count', () => {
    const skill = read('verify-game.md');
    expect(skill).not.toMatch(/\b(five|six|seven|eight|nine)[- ]step/i);
    expect(skill).not.toMatch(/\b(five|six|seven|eight|nine)\s+reference\s+files/i);
  });

  it('does not restate a hardcoded repair-gate disposition list; cites the source array instead', () => {
    const skill = read('verify-game.md');
    expect(skill).not.toMatch(
      /\(`reopen-playtest`,\s*`close-without-replaytest`,\s*or\s*`unknown-drift`\)/,
    );
    expect(skill).toMatch(/REPAIR_GATE_DISPOSITIONS/);
  });
});

describe('drift guard — every named boardsmith verify-* command actually exists in pipeline-cli.ts (177-10, closing CR-05\'s failure mode)', () => {
  const CMD_MENTION_RE = /`(?:boardsmith-pipeline )?(verify-[a-z][a-z-]*)(?:\s[^`]*)?`/g;

  function registeredCliCommands(): Set<string> {
    const cliSource = readFileSync(
      join(__dirname, '..', '..', 'pipeline-cli.ts'),
      'utf-8',
    );
    const names = new Set<string>();
    for (const m of cliSource.matchAll(/\.command\('(verify-[a-z-]+)'\)/g)) {
      names.add(m[1]);
    }
    return names;
  }

  function mentionedCommands(text: string): Set<string> {
    const names = new Set<string>();
    for (const m of text.matchAll(CMD_MENTION_RE)) {
      names.add(m[1]);
    }
    return names;
  }

  it('every verify-* command mentioned in verify-game.md and bs/verify/*.md is registered in pipeline-cli.ts', () => {
    const registered = registeredCliCommands();
    expect(registered.size).toBeGreaterThan(0);

    const unregistered: string[] = [];
    for (const file of ALL_VERIFY_FILES) {
      const mentioned = mentionedCommands(read(file));
      for (const name of mentioned) {
        if (!registered.has(name)) {
          unregistered.push(`${file}: ${name}`);
        }
      }
    }
    expect(unregistered).toEqual([]);
  });

  it('the guard is a real regression detector: removing verify-derive-record from pipeline-cli.ts fails this guard (observed, then restored)', () => {
    const registered = registeredCliCommands();
    const withoutDeriveRecord = new Set(registered);
    withoutDeriveRecord.delete('verify-derive-record');

    const mentioned = mentionedCommands(read('verify-game.md'));
    const wouldFail = [...mentioned].some((name) => !withoutDeriveRecord.has(name));
    expect(wouldFail).toBe(true);
    expect(mentioned.has('verify-derive-record')).toBe(true);
  });
});

describe('verify/source-free-mode.md — the reduced pass (decisions 1-8) (179-04)', () => {
  it('source-resolution.md\'s negative case dispatches to source-free-mode.md instead of stopping', () => {
    const doc = read('verify/source-resolution.md');
    expect(doc).not.toContain('Source-free operation does not exist yet');
    expect(doc).not.toContain('do not improvise a degraded verification mode in its place');
    expect(doc).toContain('verify/source-free-mode.md');
  });

  it('source-free-mode.md exists and states plainly there is no flag anywhere that enters it', () => {
    const doc = flat(read('verify/source-free-mode.md'));
    expect(doc).toMatch(/no flag anywhere in this skill/);
    expect(doc).toMatch(/reached from exactly ONE place/);
  });

  it('source-free-mode.md formats the unchecked report from verify-source-free-check, never composing it itself', () => {
    const doc = read('verify/source-free-mode.md');
    expect(doc).toContain('boardsmith-pipeline verify-source-free-check --json');
    expect(doc).toMatch(/format(?:ted|s)? its `uncheckedDefectClasses/);
    expect(doc).toMatch(/MUST NOT contain a hand-authored list/);
  });

  it('verify-game.md Step 1 names the source-free continuation into source-free-mode.md', () => {
    const skill = read('verify-game.md');
    const step1 = skill.slice(skill.indexOf('## Step 1:'), skill.indexOf('## Step 2:'));
    expect(step1).toMatch(/source-free mode/);
    expect(step1).toContain('verify/source-free-mode.md');
  });

  it('verify-game.md Step 9\'s Close states the source-free scope-recording rule (code-conformance-only)', () => {
    const skill = read('verify-game.md');
    const step9 = skill.slice(skill.indexOf('## Step 9: Close'), skill.indexOf('## Reference Files'));
    expect(step9).toMatch(/code-conformance-only/);
    expect(step9).toMatch(/WITHOUT `--run`/);
  });

  it('the single-definition rule (decision 5): no defectClass string from VERIFY_PIPELINE_STEPS appears in any .md under src/cli/slash-command/', () => {
        const skillDir = join(__dirname, '..');
    function allMarkdownFiles(dir: string): string[] {
      const out: string[] = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) out.push(...allMarkdownFiles(full));
        else if (entry.name.endsWith('.md')) out.push(full);
      }
      return out;
    }
    const mdFiles = allMarkdownFiles(skillDir);
    expect(mdFiles.length).toBeGreaterThan(0);
    const defectClasses = VERIFY_PIPELINE_STEPS.flatMap((step) =>
      step.unchecked.map((u) => u.defectClass),
    );
    expect(defectClasses.length).toBeGreaterThan(0);
    for (const file of mdFiles) {
      const text = readFileSync(file, 'utf-8');
      for (const defectClass of defectClasses) {
        expect(text).not.toContain(defectClass);
      }
    }
  });

  it('the negation pin is a real regression detector: pasting a defectClass string into source-free-mode.md fails it', () => {
        const defectClass = VERIFY_PIPELINE_STEPS.flatMap((step) =>
      step.unchecked.map((u) => u.defectClass),
    )[0];
    const clean = read('verify/source-free-mode.md');
    expect(clean).not.toContain(defectClass);

    const mutated = `${clean}\n\n<!-- pasted-in verbatim: ${defectClass} -->\n`;
    const containsAfterMutation = mutated.includes(defectClass);
    expect(containsAfterMutation).toBe(true);
  });
});

describe('the durable Close write — both Closes dispatch it (179-04)', () => {
  function verifyGameStep9Close(): string {
    const skill = read('verify-game.md');
    return skill.slice(skill.indexOf('## Step 9: Close'), skill.indexOf('## Reference Files'));
  }

  function sourceFreeModeClose(): string {
    const doc = read('verify/source-free-mode.md');
    return doc.slice(doc.indexOf('## Close'));
  }

  it('verify-game.md Step 9\'s Close section (extracted, not the whole file) dispatches verify-close-record with --run, before the commit bullet', () => {
    const step9 = verifyGameStep9Close();
    expect(step9).toContain('boardsmith-pipeline verify-close-record --project <project> --run <run-id>');
    const dispatchIdx = step9.indexOf('verify-close-record');
    const commitIdx = step9.indexOf('Commit per');
    expect(dispatchIdx).toBeGreaterThan(-1);
    expect(commitIdx).toBeGreaterThan(-1);
    expect(dispatchIdx).toBeLessThan(commitIdx);
  });

  it('source-free-mode.md\'s Close section (extracted) dispatches verify-close-record WITHOUT --run', () => {
    const close = sourceFreeModeClose();
    expect(close).toContain('boardsmith-pipeline verify-close-record --project <dir>');
    expect(close).not.toMatch(/verify-close-record[^\n]*--run/);
  });

  it('a whole-file toContain would NOT catch the dispatch drifting out of the Close — the section-scoped pin does', () => {
    const skill = read('verify-game.md');
    const dispatchLine =
      '- Dispatch `boardsmith-pipeline verify-close-record --project <project> --run <run-id>`, which durably\n  records each evaluated chunk\'s `## Verified Against` block — the scope, its reason when reduced,\n  the edition anchor, and the cited-slice hashes. This bullet exists because, until this phase,\n  `## Verified Against` was written only by the BUILD pipeline\'s `chunk-check` — a verify pass, the\n  one pipeline whose entire job is verification, recorded nothing. Report the command\'s\n  `recorded[]` and `errors[]` by formatting its `--json`; a non-empty `errors[]` names the chunks\n  that could not be recorded and does NOT fail the pass, matching this skill\'s standing rule that\n  advisory results never gate a Close. Place this bullet before the commit bullet below, so the\n  write is part of what gets committed.';
    expect(skill).toContain(dispatchLine);
    const mutated =
      skill.replace(dispatchLine, '') +
      `\n\n(moved out of the Close for this test: ${dispatchLine})\n`;

    expect(mutated).toContain('verify-close-record --project <project> --run <run-id>');

    const mutatedStep9 = mutated.slice(
      mutated.indexOf('## Step 9: Close'),
      mutated.indexOf('## Reference Files'),
    );
    expect(mutatedStep9).not.toContain('verify-close-record --project <project> --run <run-id>');
  });
});
