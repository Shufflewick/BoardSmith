import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { checkIngestArtifacts, CHECK_IDS } from './check.mjs';
import { CONFORMING_DIR, CONFORMING_SOURCE_HASH } from './conforming-fixture.test-helper.mjs';
import { tempTree } from '../../src/testing/temp-tree.test-helper.ts';
import README from './README.md?raw';

// Links the files this test reads by path, so `--changed` runs it when one alone changes; nothing loads (#1418).
import.meta.glob('./run.mjs');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const FIXTURES_DIR = path.join(__dirname, '__fixtures__');
const NONCONFORMING_DIR = path.join(FIXTURES_DIR, 'nonconforming');
// The checker reads the fixture from disk; importing it links this test to it (#1370).
import.meta.glob('./__fixtures__/nonconforming/**/*.md', { query: '?raw', eager: true });

const SEVEN_SOURCE_HASH = '5138858e789452d6d366e3ba3a898b5d5417a3561ee23bd53123fd98fe337880';

function findCheck(result, id) {
  const check = result.checks.find((c) => c.id === id);
  if (!check) throw new Error(`no check with id "${id}" in result`);
  return check;
}

describe('ingest harness checker — non-conforming fixture (the real 2026-07-27 failed run)', () => {
  const result = checkIngestArtifacts({
    projectDir: NONCONFORMING_DIR,
    sourceFileName: 'rules.pdf',
    expectedSourceHash: SEVEN_SOURCE_HASH,
  });

  it('reports top-level pass: false', () => {
    expect(result.pass).toBe(false);
  });

  it('reports exactly 10 failing checks — a future loosening that quietly turns one green fails here', () => {
    const failing = result.checks.filter((c) => !c.pass);
    expect(failing.length).toBe(10);
    expect(result.checks.length).toBe(10);
  });

  it.each([
    'archive-exists',
    'archive-hash',
    'hash-recorded',
    'header-block',
    'gaps-heading',
    'tables-intact',
    'visual-lines',
    'derived-purity',
  ])('fails "%s"', (id) => {
    expect(findCheck(result, id).pass).toBe(false);
  });

  it('fails "gaps-reconciliation" — the section-side and slice-side counts disagree', () => {
    expect(findCheck(result, 'gaps-reconciliation').pass).toBe(false);
  });

  it('the "gaps-heading" detail names the actual heading the run emitted', () => {
    const detail = findCheck(result, 'gaps-heading').detail;
    expect(detail).toContain('## Open Questions');
  });

  it('the "tables-intact" detail names the actual "## Slice Manifest" heading found', () => {
    const detail = findCheck(result, 'tables-intact').detail;
    expect(detail).toContain('## Slice Manifest');
  });

  it('the "derived-purity" detail names 02-solo-variant.md', () => {
    const detail = findCheck(result, 'derived-purity').detail;
    expect(detail).toContain('02-solo-variant.md');
  });
});

