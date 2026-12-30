import { DESIGN_DIR } from '../lib/project-paths.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { sha256Hex } from '../lib/hash.js';
import { renderIndex, EDITION_UNKNOWN, ingestArchiveCommand } from './ingest-archive.js';
import {
  computeVerificationScope,
  resolveCitedSlices,
  SCOPE_FULL,
  SCOPE_CODE_ONLY,
  SCOPE_REASONS,
  chunkCheckCommand,
  recordVerifiedAgainst,
  verifiedAgainstIsCurrent,
  VERIFIED_AGAINST_HEADING,
  VERIFIED_AGAINST_BEGIN,
  VERIFIED_AGAINST_END,
  VERIFIED_AGAINST_LABELS,
  VERIFIED_AGAINST_EMPTY,
  PROVENANCE_UNKNOWN,
  parseVerifiedAgainst,
  renderVerifiedAgainst,
  chunkProvenanceStatusCommand,
  type VerifiedAgainstRecord,
} from './chunk-provenance.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { ENGINE_REVISION } from '../../contract/index.js';
import { readChunkTemplate, withInterpretation, writeChunk } from './design-project.test-helper.js';
import { skillMarkdown } from '../slash-command/skill-markdown.test-helper.js';

let dir: string;

beforeEach(async () => {
  dir = tempTree('bs-chunk-provenance-');
});

async function makeProject(
  shape:
    | 'no-rulebook-project'
    | 'index-missing'
    | 'pre-provenance-project'
    | 'source-missing'
    | 'source-hash-mismatch'
    | 'source-hash-mismatch-hand-edited'
    | 'full',
): Promise<string> {
  const project = join(dir, `game-${shape}`);
  await fs.mkdir(project, { recursive: true });
  if (shape === 'no-rulebook-project') return project;

  const rulebookDir = join(project, DESIGN_DIR, 'rulebook');
  await fs.mkdir(rulebookDir, { recursive: true });
  if (shape === 'index-missing') return project;

  if (shape === 'pre-provenance-project') {
    await fs.writeFile(
      join(rulebookDir, 'INDEX.md'),
      [
        '# Rulebook Index — Hollow Keep',
        '',
        'Edition: none stated in the rulebook — © 2031 Two Herons Press (transcribed from `rules.pdf`, 2 pages)',
        '',
        'Term → slice cross-reference. Built from the `citedTerms[]` returned by the transcription pass.',
        '',
        '| Term | Slice |',
        '|---|---|',
        '| Horn | [01-setup-and-day-structure.md](01-setup-and-day-structure.md) |',
        '',
      ].join('\n'),
    );
    return project;
  }

  const sourceBuf = Buffer.from('%PDF-1.4 fake rulebook bytes for testing\n');
  const sourceHash = createHash('sha256').update(sourceBuf).digest('hex');
  const relArchivedPath = 'rulebook/source/rules.pdf';
  const archivedPath = join(project, DESIGN_DIR, relArchivedPath);

  await fs.writeFile(
    join(rulebookDir, 'INDEX.md'),
    renderIndex({
      gameName: 'game',
      edition: 'First Printing 2020',
      archivedPath: relArchivedPath,
      sourceHash,
      transcribed: '2026-07-28',
    }),
  );

  if (shape === 'source-missing') return project;

  await fs.mkdir(dirname(archivedPath), { recursive: true });

  if (shape === 'source-hash-mismatch' || shape === 'source-hash-mismatch-hand-edited') {
    await fs.writeFile(archivedPath, Buffer.from('entirely different bytes\n'));
    return project;
  }

  await fs.writeFile(archivedPath, sourceBuf);
  return project;
}

describe('computeVerificationScope — scope', () => {
  it('no rulebook/ directory at all → code-conformance-only, no-rulebook-project', async () => {
    const project = await makeProject('no-rulebook-project');
    const result = await computeVerificationScope(project);
    expect(result.scope).toBe(SCOPE_CODE_ONLY);
    expect(result.reason).toBe('no-rulebook-project');
  });

  it('rulebook/ exists, no INDEX.md → index-missing', async () => {
    const project = await makeProject('index-missing');
    const result = await computeVerificationScope(project);
    expect(result.scope).toBe(SCOPE_CODE_ONLY);
    expect(result.reason).toBe('index-missing');
  });

  it('INDEX.md with no Source hash: line → pre-provenance-project, distinct from source-missing', async () => {
    const project = await makeProject('pre-provenance-project');
    const result = await computeVerificationScope(project);
    expect(result.scope).toBe(SCOPE_CODE_ONLY);
    expect(result.reason).toBe('pre-provenance-project');
    expect(result.reason).not.toBe('source-missing');
  });

  it('Source: + Source hash: recorded but archived file absent → source-missing', async () => {
    const project = await makeProject('source-missing');
    const result = await computeVerificationScope(project);
    expect(result.scope).toBe(SCOPE_CODE_ONLY);
    expect(result.reason).toBe('source-missing');
  });

  it('archived file present, bytes differ from recorded hash → source-hash-mismatch', async () => {
    const project = await makeProject('source-hash-mismatch');
    const result = await computeVerificationScope(project);
    expect(result.scope).toBe(SCOPE_CODE_ONLY);
    expect(result.reason).toBe('source-hash-mismatch');
  });

  it('archived file present, hash matches → full, reason omitted (not a placeholder)', async () => {
    const project = await makeProject('full');
    const result = await computeVerificationScope(project);
    expect(result.scope).toBe(SCOPE_FULL);
    expect(result.reason).toBeUndefined();
    expect('reason' in result === false || result.reason === undefined).toBe(true);
  });

  it('INVARIANT: correct recorded hash but a deleted file returns source-missing, not full', async () => {
    const project = await makeProject('full');
    const relArchivedPath = 'rulebook/source/rules.pdf';
    await fs.rm(join(project, DESIGN_DIR, relArchivedPath));
    const result = await computeVerificationScope(project);
    expect(result.scope).toBe(SCOPE_CODE_ONLY);
    expect(result.reason).toBe('source-missing');
  });

  it('INVARIANT: present file but a rewritten hash returns source-hash-mismatch, not full', async () => {
    const project = await makeProject('full');
    const relArchivedPath = 'rulebook/source/rules.pdf';
    await fs.writeFile(join(project, DESIGN_DIR, relArchivedPath), Buffer.from('rewritten, tampered bytes\n'));
    const result = await computeVerificationScope(project);
    expect(result.scope).toBe(SCOPE_CODE_ONLY);
    expect(result.reason).toBe('source-hash-mismatch');
  });

  it('carries the INDEX Source hash: value as the edition anchor, edition passed through normalizeEdition', async () => {
    const project = await makeProject('full');
    const result = await computeVerificationScope(project);
    expect(result.sourceHash).toMatch(/^[0-9a-f]{64}$/);
    expect(result.edition).toBe('First Printing 2020');
  });

  it('normalizes a recognisably-empty edition through normalizeEdition, even in reduced scope', async () => {
    const project = await makeProject('source-missing');
    const result = await computeVerificationScope(project);
    expect(result.edition).toBe('First Printing 2020');
  });
});

async function archiveRulesWithReference(referenceBytes: Buffer): Promise<string> {
  const project = join(dir, 'larkspur');
  await fs.mkdir(project, { recursive: true });
  const rules = join(dir, 'RULES.md');
  const reference = join(dir, 'REFERENCE.md');
  await fs.writeFile(rules, '# Rules\n\nBattles follow the reference.\n');
  await fs.writeFile(reference, referenceBytes);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await ingestArchiveCommand(rules, { project, json: true, additionalSource: [reference] });
  } finally {
    vi.restoreAllMocks();
  }
  return project;
}

describe('computeVerificationScope — additional sources (#305)', () => {
  const REFERENCE_BYTES = Buffer.from('# Reference\n\nUnit stats.\n');
  const REFERENCE_HASH = createHash('sha256').update(REFERENCE_BYTES).digest('hex');
  const REL_REFERENCE = 'rulebook/source/REFERENCE.md';

  const projectWithReference = () => archiveRulesWithReference(REFERENCE_BYTES);

  it('every recorded source present and matching → full, each additional source listed', async () => {
    const project = await projectWithReference();
    const result = await computeVerificationScope(project);
    expect(result.scope).toBe(SCOPE_FULL);
    expect(result.additionalSources).toEqual([{ sourcePath: REL_REFERENCE, sourceHash: REFERENCE_HASH }]);
    expect(result.failedAdditionalSources).toEqual([]);
  });

  it('text sources checked out with CRLF (core.autocrlf=true) still match their recorded hashes → full (#2121)', async () => {
    const project = await projectWithReference();
    for (const rel of ['rulebook/source/RULES.md', REL_REFERENCE]) {
      const path = join(project, DESIGN_DIR, rel);
      await fs.writeFile(path, (await fs.readFile(path, 'utf-8')).replaceAll('\n', '\r\n'));
    }
    const result = await computeVerificationScope(project);
    expect(result.reason).toBeUndefined();
    expect(result.scope).toBe(SCOPE_FULL);
  });

  it('text sources archived with CRLF and checked out with LF still match their recorded hashes → full (#2121)', async () => {
    const project = join(dir, 'windows-ingest');
    await fs.mkdir(project, { recursive: true });
    const rules = join(dir, 'CRLF-RULES.md');
    const reference = join(dir, 'CRLF-REFERENCE.md');
    await fs.writeFile(rules, '# Rules\r\n\r\nBattles follow the reference.\r\n');
    await fs.writeFile(reference, '# Reference\r\n\r\nUnit stats.\r\n');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await ingestArchiveCommand(rules, { project, json: true, additionalSource: [reference] });
    } finally {
      vi.restoreAllMocks();
    }
    for (const rel of ['rulebook/source/CRLF-RULES.md', 'rulebook/source/CRLF-REFERENCE.md']) {
      const path = join(project, DESIGN_DIR, rel);
      await fs.writeFile(path, (await fs.readFile(path, 'utf-8')).replaceAll('\r\n', '\n'));
    }
    const result = await computeVerificationScope(project);
    expect(result.reason).toBeUndefined();
    expect(result.scope).toBe(SCOPE_FULL);
  });

  it('an additional source whose archived copy is gone → additional-source-missing, naming it', async () => {
    const project = await projectWithReference();
    await fs.rm(join(project, DESIGN_DIR, REL_REFERENCE));
    const result = await computeVerificationScope(project);
    expect(result.scope).toBe(SCOPE_CODE_ONLY);
    expect(result.reason).toBe('additional-source-missing');
    expect(result.additionalSources).toEqual([]);
    expect(result.failedAdditionalSources).toEqual([
      { sourcePath: REL_REFERENCE, sourceHash: REFERENCE_HASH, reason: 'additional-source-missing' },
    ]);
  });

  it('an additional source whose archived bytes changed → additional-source-hash-mismatch, naming it', async () => {
    const project = await projectWithReference();
    await fs.writeFile(join(project, DESIGN_DIR, REL_REFERENCE), '# Reference\n\nUnit stats, rebalanced.\n');
    const result = await computeVerificationScope(project);
    expect(result.scope).toBe(SCOPE_CODE_ONLY);
    expect(result.reason).toBe('additional-source-hash-mismatch');
    expect(result.failedAdditionalSources).toEqual([
      { sourcePath: REL_REFERENCE, sourceHash: REFERENCE_HASH, reason: 'additional-source-hash-mismatch' },
    ]);
  });

  it('a primary-source problem takes precedence, and the additional-source failure is still reported', async () => {
    const project = await projectWithReference();
    await fs.writeFile(join(project, DESIGN_DIR, 'rulebook/source/RULES.md'), 'rewritten rules\n');
    await fs.rm(join(project, DESIGN_DIR, REL_REFERENCE));
    const result = await computeVerificationScope(project);
    expect(result.reason).toBe('source-hash-mismatch');
    expect(result.failedAdditionalSources).toEqual([
      { sourcePath: REL_REFERENCE, sourceHash: REFERENCE_HASH, reason: 'additional-source-missing' },
    ]);
  });

  it('chunk-check records the reduced scope, and the record parses back', async () => {
    const project = await projectWithReference();
    await fs.writeFile(join(project, DESIGN_DIR, REL_REFERENCE), 'changed\n');
    await writeChunk(project, 'battle', withInterpretation(await readChunkTemplate(), 'Cites rulebook/INDEX.md.'));
    await recordVerifiedAgainst('battle', { project });
    const chunkText = await fs.readFile(join(project, DESIGN_DIR, 'chunks', 'battle', 'CHUNK.md'), 'utf-8');
    const parsed = parseVerifiedAgainst(chunkText);
    expect(parsed.blockMalformed).toBe(false);
    expect(parsed.state).toBe(SCOPE_CODE_ONLY);
    expect(parsed.reason).toBe('additional-source-hash-mismatch');
  });
});

describe('chunk-check — scope narrows to the documents a chunk\'s slices came from (#311)', () => {
  const REL_RULES = 'rulebook/source/RULES.md';
  const REL_REFERENCE = 'rulebook/source/REFERENCE.md';

  async function chunkCiting(slice: string): Promise<string> {
    const project = await archiveRulesWithReference(Buffer.from('# Reference\n\nUnit stats.\n'));
    const rulebook = join(project, DESIGN_DIR, 'rulebook');
    await fs.writeFile(join(rulebook, '01-turn.md'), `# Turn\n\nSource: ${REL_RULES}\n\np.1, Turn:\n"Draw."\n`);
    await fs.writeFile(
      join(rulebook, '01-reference-units.md'),
      `# Units\n\nSource: ${REL_REFERENCE}\n\np.1, Units:\n"Tanks."\n`,
    );
    await fs.writeFile(join(rulebook, '02-unattributed.md'), '# Old\n\np.2, Old:\n"Before #311."\n');
    await fs.writeFile(
      join(rulebook, '03-elsewhere.md'),
      '# Elsewhere\n\nSource: rulebook/source/other.pdf\n\np.3, Elsewhere:\n"?"\n',
    );
    await writeChunk(project, 'c', withInterpretation(await readChunkTemplate(), `Cites rulebook/${slice}.`));
    return project;
  }

  async function recordedScope(project: string) {
    await recordVerifiedAgainst('c', { project });
    return parseVerifiedAgainst(await fs.readFile(join(project, DESIGN_DIR, 'chunks', 'c', 'CHUNK.md'), 'utf-8'));
  }

  async function scopeAfterRewriting(slice: string, changed: string) {
    const project = await chunkCiting(slice);
    await fs.writeFile(join(project, DESIGN_DIR, changed), 'rewritten\n');
    return recordedScope(project);
  }

  it('a changed companion leaves a chunk built only on the rulebook at full scope', async () => {
    const parsed = await scopeAfterRewriting('01-turn.md', REL_REFERENCE);
    expect(parsed.state).toBe(SCOPE_FULL);
    expect(parsed.additionalSources).toEqual([]);
  });

  it.each([
    ['a chunk built on its slices', '01-reference-units.md'],
    ['a chunk citing a slice that names no document, since it may have come from any', '02-unattributed.md'],
  ])('a changed companion reduces %s, naming why', async (_what, slice) => {
    const parsed = await scopeAfterRewriting(slice, REL_REFERENCE);
    expect(parsed.state).toBe(SCOPE_CODE_ONLY);
    expect(parsed.reason).toBe('additional-source-hash-mismatch');
  });

  it('a changed rulebook leaves a chunk built only on the companion at full scope', async () => {
    const parsed = await scopeAfterRewriting('01-reference-units.md', REL_RULES);
    expect(parsed.state).toBe(SCOPE_FULL);
  });

  it('a slice naming a document INDEX.md does not record → slice-source-unrecorded', async () => {
    const project = await chunkCiting('03-elsewhere.md');
    const parsed = await recordedScope(project);
    expect(parsed.state).toBe(SCOPE_CODE_ONLY);
    expect(parsed.reason).toBe('slice-source-unrecorded');
  });
});