describe('ingest harness checker — conforming fixture', () => {
  const result = checkIngestArtifacts({
    projectDir: CONFORMING_DIR,
    sourceFileName: 'rules.pdf',
    expectedSourceHash: CONFORMING_SOURCE_HASH,
  });

  it('reports top-level pass: true', () => {
    expect(result.pass).toBe(true);
  });

  it.each(CHECK_IDS)('"%s" passes — enumerated by id so a new unsatisfied check surfaces immediately', (id) => {
    expect(findCheck(result, id).pass).toBe(true);
  });

  it('00-visual-survey.md contains a Derived (p. line matching the presentation lexicon, yet derived-purity still passes (the booby trap)', () => {
    const surveyPath = path.join(CONFORMING_DIR, 'rulebook', '00-visual-survey.md');
    const surveyText = fs.readFileSync(surveyPath, 'utf8');
    const hasDerivedLine = /^Derived \(p\.\d+/m.test(surveyText);
    const hasLexiconHit = /sans-serif|full-bleed|palette|wordmark|rotated/i.test(surveyText);
    expect(hasDerivedLine).toBe(true);
    expect(hasLexiconHit).toBe(true);
    // Holds only while check.mjs excludes 00-visual-survey.md from the slice files.
    expect(findCheck(result, 'derived-purity').pass).toBe(true);
  });
});

describe('visual-lines (h) — separability, not an inline-line count', () => {
  it('passes when presentation is recorded in the survey and Derived lines exist', () => {
    const r = checkIngestArtifacts({
      projectDir: CONFORMING_DIR,
      sourceFileName: 'rules.pdf',
      expectedSourceHash: CONFORMING_SOURCE_HASH,
    });
    const h = r.checks.find((c) => c.id === 'visual-lines');
    expect(h.pass).toBe(true);
  });

  it('fails when presentation is recorded NOWHERE', () => {
    const r = checkIngestArtifacts({
      projectDir: NONCONFORMING_DIR,
      sourceFileName: 'rules.pdf',
      expectedSourceHash: SEVEN_SOURCE_HASH,
    });
    const h = r.checks.find((c) => c.id === 'visual-lines');
    expect(h.pass).toBe(false);
    expect(h.detail).toContain('NOWHERE');
  });

  it('reports WHERE presentation was recorded, so a reader can tell the two cases apart', () => {
    const r = checkIngestArtifacts({
      projectDir: CONFORMING_DIR,
      sourceFileName: 'rules.pdf',
      expectedSourceHash: CONFORMING_SOURCE_HASH,
    });
    const h = r.checks.find((c) => c.id === 'visual-lines');
    expect(h.detail).toMatch(/presentation recorded in: (00-visual-survey\.md|\d+ inline Visual)/);
  });
});

describe('gaps-machine-owned (e0)', () => {
  function withGapsSection(sectionBody) {
    const tmp = tempTree('bs-e0-');
    fs.cpSync(CONFORMING_DIR, tmp, { recursive: true });
    const indexPath = path.join(tmp, 'rulebook', 'INDEX.md');
    const text = fs.readFileSync(indexPath, 'utf8');
    const start = text.indexOf('## Open Rules Gaps');
    const end = text.indexOf('## Slices');
    fs.writeFileSync(
      indexPath,
      `${text.slice(0, start)}## Open Rules Gaps\n\n${sectionBody}\n\n${text.slice(end)}`,
    );
    return checkIngestArtifacts({
      projectDir: tmp,
      sourceFileName: 'rules.pdf',
      expectedSourceHash: CONFORMING_SOURCE_HASH,
    });
  }

  it('fails a hand-authored section — the exact 2026-07-28 defect', () => {
    const result = withGapsSection(
      [
        'Named-but-undefined (p.1): "Ways to Score" card',
        'Named-but-undefined (p.2): the 7 scoring hands',
      ].join('\n'),
    );
    const check = findCheck(result, 'gaps-machine-owned');
    expect(check.pass).toBe(false);
    expect(check.detail).toMatch(/fences missing/i);
  });

  it('fails when entries are written outside intact fences', () => {
    const result = withGapsSection(
      [
        'Named-but-undefined (p.1): written above the fence',
        '<!-- boardsmith:gaps:begin -->',
        '_None._',
        '<!-- boardsmith:gaps:end -->',
      ].join('\n'),
    );
    const check = findCheck(result, 'gaps-machine-owned');
    expect(check.pass).toBe(false);
    expect(check.detail).toMatch(/OUTSIDE the machine-owned fences/);
  });

  it('fails on prose smuggled between the fences', () => {
    const result = withGapsSection(
      [
        '<!-- boardsmith:gaps:begin -->',
        'These are rules the rulebook names but never defines.',
        'Named-but-undefined (p.1): a gap',
        '<!-- boardsmith:gaps:end -->',
      ].join('\n'),
    );
    const check = findCheck(result, 'gaps-machine-owned');
    expect(check.pass).toBe(false);
    expect(check.detail).toMatch(/hand-authored line/);
  });

  it('passes the empty-but-fenced state a real ingest run leaves behind', () => {
    const result = withGapsSection(
      ['<!-- boardsmith:gaps:begin -->', '_None._', '<!-- boardsmith:gaps:end -->'].join('\n'),
    );
    expect(findCheck(result, 'gaps-machine-owned').pass).toBe(true);
  });
});

describe('gaps-reconciliation (e2) — partial fills inside intact fences', () => {
  function withGapsBody(fencedBody) {
    const tmp = tempTree('bs-e2-');
    fs.cpSync(CONFORMING_DIR, tmp, { recursive: true });
    const indexPath = path.join(tmp, 'rulebook', 'INDEX.md');
    const text = fs.readFileSync(indexPath, 'utf8');
    const begin = text.indexOf('<!-- boardsmith:gaps:begin -->');
    const end = text.indexOf('<!-- boardsmith:gaps:end -->');
    fs.writeFileSync(
      indexPath,
      `${text.slice(0, begin)}<!-- boardsmith:gaps:begin -->\n${fencedBody}\n${text.slice(end)}`,
    );
    return checkIngestArtifacts({
      projectDir: tmp,
      sourceFileName: 'rules.pdf',
      expectedSourceHash: CONFORMING_SOURCE_HASH,
    });
  }

  it('fails a partial fill even though the fences are intact and e0 passes', () => {
    const result = withGapsBody('Named-but-undefined (p.1): only one of the two real markers');
    expect(findCheck(result, 'gaps-machine-owned').pass).toBe(true);
    const e2 = findCheck(result, 'gaps-reconciliation');
    expect(e2.pass).toBe(false);
    expect(e2.detail).toMatch(/PARTIALLY filled/);
  });

  it('passes the pristine _None._ state — the correct output of an ingest that has not synthesised', () => {
    const result = withGapsBody('_None._');
    expect(findCheck(result, 'gaps-reconciliation').pass).toBe(true);
  });

  it('fails an emptied body that is not the pristine token', () => {
    const result = withGapsBody('');
    expect(findCheck(result, 'gaps-reconciliation').pass).toBe(false);
  });

  it('fails invented entries that outnumber the slice markers', () => {
    const result = withGapsBody(
      [
        'Named-but-undefined (p.1): the "starting bonus" mentioned in the setup callout box (referenced by',
        'Named-but-undefined (p.1): "turn order" is used before it is defined — the rulebook assumes the',
        'Named-but-undefined (p.3): invented from whole cloth',
      ].join('\n'),
    );
    const e2 = findCheck(result, 'gaps-reconciliation');
    expect(e2.pass).toBe(false);
    expect(e2.detail).toMatch(/not built purely from the slice markers/);
  });
});

describe('header-block (d) — an empty header value', () => {
  function withHeaderLine(label, replacement) {
    const tmp = tempTree('bs-d-');
    fs.cpSync(CONFORMING_DIR, tmp, { recursive: true });
    const indexPath = path.join(tmp, 'rulebook', 'INDEX.md');
    const text = fs.readFileSync(indexPath, 'utf8');
    fs.writeFileSync(indexPath, text.replace(new RegExp(`^${label}.*$`, 'm'), replacement));
    return checkIngestArtifacts({
      projectDir: tmp,
      sourceFileName: 'rules.pdf',
      expectedSourceHash: CONFORMING_SOURCE_HASH,
    });
  }

  it.each(['Edition:', 'Source hash:'])('fails an empty "%s" instead of reading the next line as its value', (label) => {
    const check = findCheck(withHeaderLine(label, label), 'header-block');
    expect(check.pass).toBe(false);
    expect(check.detail).toContain(`"${label}" line missing or has an empty value`);
  });
});

describe('stated check counts', () => {
  const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen'];
  const COUNT = new RegExp(`\\b(${WORDS.join('|')})(?:\\s+|-)(produced-artifact checks|checks|row|pass)\\b`, 'g');

  it.each([
    ['README.md', README],
    ['run.mjs', fs.readFileSync(path.join(__dirname, 'run.mjs'), 'utf8')],
  ])('%s states CHECK_IDS.length produced-artifact checks, plus gate items (g) and (h)', (_file, text) => {
    const stated = [...text.matchAll(COUNT)].map(([phrase, word, kind]) => ({
      phrase: phrase.replace(/\s+/g, ' '),
      count: WORDS.indexOf(word),
      expected: kind === 'produced-artifact checks' ? CHECK_IDS.length : CHECK_IDS.length + 2,
    }));
    expect(stated.length).toBeGreaterThan(0);
    expect(stated.filter((s) => s.count !== s.expected).map((s) => s.phrase)).toEqual([]);
  });
});