describe('cited slices — resolveCitedSlices', () => {
  const HOLLOW_KEEP_SLICES = [
    '00-visual-survey.md',
    '01-setup-and-day-structure.md',
    '02-order-cards-and-nightfall.md',
  ];
  const LARKSPUR_SLICES = [
    '00-visual-survey.md',
    '01-terms-and-deck.md',
    '01-overview-and-rounds.md',
    '02-playing-alone.md',
  ];

  it('a full-filename citation matching a file in rulebook/ resolves to that path', () => {
    const text =
      '— cites RULINGS.md Ruling 6; rulebook/01-setup-and-day-structure.md, "Laying the table" steps 2–3 (p.1); rulebook/02-order-cards-and-nightfall.md, HORN (p.2).';
    const { resolved, unresolved } = resolveCitedSlices(text, HOLLOW_KEEP_SLICES);
    expect(resolved).toContain('rulebook/01-setup-and-day-structure.md');
    expect(resolved).toContain('rulebook/02-order-cards-and-nightfall.md');
    expect(unresolved).toEqual([]);
  });

  it('rulebook/02 p.4 shorthand resolves to the unique 02--prefixed slice', () => {
    const text =
      'resting on the printed Advice "From the third Dawn on you should be holding four Orders." (rulebook/02, Advice bullet 1, p.2)';
    const { resolved } = resolveCitedSlices(text, HOLLOW_KEEP_SLICES);
    expect(resolved).toEqual(['rulebook/02-order-cards-and-nightfall.md']);
  });

  it('trailing punctuation variants (** } . possessive) all resolve to the same slice', () => {
    const boldedFilename =
      '- **rulebook/02-order-cards-and-nightfall.md** (p.2) — surfaced by INDEX.md on the terms `bells`.';
    const bracedFilename =
      'No slice outside {rulebook/01-setup-and-day-structure.md, rulebook/02-order-cards-and-nightfall.md} was surfaced.';
    const trailingPeriod =
      "The chunk's cited slice was rulebook/02-order-cards-and-nightfall.md. INDEX.md searches for this chunk's key terms surfaced the following additional slices, now cited above:";
    const trailingShorthandPeriod =
      'The chunk previously cited only rulebook/01.';
    const possessive =
      'branches from rulebook/02\'s printed text.';

    expect(resolveCitedSlices(boldedFilename, HOLLOW_KEEP_SLICES).resolved).toEqual([
      'rulebook/02-order-cards-and-nightfall.md',
    ]);
    expect(resolveCitedSlices(bracedFilename, HOLLOW_KEEP_SLICES).resolved.sort()).toEqual(
      ['rulebook/01-setup-and-day-structure.md', 'rulebook/02-order-cards-and-nightfall.md'].sort(),
    );
    expect(resolveCitedSlices(trailingPeriod, HOLLOW_KEEP_SLICES).resolved).toEqual([
      'rulebook/02-order-cards-and-nightfall.md',
    ]);
    expect(resolveCitedSlices(trailingShorthandPeriod, HOLLOW_KEEP_SLICES).resolved).toEqual([
      'rulebook/01-setup-and-day-structure.md',
    ]);
    expect(resolveCitedSlices(possessive, HOLLOW_KEEP_SLICES).resolved).toEqual([
      'rulebook/02-order-cards-and-nightfall.md',
    ]);
  });

  it('rulebook/00-visual-survey.md resolves — it is a real slice file', () => {
    const text =
      '- **rulebook/00-visual-survey.md** — the durable record of the p.1 table drawing: two facing lines of Towers.';
    const { resolved } = resolveCitedSlices(text, HOLLOW_KEEP_SLICES);
    expect(resolved).toEqual(['rulebook/00-visual-survey.md']);
  });

  it('DESIGN.md / RULINGS.md / SKETCH.md / src/... citations produce no entries — no rulebook/ prefix', () => {
    const text =
      '— cites src/rules/elements.ts (`PlanSlot`, per-slot `contentsVisibleToOwner()`); DECISIONS.md Decision 41 (row is PUBLIC) and Decision 22. — cites RULINGS.md Ruling 6; DESIGN.md Section 4; SKETCH.md, Ordered Chunk List (scope boundary, not a rules claim). — cites src/rules/game.ts:695-720.';
    const { resolved, unresolved } = resolveCitedSlices(text, HOLLOW_KEEP_SLICES);
    expect(resolved).toEqual([]);
    expect(unresolved).toEqual([]);
  });

  it('an ambiguous shorthand (a rulebook with two 01- slices) is UNRESOLVED, recorded verbatim, never guessed', () => {
    // Two slices begin `01-`, so `rulebook/01` is ambiguous.
    const text = 'This mechanic is defined per rulebook/01, Setup section.';
    const { resolved, unresolved } = resolveCitedSlices(text, LARKSPUR_SLICES);
    expect(unresolved).toContain('rulebook/01');
    expect(resolved).not.toContain('rulebook/01-terms-and-deck.md');
    expect(resolved).not.toContain('rulebook/01-overview-and-rounds.md');
    expect(resolved).toEqual([]);
  });

  it('a citation naming a slice that does not exist is UNRESOLVED, recorded verbatim', () => {
    const text = 'See rulebook/09-does-not-exist.md for the missing rule.';
    const { resolved, unresolved } = resolveCitedSlices(text, HOLLOW_KEEP_SLICES);
    expect(resolved).toEqual([]);
    expect(unresolved).toEqual(['rulebook/09-does-not-exist.md']);
  });

  it('resolved output is de-duplicated and sorted — 40 citations of the same slice yield one entry', () => {
    const text = Array(40).fill('cites rulebook/02, p.2').join('. ');
    const { resolved } = resolveCitedSlices(text, HOLLOW_KEEP_SLICES);
    expect(resolved).toEqual(['rulebook/02-order-cards-and-nightfall.md']);
  });

  it('a chunk citing nothing at all yields empty resolved AND empty unresolved', () => {
    const text = 'This chunk implements the discard phase. No external citations here.';
    const { resolved, unresolved } = resolveCitedSlices(text, HOLLOW_KEEP_SLICES);
    expect(resolved).toEqual([]);
    expect(unresolved).toEqual([]);
  });
});

describe('chunk-check', () => {
  let exitCode: typeof process.exitCode;
  beforeEach(() => {
    exitCode = process.exitCode;
    process.exitCode = undefined;
  });
  afterEach(() => {
    process.exitCode = exitCode;
  });

  // resolveCitedSlices resolves against a directory listing, so the slice files must exist.
  async function makeCheckProject(): Promise<{ project: string; sliceHash: string }> {
    const project = join(dir, 'game-check');
    const rulebookDir = join(project, DESIGN_DIR, 'rulebook');
    await fs.mkdir(rulebookDir, { recursive: true });

    const sourceBuf = Buffer.from('%PDF-1.4 fake rulebook bytes for chunk-check testing\n');
    const sourceHash = createHash('sha256').update(sourceBuf).digest('hex');
    const relArchivedPath = 'rulebook/source/rules.pdf';
    await fs.writeFile(
      join(rulebookDir, 'INDEX.md'),
      renderIndex({
        gameName: 'game-check',
        edition: 'First Printing 2020',
        archivedPath: relArchivedPath,
        sourceHash,
        transcribed: '2026-07-28',
      }),
    );
    await fs.mkdir(join(project, DESIGN_DIR, 'rulebook', 'source'), { recursive: true });
    await fs.writeFile(join(project, DESIGN_DIR, relArchivedPath), sourceBuf);

    const sliceBuf = Buffer.from('# Setup and Day Structure\n\nReal slice content for hashing.\n');
    const sliceHash = createHash('sha256').update(sliceBuf).digest('hex');
    await fs.writeFile(join(rulebookDir, '01-setup-and-day-structure.md'), sliceBuf);
    await fs.writeFile(join(rulebookDir, '02-unrelated-slice.md'), '# Unrelated\n');

    return { project, sliceHash };
  }

  async function makeChunk(project: string, slug: string, interpretation: string): Promise<string> {
    return writeChunk(project, slug, withInterpretation(await readChunkTemplate(), interpretation));
  }

  const HORN_CITES =
    '1. A Horn goes before every other Order — cites rulebook/01-setup-and-day-structure.md';

  it('finds the section by LINE, not by first substring — a prose mention above it must not truncate citations', async () => {
    const { project, sliceHash } = await makeCheckProject();
    const chunkPath = await makeChunk(project, 'prose-mention', HORN_CITES);
    const text = await fs.readFile(chunkPath, 'utf-8');
    await fs.writeFile(
      chunkPath,
      `<!-- required sections: "## Verified Against" must be present -->\n${text}`,
    );

    await chunkCheckCommand('prose-mention', { project, json: true }).catch(() => {});

    const after = await fs.readFile(chunkPath, 'utf-8');
    expect(after).toContain(`| rulebook/01-setup-and-day-structure.md | ${sliceHash} |`);
  });

  it('refuses a CHUNK.md whose sections appear twice, and writes nothing (#1784)', async () => {
    const { project } = await makeCheckProject();
    const chunkPath = await makeChunk(project, 'horn', HORN_CITES);
    const doubled = (await fs.readFile(chunkPath, 'utf-8')).repeat(2);
    await fs.writeFile(chunkPath, doubled);

    await expect(chunkCheckCommand('horn', { project, json: true })).rejects.toThrow(
      /"## Step Checklist" appears 2 times/,
    );
    expect(await fs.readFile(chunkPath, 'utf-8')).toBe(doubled);
  });

  it('refuses a heading or checklist line inside an HTML comment, naming its line (#1784)', async () => {
    const { project } = await makeCheckProject();
    const chunkPath = await makeChunk(project, 'horn', HORN_CITES);
    const text = await fs.readFile(chunkPath, 'utf-8');
    const hidden = text.replace(
      /^## Redteam Rounds\n<!--/m,
      '## Redteam Rounds\n<!--\n### Redteam Round 2\n- claim 1 — outcome: stands',
    );
    expect(hidden).not.toBe(text);
    await fs.writeFile(chunkPath, hidden);
    const line = hidden.split('\n').indexOf('### Redteam Round 2') + 1;

    await expect(chunkCheckCommand('horn', { project, json: true })).rejects.toThrow(
      new RegExp(`Line ${line} .*inside an HTML comment.*### Redteam Round 2`),
    );
    expect(await fs.readFile(chunkPath, 'utf-8')).toBe(hidden);
  });

  it('accepts a heading in a code fence and `<!--` in a code span (#1784)', async () => {
    const { project } = await makeCheckProject();
    const chunkPath = await makeChunk(project, 'horn', HORN_CITES);
    const text = await fs.readFile(chunkPath, 'utf-8');
    await fs.writeFile(
      chunkPath,
      text.replace(
        /^Taste check: .*$/m,
        (line) => `${line}\n\nA note goes in a \`<!--\` comment, shaped like:\n\n\`\`\`md\n## Ceremony\n### Redteam Round 1\n- [ ] build\n\`\`\``,
      ),
    );

    await expect(chunkCheckCommand('horn', { project, json: true })).resolves.toBeUndefined();
  });

  it('writes the whole fenced section when none exists, and exits non-zero', async () => {
    const { project } = await makeCheckProject();
    await makeChunk(project, 'horn', HORN_CITES);
    await chunkCheckCommand('horn', { project, json: true });
    expect(process.exitCode).toBe(1);
    const text = await fs.readFile(join(project, DESIGN_DIR, 'chunks', 'horn', 'CHUNK.md'), 'utf-8');
    expect(text).toContain(VERIFIED_AGAINST_HEADING);
    expect(text).toContain(VERIFIED_AGAINST_BEGIN);
    expect(text).toContain(VERIFIED_AGAINST_END);
  });

  it('running again with nothing changed leaves the file byte-identical, exitCode undefined', async () => {
    const { project } = await makeCheckProject();
    await makeChunk(project, 'horn', HORN_CITES);
    await chunkCheckCommand('horn', { project, json: true });
    const after1 = await fs.readFile(join(project, DESIGN_DIR, 'chunks', 'horn', 'CHUNK.md'), 'utf-8');

    process.exitCode = undefined;
    await chunkCheckCommand('horn', { project, json: true });
    expect(process.exitCode).toBeUndefined();
    const after2 = await fs.readFile(join(project, DESIGN_DIR, 'chunks', 'horn', 'CHUNK.md'), 'utf-8');
    expect(after2).toBe(after1);
  });

  async function checkAttack(project: string, json = false): Promise<string> {
    process.exitCode = undefined;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await chunkCheckCommand('horn', { project, json });
    const out = log.mock.calls.map((c) => c.join(' ')).join('\n');
    log.mockRestore();
    return out;
  }

  describe('a skills reinstall is reported, never stale (#438)', () => {
    const skillsRoot = (project: string) => join(project, '.claude', 'skills');
    async function install(project: string, text: string): Promise<void> {
      await fs.mkdir(join(skillsRoot(project), 'bs-build-chunk'), { recursive: true });
      await fs.mkdir(join(skillsRoot(project), 'bs-shared'), { recursive: true });
      await fs.writeFile(join(skillsRoot(project), 'bs-build-chunk', 'SKILL.md'), text);
      await fs.writeFile(join(skillsRoot(project), 'bs-shared', 'SOURCE-HASH'), sha256Hex(text));
    }
    const chunkPath = (project: string) => join(project, DESIGN_DIR, 'chunks', 'horn', 'CHUNK.md');
    const skillsLine = (text: string) => /^Skills tree hash: (.*)$/m.exec(text)?.[1];

    it('keeps a closed chunk current, and its recorded skills hash, after the skills are reinstalled', async () => {
      const { project } = await makeCheckProject();
      await makeChunk(project, 'horn', HORN_CITES);
      await install(project, 'skill text v1\n');
      await chunkCheckCommand('horn', { project, json: true });
      const closed = await fs.readFile(chunkPath(project), 'utf-8');
      const recorded = skillsLine(closed);

      await install(project, 'skill text v2\n');
      const json = JSON.parse(await checkAttack(project, true));

      expect(process.exitCode).toBeUndefined();
      expect(await fs.readFile(chunkPath(project), 'utf-8')).toBe(closed);
      expect(await verifiedAgainstIsCurrent(project, 'horn')).toBe(true);
      expect(json.changed).toBe(false);
      expect(json.skillsTreeChanged.recorded).toBe(recorded);
      expect(json.skillsTreeChanged.installed).not.toBe(recorded);
    });

    it('says in plain words that the skills changed since the chunk was verified, and passes', async () => {
      const { project } = await makeCheckProject();
      await makeChunk(project, 'horn', HORN_CITES);
      await install(project, 'skill text v1\n');
      await chunkCheckCommand('horn', { project });
      await install(project, 'skill text v2\n');
      const out = await checkAttack(project);
      expect(process.exitCode).toBeUndefined();
      expect(out).toMatch(/up to date/);
      expect(out).toMatch(/skills have been reinstalled since horn was verified/i);
    });

    it('still makes the chunk stale when a cited rules slice changes, and records the skills installed now', async () => {
      const { project } = await makeCheckProject();
      await makeChunk(project, 'horn', HORN_CITES);
      await install(project, 'skill text v1\n');
      await chunkCheckCommand('horn', { project, json: true });
      const v1 = skillsLine(await fs.readFile(chunkPath(project), 'utf-8'));
      await install(project, 'skill text v2\n');
      await fs.writeFile(join(project, DESIGN_DIR, 'rulebook', '01-setup-and-day-structure.md'), '# Setup\n\nChanged.\n');

      expect(await verifiedAgainstIsCurrent(project, 'horn')).toBe(false);
      await checkAttack(project, true);
      expect(process.exitCode).toBe(1);
      const repaired = skillsLine(await fs.readFile(chunkPath(project), 'utf-8'));
      expect(repaired).toMatch(/^[0-9a-f]{64}$/);
      expect(repaired).not.toBe(v1);
    });

  });

  describe('the engine a chunk was verified against (#440)', () => {
    const chunkPath = (project: string) => join(project, DESIGN_DIR, 'chunks', 'horn', 'CHUNK.md');
    const engineLine = (text: string) => /^Engine revision: (.*)$/m.exec(text)?.[1];
    async function closedAttack(): Promise<{ project: string; text: string }> {
      const { project } = await makeCheckProject();
      await makeChunk(project, 'horn', HORN_CITES);
      await checkAttack(project, true);
      return { project, text: await fs.readFile(chunkPath(project), 'utf-8') };
    }

    it('records the engine contract revision, and a different revision makes the chunk stale', async () => {
      const { project, text } = await closedAttack();
      expect(engineLine(text)).toBe(String(ENGINE_REVISION));
      expect(text).not.toContain('BoardSmith version:');

      await fs.writeFile(chunkPath(project), text.replace(/^Engine revision: .*$/m, `Engine revision: ${ENGINE_REVISION - 1}`));
      expect(await verifiedAgainstIsCurrent(project, 'horn')).toBe(false);
      await checkAttack(project, true);
      expect(process.exitCode).toBe(1);
      expect(engineLine(await fs.readFile(chunkPath(project), 'utf-8'))).toBe(String(ENGINE_REVISION));
    });

    it('records the engine in a block from before #440 without making the chunk stale', async () => {
      const { project, text: current } = await closedAttack();
      const old = current.replace(/^Engine revision: .*$/m, 'BoardSmith version: 0.0.1');
      await fs.writeFile(chunkPath(project), old);

      expect(await verifiedAgainstIsCurrent(project, 'horn')).toBe(true);
      const out = await checkAttack(project);

      expect(process.exitCode).toBeUndefined();
      expect(await fs.readFile(chunkPath(project), 'utf-8')).toBe(current);
      expect(out).toMatch(/up to date/);
      expect(out).toContain(
        `horn was verified before its Verified Against block recorded the engine. It now records engine ` +
          `revision ${ENGINE_REVISION}, the one installed; that does not make the chunk stale. Commit ` +
          `design/chunks/horn/CHUNK.md.`,
      );
    });

    it('still makes a block from before #440 stale when what it was verified against changed', async () => {
      const { project, text } = await closedAttack();
      await fs.writeFile(chunkPath(project), text.replace(/^Engine revision: .*$/m, 'BoardSmith version: 0.0.1'));
      await fs.writeFile(join(project, DESIGN_DIR, 'rulebook', '01-setup-and-day-structure.md'), '# Setup\n\nChanged.\n');
      expect(await verifiedAgainstIsCurrent(project, 'horn')).toBe(false);
    });
  });

  it('the written body contains Scope/Rulebook edition/Rulebook source hash/Engine revision/Skills tree hash lines and a cited-slice hash row', async () => {
    const { project, sliceHash } = await makeCheckProject();
    await makeChunk(project, 'horn', HORN_CITES);
    await chunkCheckCommand('horn', { project, json: true });
    const text = await fs.readFile(join(project, DESIGN_DIR, 'chunks', 'horn', 'CHUNK.md'), 'utf-8');

    for (const label of [
      'Scope:',
      'Rulebook edition:',
      'Rulebook source hash:',
      'Engine revision:',
      'Skills tree hash:',
    ]) {
      expect(VERIFIED_AGAINST_LABELS).toContain(label);
      expect(text).toContain(label);
    }
    expect(text).toContain(`| rulebook/01-setup-and-day-structure.md | ${sliceHash} |`);
  });

  it('code-conformance-only scope writes a Reason: line carrying an enumerated code; full scope writes no Reason: line', async () => {
    const { project } = await makeCheckProject();
    await makeChunk(project, 'horn', HORN_CITES);
    await chunkCheckCommand('horn', { project, json: true });
    const fullText = await fs.readFile(join(project, DESIGN_DIR, 'chunks', 'horn', 'CHUNK.md'), 'utf-8');
    expect(fullText).not.toContain('Reason:');

    await fs.rm(join(project, DESIGN_DIR, 'rulebook', 'source', 'rules.pdf'));
    process.exitCode = undefined;
    await chunkCheckCommand('horn', { project, json: true });
    const reducedText = await fs.readFile(join(project, DESIGN_DIR, 'chunks', 'horn', 'CHUNK.md'), 'utf-8');
    expect(reducedText).toContain('Reason: source-missing');
    expect(SCOPE_REASONS).toContain('source-missing');
  });

  it("the recorded slice hash equals the SHA-256 of that slice file's actual bytes, computed independently", async () => {
    const { project } = await makeCheckProject();
    await makeChunk(project, 'horn', HORN_CITES);
    await chunkCheckCommand('horn', { project, json: true });
    const text = await fs.readFile(join(project, DESIGN_DIR, 'chunks', 'horn', 'CHUNK.md'), 'utf-8');

    const sliceBytes = await fs.readFile(join(project, DESIGN_DIR, 'rulebook', '01-setup-and-day-structure.md'));
    const independentHash = createHash('sha256').update(sliceBytes).digest('hex');
    expect(text).toContain(`| rulebook/01-setup-and-day-structure.md | ${independentHash} |`);
  });

  it("editing a slice file and re-running rewrites that row's hash and exits 1", async () => {
    const { project } = await makeCheckProject();
    await makeChunk(project, 'horn', HORN_CITES);
    await chunkCheckCommand('horn', { project, json: true });

    process.exitCode = undefined;
    await fs.appendFile(join(project, DESIGN_DIR, 'rulebook', '01-setup-and-day-structure.md'), '\nAn added rule.\n');
    const newBytes = await fs.readFile(join(project, DESIGN_DIR, 'rulebook', '01-setup-and-day-structure.md'));
    const newHash = createHash('sha256').update(newBytes).digest('hex');

    await chunkCheckCommand('horn', { project, json: true });
    expect(process.exitCode).toBe(1);
    const text = await fs.readFile(join(project, DESIGN_DIR, 'chunks', 'horn', 'CHUNK.md'), 'utf-8');
    expect(text).toContain(`| rulebook/01-setup-and-day-structure.md | ${newHash} |`);
  });

  it('unresolved citations are recorded verbatim under Unresolved citations:; a chunk with none omits the list', async () => {
    const { project } = await makeCheckProject();
    await makeChunk(
      project,
      'horn',
      '1. A Horn goes before every other Order — cites rulebook/09-does-not-exist.md',
    );
    await chunkCheckCommand('horn', { project, json: true });
    const text = await fs.readFile(join(project, DESIGN_DIR, 'chunks', 'horn', 'CHUNK.md'), 'utf-8');
    expect(text).toContain('Unresolved citations:');
    expect(text).toContain('rulebook/09-does-not-exist.md');

    await makeChunk(project, 'cross', HORN_CITES);
    process.exitCode = undefined;
    await chunkCheckCommand('cross', { project, json: true });
    const crossText = await fs.readFile(join(project, DESIGN_DIR, 'chunks', 'cross', 'CHUNK.md'), 'utf-8');
    expect(crossText).not.toContain('Unresolved citations:');
  });

  describe('files git checked out with CRLF line endings (#2118)', () => {
    const toCrlf = async (path: string): Promise<void> =>
      fs.writeFile(path, (await fs.readFile(path, 'utf-8')).replaceAll('\n', '\r\n'));
    const chunkPath = (project: string): string => join(project, DESIGN_DIR, 'chunks', 'horn', 'CHUNK.md');

    it('a block recorded with LF is still current once the CHUNK.md is CRLF', async () => {
      const { project } = await makeCheckProject();
      await makeChunk(project, 'horn', HORN_CITES);
      await chunkCheckCommand('horn', { project, json: true });
      await toCrlf(chunkPath(project));
      expect(await verifiedAgainstIsCurrent(project, 'horn')).toBe(true);
    });

    it('a cited slice recorded with LF is still current once it is CRLF', async () => {
      const { project } = await makeCheckProject();
      await makeChunk(project, 'horn', HORN_CITES);
      await chunkCheckCommand('horn', { project, json: true });
      await toCrlf(join(project, DESIGN_DIR, 'rulebook', '01-setup-and-day-structure.md'));
      expect(await verifiedAgainstIsCurrent(project, 'horn')).toBe(true);
    });

    it('a CRLF block parses to the same cited slices and unresolved citations', async () => {
      const { project } = await makeCheckProject();
      await makeChunk(
        project,
        'horn',
        `${HORN_CITES}\n2. Hook — cites rulebook/09-does-not-exist.md`,
      );
      await chunkCheckCommand('horn', { project, json: true });
      const lf = await fs.readFile(chunkPath(project), 'utf-8');
      const parsed = parseVerifiedAgainst(lf);
      expect(parsed.citedSlices).toEqual(['rulebook/01-setup-and-day-structure.md']);
      expect(parsed.unresolved).toEqual(['rulebook/09-does-not-exist.md']);
      expect(parseVerifiedAgainst(lf.replaceAll('\n', '\r\n'))).toEqual(parsed);
    });
  });

  it('a fence-less "## Verified Against" section throws an actionable error naming both markers, and does NOT modify the file', async () => {
    const { project } = await makeCheckProject();
    await makeChunk(project, 'horn', HORN_CITES);
    await chunkCheckCommand('horn', { project, json: true });
    process.exitCode = undefined;

    const chunkPath = join(project, DESIGN_DIR, 'chunks', 'horn', 'CHUNK.md');
    const withBlock = await fs.readFile(chunkPath, 'utf-8');
    const strippedFences = withBlock
      .replace(VERIFIED_AGAINST_BEGIN, '')
      .replace(VERIFIED_AGAINST_END, '');
    await fs.writeFile(chunkPath, strippedFences);

    await expect(chunkCheckCommand('horn', { project, json: true })).rejects.toThrow(
      /machine-owned fences/i,
    );
    await expect(chunkCheckCommand('horn', { project, json: true })).rejects.toThrow(
      /chunk-check/,
    );
    const after = await fs.readFile(chunkPath, 'utf-8');
    expect(after).toBe(strippedFences);
  });

  it('content OUTSIDE the fences (## Interpretation etc.) is byte-identical before and after a repair run', async () => {
    const { project } = await makeCheckProject();
    await makeChunk(project, 'horn', HORN_CITES);
    await chunkCheckCommand('horn', { project, json: true });
    process.exitCode = undefined;

    const chunkPath = join(project, DESIGN_DIR, 'chunks', 'horn', 'CHUNK.md');
    const beforeSecondRun = await fs.readFile(chunkPath, 'utf-8');
    const beforeHeadingIdx = beforeSecondRun.indexOf(VERIFIED_AGAINST_HEADING);
    const outsideBefore = beforeSecondRun.slice(0, beforeHeadingIdx);

    await fs.appendFile(join(project, DESIGN_DIR, 'rulebook', '01-setup-and-day-structure.md'), '\nAdditional line.\n');
    await chunkCheckCommand('horn', { project, json: true });
    expect(process.exitCode).toBe(1);

    const after = await fs.readFile(chunkPath, 'utf-8');
    const afterHeadingIdx = after.indexOf(VERIFIED_AGAINST_HEADING);
    expect(after.slice(0, afterHeadingIdx)).toBe(outsideBefore);
  });

  it('an unknown slug throws an error naming the path it looked for', async () => {
    const { project } = await makeCheckProject();
    await expect(chunkCheckCommand('no-such-chunk', { project, json: true })).rejects.toThrow(
      /chunks[\\/]no-such-chunk[\\/]CHUNK\.md/,
    );
  });

  it('--json emits { slug, scope, reason, changed, citedSlices, unresolved } and prints no human decoration', async () => {
    const { project } = await makeCheckProject();
    await makeChunk(project, 'horn', HORN_CITES);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await chunkCheckCommand('horn', { project, json: true });

    expect(errSpy).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(parsed).toMatchObject({ slug: 'horn', scope: SCOPE_FULL, changed: true });
    expect(parsed.citedSlices).toEqual(['rulebook/01-setup-and-day-structure.md']);
    expect(parsed.unresolved).toEqual([]);

    logSpy.mockRestore();
    errSpy.mockRestore();
  });

  it('refuses a path-shaped slug rather than writing outside the project (#240)', async () => {
    const { project } = await makeCheckProject();
    await makeChunk(project, 'horn', HORN_CITES);

    const neighbour = join(dir, 'other-game');
    const neighbourChunk = await makeChunk(neighbour, 'horn', HORN_CITES);
    const before = await fs.readFile(neighbourChunk, 'utf-8');

    await expect(
      chunkCheckCommand(`../../../other-game/${DESIGN_DIR}/chunks/horn`, { project, json: true }),
    ).rejects.toThrow(/<slug> .* is a path, not a name/);

    expect(await fs.readFile(neighbourChunk, 'utf-8')).toBe(before);
  });

  describe('recordVerifiedAgainst — the reusable fenced writer', () => {
    async function sha256File(path: string): Promise<string> {
      return createHash('sha256').update(await fs.readFile(path)).digest('hex');
    }

    it('sets no exit code and prints nothing, unlike chunkCheckCommand', async () => {
      const { project } = await makeCheckProject();
      await makeChunk(project, 'horn', HORN_CITES);
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      process.exitCode = undefined;

      const result = await recordVerifiedAgainst('horn', { project });

      expect(process.exitCode).toBeUndefined();
      expect(logSpy).not.toHaveBeenCalled();
      expect(errSpy).not.toHaveBeenCalled();
      expect(result.changed).toBe(true);
      expect(result.scope).toBe(SCOPE_FULL);

      logSpy.mockRestore();
      errSpy.mockRestore();
    });

    it('two consecutive calls with nothing changed: the second returns changed: false and the file SHA-256 is identical', async () => {
      const { project } = await makeCheckProject();
      await makeChunk(project, 'horn', HORN_CITES);
      const chunkPath = join(project, DESIGN_DIR, 'chunks', 'horn', 'CHUNK.md');

      const first = await recordVerifiedAgainst('horn', { project });
      expect(first.changed).toBe(true);
      const hashAfterFirst = await sha256File(chunkPath);

      const second = await recordVerifiedAgainst('horn', { project });
      expect(second.changed).toBe(false);
      const hashAfterSecond = await sha256File(chunkPath);

      expect(hashAfterSecond).toBe(hashAfterFirst);
    });

    it('a CHUNK.md whose heading exists but whose fences are missing THROWS the named fence-refusal error and leaves the file SHA-256 unchanged', async () => {
      const { project } = await makeCheckProject();
      await makeChunk(project, 'horn', HORN_CITES);
      await recordVerifiedAgainst('horn', { project });

      const chunkPath = join(project, DESIGN_DIR, 'chunks', 'horn', 'CHUNK.md');
      const withBlock = await fs.readFile(chunkPath, 'utf-8');
      const strippedFences = withBlock
        .replace(VERIFIED_AGAINST_BEGIN, '')
        .replace(VERIFIED_AGAINST_END, '');
      await fs.writeFile(chunkPath, strippedFences);
      const hashBeforeThrow = await sha256File(chunkPath);

      await expect(recordVerifiedAgainst('horn', { project })).rejects.toThrow(
        /machine-owned fences/i,
      );

      const hashAfterThrow = await sha256File(chunkPath);
      expect(hashAfterThrow).toBe(hashBeforeThrow);
    });

    it('designer prose above and below the section is byte-identical after a write that DID change the block', async () => {
      const { project } = await makeCheckProject();
      const chunkPath = await makeChunk(project, 'horn', HORN_CITES);
      const withProse = `# Designer prose above\n\nSome hand-authored notes.\n\n${await fs.readFile(
        chunkPath,
        'utf-8',
      )}\n<!-- Designer prose below, after everything -->\n`;
      await fs.writeFile(chunkPath, withProse);

      await recordVerifiedAgainst('horn', { project });

      await fs.appendFile(join(project, DESIGN_DIR, 'rulebook', '01-setup-and-day-structure.md'), '\nMore.\n');
      const second = await recordVerifiedAgainst('horn', { project });
      expect(second.changed).toBe(true);

      const after = await fs.readFile(chunkPath, 'utf-8');
      const headingIdx = after.indexOf(VERIFIED_AGAINST_HEADING);
      const beginIdx = after.indexOf(VERIFIED_AGAINST_BEGIN);
      const endIdx = after.indexOf(VERIFIED_AGAINST_END);
      expect(after.slice(0, headingIdx)).toContain('# Designer prose above');
      expect(after.slice(0, headingIdx)).toContain('Some hand-authored notes.');
      expect(after.slice(endIdx + VERIFIED_AGAINST_END.length)).toContain(
        '<!-- Designer prose below, after everything -->',
      );
      void beginIdx;
    });

    it('chunkCheckCommand still exits 1 on stale, 0/undefined when current, and prints the same human bullets, calling this writer underneath', async () => {
      const { project } = await makeCheckProject();
      await makeChunk(project, 'horn', HORN_CITES);

      process.exitCode = undefined;
      await chunkCheckCommand('horn', { project });
      expect(process.exitCode).toBe(1);

      process.exitCode = undefined;
      await chunkCheckCommand('horn', { project });
      expect(process.exitCode).toBeUndefined();
    });
  });
});

describe('chunk-provenance-status', () => {
  let exitCode: typeof process.exitCode;
  beforeEach(() => {
    exitCode = process.exitCode;
    process.exitCode = undefined;
  });
  afterEach(() => {
    process.exitCode = exitCode;
  });

  async function makeStatusProject(): Promise<{ project: string }> {
    const project = join(dir, 'game-status');
    const rulebookDir = join(project, DESIGN_DIR, 'rulebook');
    await fs.mkdir(rulebookDir, { recursive: true });

    const sourceBuf = Buffer.from(
      '%PDF-1.4 fake rulebook bytes for chunk-provenance-status testing\n',
    );
    const sourceHash = createHash('sha256').update(sourceBuf).digest('hex');
    const relArchivedPath = 'rulebook/source/rules.pdf';
    await fs.writeFile(
      join(rulebookDir, 'INDEX.md'),
      renderIndex({
        gameName: 'game-status',
        edition: 'First Printing 2020',
        archivedPath: relArchivedPath,
        sourceHash,
        transcribed: '2026-07-28',
      }),
    );
    await fs.mkdir(join(project, DESIGN_DIR, 'rulebook', 'source'), { recursive: true });
    await fs.writeFile(join(project, DESIGN_DIR, relArchivedPath), sourceBuf);
    await fs.writeFile(
      join(rulebookDir, '01-setup-and-day-structure.md'),
      '# Setup and Day Structure\n\nReal slice content for hashing.\n',
    );
    return { project };
  }

  async function addChunk(
    project: string,
    slug: string,
    status: string,
    cites = '',
  ): Promise<string> {
    const text = (await readChunkTemplate()).replace(/^Status: proposed$/m, `Status: ${status}`);
    return writeChunk(project, slug, cites ? withInterpretation(text, `1. A claim — cites ${cites}`) : text);
  }

  async function hashTree(project: string): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    async function walk(d: string): Promise<void> {
      const entries = await fs.readdir(d, { withFileTypes: true });
      for (const e of entries) {
        const p = join(d, e.name);
        if (e.isDirectory()) await walk(p);
        else map.set(p, createHash('sha256').update(await fs.readFile(p)).digest('hex'));
      }
    }
    await walk(project);
    return map;
  }

  it('names design/chunks/ when the project has no chunks directory', async () => {
    const project = tempTree('chunk-provenance-no-chunks-');
    await expect(chunkProvenanceStatusCommand({ project, json: true })).rejects.toThrow(/No design\/chunks\/ directory/);
  });

  it('names a CHUNK.md it cannot read instead of skipping the chunk (#1174)', async () => {
    const { project } = await makeStatusProject();
    await fs.mkdir(join(project, DESIGN_DIR, 'chunks', 'horn', 'CHUNK.md'), { recursive: true });
    await expect(chunkProvenanceStatusCommand({ project, quiet: true })).rejects.toThrow(
      `Could not read ${join(project, DESIGN_DIR, 'chunks', 'horn', 'CHUNK.md')} (EISDIR)`,
    );
  });

  it('a well-formed full block reports state full', async () => {
    const { project } = await makeStatusProject();
    await addChunk(project, 'horn', 'verified', 'rulebook/01-setup-and-day-structure.md');
    await chunkCheckCommand('horn', { project, json: true });

    const result = await chunkProvenanceStatusCommand({ project, json: false });
    const entry = result.chunks.find((c) => c.slug === 'horn')!;
    expect(entry.state).toBe(SCOPE_FULL);
  });

  it('a well-formed code-conformance-only block reports that state AND its reason code', async () => {
    const { project } = await makeStatusProject();
    await addChunk(project, 'horn', 'verified', 'rulebook/01-setup-and-day-structure.md');
    await fs.rm(join(project, DESIGN_DIR, 'rulebook', 'source', 'rules.pdf'));
    await chunkCheckCommand('horn', { project, json: true });

    const result = await chunkProvenanceStatusCommand({ project, json: false });
    const entry = result.chunks.find((c) => c.slug === 'horn')!;
    expect(entry.state).toBe(SCOPE_CODE_ONLY);
    expect(entry.reason).toBe('source-missing');
    expect(SCOPE_REASONS).toContain(entry.reason);
  });

  it('a chunk with no "## Verified Against" heading at all reports unknown — asserted distinct from BOTH other states', async () => {
    const { project } = await makeStatusProject();
    await addChunk(project, 'horn', 'verified');

    const result = await chunkProvenanceStatusCommand({ project, json: false });
    const entry = result.chunks.find((c) => c.slug === 'horn')!;
    expect(entry.state).toBe(PROVENANCE_UNKNOWN);
    expect(entry.state).not.toBe(SCOPE_FULL);
    expect(entry.state).not.toBe(SCOPE_CODE_ONLY);
  });

  it('a chunk whose block body is still VERIFIED_AGAINST_EMPTY reports unknown', async () => {
    const { project } = await makeStatusProject();
    const chunkPath = await addChunk(project, 'horn', 'proposed');
    const text = await fs.readFile(chunkPath, 'utf-8');
    const scaffolded = `${text}\n${VERIFIED_AGAINST_HEADING}\n\n${VERIFIED_AGAINST_BEGIN}\n${VERIFIED_AGAINST_EMPTY}\n${VERIFIED_AGAINST_END}\n`;
    await fs.writeFile(chunkPath, scaffolded);

    const result = await chunkProvenanceStatusCommand({ project, json: false });
    const entry = result.chunks.find((c) => c.slug === 'horn')!;
    expect(entry.state).toBe(PROVENANCE_UNKNOWN);
  });

  it('a chunk whose block exists but is unparseable (a required label removed) reports unknown with blockMalformed: true', async () => {
    const { project } = await makeStatusProject();
    const chunkPath = await addChunk(
      project,
      'horn',
      'verified',
      'rulebook/01-setup-and-day-structure.md',
    );
    await chunkCheckCommand('horn', { project, json: true });
    const text = await fs.readFile(chunkPath, 'utf-8');
    await fs.writeFile(chunkPath, text.replace(/^Engine revision:.*$/m, ''));

    const result = await chunkProvenanceStatusCommand({ project, json: false });
    const entry = result.chunks.find((c) => c.slug === 'horn')!;
    expect(entry.state).toBe(PROVENANCE_UNKNOWN);
    expect(entry.blockMalformed).toBe(true);
  });

  it('groups chunks by engine revision in chunk-provenance-status, a block from before #440 as unknown', async () => {
    const { project } = await makeStatusProject();
    await addChunk(project, 'horn', 'verified', 'rulebook/01-setup-and-day-structure.md');
    const oldPath = await addChunk(project, 'hook', 'verified', 'rulebook/01-setup-and-day-structure.md');
    await chunkCheckCommand('horn', { project, json: true });
    await chunkCheckCommand('hook', { project, json: true });
    const text = await fs.readFile(oldPath, 'utf-8');
    await fs.writeFile(oldPath, text.replace(/^Engine revision: .*$/m, 'BoardSmith version: 0.0.1'));

    const result = await chunkProvenanceStatusCommand({ project, json: false });
    expect(result.byEngineRevision).toEqual({ [String(ENGINE_REVISION)]: ['horn'], unknown: ['hook'] });
    expect(result.chunks.find((c) => c.slug === 'hook')).toMatchObject({ engineRevision: undefined, blockMalformed: false });
    expect(result.chunks.find((c) => c.slug === 'horn')?.engineRevision).toBe(ENGINE_REVISION);
  });

  it('a chunk whose block exists but has a fence deleted reports unknown with blockMalformed: true', async () => {
    const { project } = await makeStatusProject();
    const chunkPath = await addChunk(
      project,
      'horn',
      'verified',
      'rulebook/01-setup-and-day-structure.md',
    );
    await chunkCheckCommand('horn', { project, json: true });
    const text = await fs.readFile(chunkPath, 'utf-8');
    await fs.writeFile(chunkPath, text.replace(VERIFIED_AGAINST_END, ''));

    const result = await chunkProvenanceStatusCommand({ project, json: false });
    const entry = result.chunks.find((c) => c.slug === 'horn')!;
    expect(entry.state).toBe(PROVENANCE_UNKNOWN);
    expect(entry.blockMalformed).toBe(true);
  });

  it('Status verified + state unknown appears in verifiedWithoutProvenance', async () => {
    const { project } = await makeStatusProject();
    await addChunk(project, 'horn', 'verified');
    const result = await chunkProvenanceStatusCommand({ project, json: false });
    expect(result.verifiedWithoutProvenance).toContain('horn');
  });

  it('Status "verified (user-waived)" + state unknown ALSO appears in verifiedWithoutProvenance — a waived verification is still a claim', async () => {
    const { project } = await makeStatusProject();
    await addChunk(project, 'horn', 'verified (user-waived)');
    const result = await chunkProvenanceStatusCommand({ project, json: false });
    expect(result.verifiedWithoutProvenance).toContain('horn');
  });

  it('Status built + state unknown does NOT appear in verifiedWithoutProvenance — it never claimed verification', async () => {
    const { project } = await makeStatusProject();
    await addChunk(project, 'horn', 'built');
    const result = await chunkProvenanceStatusCommand({ project, json: false });
    expect(result.verifiedWithoutProvenance).not.toContain('horn');
  });

  it('two chunks recorded with different raw edition free text that both normalise to EDITION_UNKNOWN group into ONE edition bucket', async () => {
    const { project } = await makeStatusProject();
    const chunkA = await addChunk(
      project,
      'horn',
      'verified',
      'rulebook/01-setup-and-day-structure.md',
    );
    await chunkCheckCommand('horn', { project, json: true });
    process.exitCode = undefined;
    const chunkB = await addChunk(
      project,
      'cross',
      'verified',
      'rulebook/01-setup-and-day-structure.md',
    );
    await chunkCheckCommand('cross', { project, json: true });

    const textA = await fs.readFile(chunkA, 'utf-8');
    await fs.writeFile(
      chunkA,
      textA.replace(/^Rulebook edition:.*$/m, 'Rulebook edition: not specified anywhere'),
    );
    const textB = await fs.readFile(chunkB, 'utf-8');
    await fs.writeFile(
      chunkB,
      textB.replace(/^Rulebook edition:.*$/m, 'Rulebook edition: none given in this printing'),
    );

    const result = await chunkProvenanceStatusCommand({ project, json: false });
    expect(Object.keys(result.byEdition)).toEqual([EDITION_UNKNOWN]);
    expect(result.byEdition[EDITION_UNKNOWN].sort()).toEqual(['cross', 'horn']);
  });

  it('two chunks recorded against different skills-tree hashes group into two buckets, and the report names the drift', async () => {
    const { project } = await makeStatusProject();
    await addChunk(project, 'horn', 'verified', 'rulebook/01-setup-and-day-structure.md');
    await chunkCheckCommand('horn', { project, json: true });
    process.exitCode = undefined;
    const chunkB = await addChunk(
      project,
      'cross',
      'verified',
      'rulebook/01-setup-and-day-structure.md',
    );
    await chunkCheckCommand('cross', { project, json: true });

    const textB = await fs.readFile(chunkB, 'utf-8');
    const driftHash = '0'.repeat(64);
    await fs.writeFile(
      chunkB,
      textB.replace(/^Skills tree hash:.*$/m, `Skills tree hash: ${driftHash}`),
    );

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const result = await chunkProvenanceStatusCommand({ project, json: false });
    const output = logSpy.mock.calls.map((c) => String(c[0])).join('\n');
    logSpy.mockRestore();

    expect(Object.keys(result.bySkillsTreeHash).length).toBe(2);
    expect(result.bySkillsTreeHash[driftHash]).toEqual(['cross']);
    expect(output.toLowerCase()).toContain('drift');
    expect(output).toContain(driftHash);
  });

  it('--json emits a stable documented shape', async () => {
    const { project } = await makeStatusProject();
    await addChunk(project, 'horn', 'verified', 'rulebook/01-setup-and-day-structure.md');
    await chunkCheckCommand('horn', { project, json: true });
    process.exitCode = undefined;
    await addChunk(project, 'legacy', 'verified');

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const result = await chunkProvenanceStatusCommand({ project, json: true });
    expect(logSpy).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(logSpy.mock.calls[0][0] as string);
    logSpy.mockRestore();

    expect(parsed).toEqual(result);
    expect(parsed.chunks.map((c: { slug: string }) => c.slug).sort()).toEqual(['horn', 'legacy']);
    expect(parsed.counts).toEqual({ full: 1, codeConformanceOnly: 0, unknown: 1 });
    expect(parsed.verifiedWithoutProvenance).toEqual(['legacy']);
    expect(Array.isArray(parsed.chunks)).toBe(true);
    expect(typeof parsed.byEdition).toBe('object');
    expect(typeof parsed.bySkillsTreeHash).toBe('object');
    expect(typeof parsed.byEngineRevision).toBe('object');
  });

  it('the human output prints one row per chunk plus the group summaries', async () => {
    const { project } = await makeStatusProject();
    await addChunk(project, 'horn', 'verified', 'rulebook/01-setup-and-day-structure.md');
    await chunkCheckCommand('horn', { project, json: true });
    process.exitCode = undefined;
    await addChunk(project, 'legacy', 'verified');

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await chunkProvenanceStatusCommand({ project, json: false });
    const output = logSpy.mock.calls.map((c) => String(c[0])).join('\n');
    logSpy.mockRestore();

    expect(output).toContain('horn');
    expect(output).toContain('legacy');
    expect(output).toMatch(/full/);
    expect(output).toMatch(/unknown/i);
    expect(output).toMatch(/legacy/);
  });

  it('the command writes nothing: every file byte-identical before and after', async () => {
    const { project } = await makeStatusProject();
    await addChunk(project, 'horn', 'verified', 'rulebook/01-setup-and-day-structure.md');
    await chunkCheckCommand('horn', { project, json: true });
    process.exitCode = undefined;
    await addChunk(project, 'legacy', 'verified');

    const before = await hashTree(project);
    await chunkProvenanceStatusCommand({ project, json: true });
    const after = await hashTree(project);
    expect(after).toEqual(before);
  });

  describe('parseVerifiedAgainst — heading location', () => {
    it('the template exactly as shipped (real section present) still returns unknown, not malformed', async () => {
      const template = skillMarkdown('bs/templates/CHUNK.template.md');
      const parsed = parseVerifiedAgainst(template);
      expect(parsed.state).toBe(PROVENANCE_UNKNOWN);
      expect(parsed.blockMalformed).toBe(false);
    });

    it('a chunk whose real "## Verified Against" section is deleted, with a prose mention of the heading still present, returns unknown/not-malformed — never blockMalformed: true', async () => {
      const template = skillMarkdown('bs/templates/CHUNK.template.md');
      const headingIdx = template.indexOf('\n## Verified Against\n');
      expect(headingIdx).toBeGreaterThan(-1);
      const sectionDeleted = '<!-- required: "## Verified Against" -->\n' + template.slice(0, headingIdx) + '\n';

      const parsed = parseVerifiedAgainst(sectionDeleted);
      expect(parsed.state).toBe(PROVENANCE_UNKNOWN);
      expect(parsed.blockMalformed).toBe(false);
    });

    it('a real recorded block still parses to full — unmodified from the pre-existing contract', async () => {
      const { project } = await makeStatusProject();
      await addChunk(project, 'horn', 'verified', 'rulebook/01-setup-and-day-structure.md');
      await chunkCheckCommand('horn', { project, json: true });
      const chunkText = await fs.readFile(join(project, DESIGN_DIR, 'chunks', 'horn', 'CHUNK.md'), 'utf-8');
      const parsed = parseVerifiedAgainst(chunkText);
      expect(parsed.state).toBe(SCOPE_FULL);
      expect(parsed.blockMalformed).toBe(false);
    });

    it('genuinely missing fences still report blockMalformed: true', () => {
      const chunkText = '## Verified Against\n\nsome hand-written text, no fences at all\n';
      const parsed = parseVerifiedAgainst(chunkText);
      expect(parsed.state).toBe(PROVENANCE_UNKNOWN);
      expect(parsed.blockMalformed).toBe(true);
    });
  });
});

describe('projectProvenanceState', () => {
  async function projectWithChunks(chunks: Array<{ slug: string; status: string; block?: string }>) {
    const project = join(dir, `proj-${Math.abs(chunks.length * 7 + chunks[0].slug.length)}`);
    for (const c of chunks) {
      const chunkDir = join(project, DESIGN_DIR, 'chunks', c.slug);
      await fs.mkdir(chunkDir, { recursive: true });
      await fs.writeFile(
        join(chunkDir, 'CHUNK.md'),
        `# Chunk: ${c.slug}\n\nStatus: ${c.status}\n\n${c.block ?? ''}\n`,
      );
    }
    return project;
  }

  it('classifies a project with no blocks at all as pre-provenance, not partial', async () => {
    const project = await projectWithChunks([
      { slug: 'a', status: 'verified' },
      { slug: 'b', status: 'verified (user-waived)' },
    ]);
    const r = await chunkProvenanceStatusCommand({ project, json: false, quiet: true });
    expect(r.projectProvenanceState).toBe('pre-provenance');
    expect(r.verifiedWithoutProvenance).toEqual(['a', 'b']);
  });

  it('classifies a project that records provenance but has a blockless verified chunk as partial', async () => {
    const withBlock = await projectWithChunks([{ slug: 'has-block', status: 'verified' }]);
    await chunkCheckCommand('has-block', { project: withBlock, json: true }).catch(() => {});
    const chunkDir = join(withBlock, DESIGN_DIR, 'chunks', 'skipped');
    await fs.mkdir(chunkDir, { recursive: true });
    await fs.writeFile(join(chunkDir, 'CHUNK.md'), '# Chunk: skipped\n\nStatus: verified\n');

    const r = await chunkProvenanceStatusCommand({ project: withBlock, json: false, quiet: true });
    expect(r.projectProvenanceState).toBe('partial');
    expect(r.verifiedWithoutProvenance).toContain('skipped');
  });

  it('reports empty for a project with no chunks', async () => {
    const project = join(dir, 'no-chunks');
    await fs.mkdir(join(project, DESIGN_DIR, 'chunks'), { recursive: true });
    const r = await chunkProvenanceStatusCommand({ project, json: false, quiet: true });
    expect(r.projectProvenanceState).toBe('empty');
  });
});

describe('## Verified Against — render and parse shape', () => {
  const record: VerifiedAgainstRecord = {
    scope: SCOPE_FULL,
    edition: 'First Printing 2020',
    sourceHash: 'deadbeef',
    engineRevision: 47,
    skillsTreeHash: 'cafef00d',
    citedSlices: [],
    unresolved: [],
  };

  it('renderVerifiedAgainst writes exactly the labels the record carries, in order', () => {
    expect(renderVerifiedAgainst(record)).toBe(
      '\nScope: full\n' +
        'Rulebook edition: First Printing 2020\n' +
        'Rulebook source hash: deadbeef\n' +
        'Engine revision: 47\n' +
        'Skills tree hash: cafef00d\n' +
        '\n' +
        'Cited slices:\n' +
        '\n' +
        '_Not yet recorded._\n',
    );
  });

  it('a rendered block parses back as valid, not malformed', () => {
    const chunkText =
      `# Chunk: x\n\n${VERIFIED_AGAINST_HEADING}\n\n${VERIFIED_AGAINST_BEGIN}` +
      `${renderVerifiedAgainst(record)}${VERIFIED_AGAINST_END}\n`;
    const parsed = parseVerifiedAgainst(chunkText);
    expect(parsed.blockMalformed).toBe(false);
    expect(parsed.state).toBe(SCOPE_FULL);
  });
});

describe('## Verified Against — additional source hashes (#305)', () => {
  const HASH_A = 'a'.repeat(64);
  const HASH_B = 'b'.repeat(64);

  function record(overrides: Partial<VerifiedAgainstRecord> = {}): VerifiedAgainstRecord {
    return {
      scope: SCOPE_FULL,
      edition: 'First Printing 2020',
      sourceHash: 'deadbeef',
      engineRevision: 47,
      skillsTreeHash: 'cafef00d',
      citedSlices: [],
      unresolved: [],
      ...overrides,
    };
  }

  function asChunk(rendered: string): string {
    return `# Chunk: x\n\n${VERIFIED_AGAINST_HEADING}\n\n${VERIFIED_AGAINST_BEGIN}${rendered}${VERIFIED_AGAINST_END}\n`;
  }

  it('renders one line per additional source, right after the rulebook source hash', () => {
    const rendered = renderVerifiedAgainst(
      record({
        additionalSources: [
          { sourcePath: 'rulebook/source/REFERENCE.md', sourceHash: HASH_A },
          { sourcePath: 'rulebook/source/cards.pdf', sourceHash: HASH_B },
        ],
      }),
    );
    expect(rendered).toContain(
      'Rulebook source hash: deadbeef\n' +
        `Additional source hash: ${HASH_A} rulebook/source/REFERENCE.md\n` +
        `Additional source hash: ${HASH_B} rulebook/source/cards.pdf\n` +
        'Engine revision: 47\n',
    );
  });

  it('a single-source record renders no such line, byte-identical to before', () => {
    expect(renderVerifiedAgainst(record({ additionalSources: [] }))).toBe(renderVerifiedAgainst(record()));
    expect(renderVerifiedAgainst(record())).not.toContain('Additional source hash:');
  });

  it('round-trips through parseVerifiedAgainst', () => {
    const additionalSources = [{ sourcePath: 'rulebook/source/REFERENCE.md', sourceHash: HASH_A }];
    const parsed = parseVerifiedAgainst(asChunk(renderVerifiedAgainst(record({ additionalSources }))));
    expect(parsed.blockMalformed).toBe(false);
    expect(parsed.additionalSources).toEqual(additionalSources);
  });

  it('a block without the line parses as valid, with no additional sources recorded', () => {
    const parsed = parseVerifiedAgainst(asChunk(renderVerifiedAgainst(record())));
    expect(parsed.blockMalformed).toBe(false);
    expect(parsed.additionalSources).toEqual([]);
  });

  it('chunk-check records each additional source the project has', async () => {
    const project = await archiveRulesWithReference(Buffer.from('# Reference\n'));
    await writeChunk(project, 'battle', withInterpretation(await readChunkTemplate(), 'Cites rulebook/INDEX.md.'));
    await recordVerifiedAgainst('battle', { project });

    const parsed = parseVerifiedAgainst(
      await fs.readFile(join(project, DESIGN_DIR, 'chunks', 'battle', 'CHUNK.md'), 'utf-8'),
    );
    expect(parsed.additionalSources).toEqual([
      {
        sourcePath: 'rulebook/source/REFERENCE.md',
        sourceHash: createHash('sha256').update('# Reference\n').digest('hex'),
      },
    ]);
  });
});

describe('chunk-check: an unreadable CHUNK.md (#1110)', () => {
  it('names the file rather than calling it missing', async () => {
    const project = tempTree('bs-chunk-provenance-unreadable-');
    const chunk = join(project, DESIGN_DIR, 'chunks', 'attack', 'CHUNK.md');
    await fs.mkdir(chunk, { recursive: true });
    await expect(recordVerifiedAgainst('attack', { project })).rejects.toThrow(`Could not read ${chunk} (EISDIR)`);
  });
});

describe('chunk provenance names what it cannot read instead of calling it missing (#1174)', () => {
  it('a rulebook/ it cannot look at, rather than a project with no rulebook', async () => {
    const project = await makeProject('no-rulebook-project');
    const rulebookDir = join(project, DESIGN_DIR, 'rulebook');
    await fs.mkdir(join(project, DESIGN_DIR), { recursive: true });
    await fs.symlink(rulebookDir, rulebookDir);
    await expect(computeVerificationScope(project)).rejects.toThrow(`Could not read ${rulebookDir} (ELOOP)`);
  });

  it('an INDEX.md it cannot read, rather than a missing one', async () => {
    const project = await makeProject('index-missing');
    const indexPath = join(project, DESIGN_DIR, 'rulebook', 'INDEX.md');
    await fs.mkdir(indexPath);
    await expect(computeVerificationScope(project)).rejects.toThrow(`Could not read ${indexPath} (EISDIR)`);
  });

  it('an archived source it cannot read, rather than a missing one', async () => {
    const project = await makeProject('source-missing');
    const archivedPath = join(project, DESIGN_DIR, 'rulebook', 'source', 'rules.pdf');
    await fs.mkdir(archivedPath, { recursive: true });
    await expect(computeVerificationScope(project)).rejects.toThrow(`Could not read ${archivedPath} (EISDIR)`);
  });

  it('an additional source it cannot read, rather than a missing one', async () => {
    const project = await archiveRulesWithReference(Buffer.from('# Reference\n'));
    const reference = join(project, DESIGN_DIR, 'rulebook', 'source', 'REFERENCE.md');
    await fs.rm(reference);
    await fs.mkdir(reference);
    await expect(computeVerificationScope(project)).rejects.toThrow(`Could not read ${reference} (EISDIR)`);
  });

  // Windows chmod sets only the read-only flag, which a folder ignores, so it cannot make one unreadable.
  it.skipIf(process.platform === 'win32')('a rulebook/ it cannot list when recording provenance, rather than one with no slices', async () => {
    const project = await makeProject('full');
    await writeChunk(project, 'attack', await readChunkTemplate());
    const rulebookDir = join(project, DESIGN_DIR, 'rulebook');
    await fs.chmod(rulebookDir, 0o300);
    try {
      await expect(recordVerifiedAgainst('attack', { project })).rejects.toThrow(`Could not read ${rulebookDir} (EACCES)`);
    } finally {
      await fs.chmod(rulebookDir, 0o755);
    }
  });
});
