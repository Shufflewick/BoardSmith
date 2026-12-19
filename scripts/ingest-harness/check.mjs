import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const CHECK_IDS = Object.freeze([
  'archive-exists',
  'archive-hash',
  'hash-recorded',
  'header-block',
  'gaps-heading',
  'gaps-machine-owned',
  'gaps-reconciliation',
  'tables-intact',
  'visual-lines',
  'derived-purity',
]);

const CHECK_META = Object.freeze({
  'archive-exists': { letter: 'a', label: 'Archived source PDF exists at rulebook/source/' },
  'archive-hash': { letter: 'b', label: 'Archived source hash matches expected source hash' },
  'hash-recorded': { letter: 'c', label: 'INDEX.md Source hash: line matches the archive hash' },
  'header-block': { letter: 'd', label: 'INDEX.md four header lines present, ordered, non-empty' },
  'gaps-heading': { letter: 'e1', label: 'INDEX.md has the exact "## Open Rules Gaps" heading' },
  'gaps-machine-owned': { letter: 'e0', label: 'Gaps section fences intact and not hand-authored' },
  'gaps-reconciliation': { letter: 'e2', label: 'Gaps section entries reconcile with slice markers' },
  'tables-intact': { letter: 'f', label: 'INDEX.md has "## Slices" and "## Term → Slice" tables' },
  'visual-lines': { letter: 'h', label: 'Slices carry both Visual (p. and Derived (p. lines' },
  'derived-purity': { letter: 'i', label: 'No Derived (p. line is pure presentation description' },
});

// A heuristic; referential terms (depicted, image, shown) are left out: a rule inferred from a diagram names it.
const PRESENTATION_LEXICON = [
  'sans-serif',
  'serif',
  'typograph',
  'full-bleed',
  'palette',
  'wordmark',
  'italic',
  'font',
  'aspect ratio',
  'iconograph',
  'art style',
  'rotated',
  'bold white',
  'card art',
  'color field',
  'colour field',
  'flat color',
  'flat colour',
  'saturated',
  'rounded corner',
  'background fill',
];

function makeResult(id, pass, detail) {
  const meta = CHECK_META[id];
  return { id, letter: meta.letter, label: meta.label, pass, detail };
}

function rulebookDir(projectDir) {
  return path.join(projectDir, 'rulebook');
}

function readIndexText(projectDir) {
  const indexPath = path.join(rulebookDir(projectDir), 'INDEX.md');
  if (!existsSync(indexPath) || !statSync(indexPath).isFile()) return null;
  return readFileSync(indexPath, 'utf8');
}

function sha256File(filePath) {
  const bytes = readFileSync(filePath);
  return createHash('sha256').update(bytes).digest('hex');
}

// 00-visual-survey.md is all presentation, so counting it as a slice would make two checks meaningless.
function getSliceFiles(dir) {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.md') && name !== 'INDEX.md' && name !== '00-visual-survey.md')
    .sort()
    .map((name) => {
      const fullPath = path.join(dir, name);
      return { name, fullPath, text: readFileSync(fullPath, 'utf8') };
    });
}

function findHeaderLabel(text, label) {
  const re = new RegExp(`^${label}[ \\t]*(.*)$`, 'm');
  const m = text.match(re);
  if (!m) return null;
  return { index: m.index, value: m[1].trim() };
}

function checkArchiveExists({ projectDir, sourceFileName }) {
  const archivePath = path.join(rulebookDir(projectDir), 'source', sourceFileName);
  if (!existsSync(archivePath) || !statSync(archivePath).isFile()) {
    return makeResult('archive-exists', false, `missing: ${archivePath} does not exist as a regular file`);
  }
  const size = statSync(archivePath).size;
  return makeResult('archive-exists', true, `found: ${archivePath} (${size} bytes)`);
}

function checkArchiveHash({ projectDir, sourceFileName, expectedSourceHash }) {
  const archivePath = path.join(rulebookDir(projectDir), 'source', sourceFileName);
  if (!existsSync(archivePath) || !statSync(archivePath).isFile()) {
    return {
      result: makeResult('archive-hash', false, `cannot compute hash: ${archivePath} missing`),
      computedHash: null,
    };
  }
  const computedHash = sha256File(archivePath);
  const pass = computedHash.toLowerCase() === String(expectedSourceHash).toLowerCase();
  const detail = pass
    ? `matches: computed ${computedHash} equals expected ${expectedSourceHash.toLowerCase()}`
    : `mismatch: computed ${computedHash} vs expected ${String(expectedSourceHash).toLowerCase()}`;
  return { result: makeResult('archive-hash', pass, detail), computedHash };
}

function checkHashRecorded(indexText, computedHash) {
  if (indexText === null) {
    return makeResult('hash-recorded', false, 'cannot check: rulebook/INDEX.md missing');
  }
  const re = /^Source hash:\s*([0-9a-f]{64})\s*$/m;
  const m = indexText.match(re);
  if (!m) {
    return makeResult(
      'hash-recorded',
      false,
      'line absent: no "Source hash:" line with exactly 64 lowercase hex characters found',
    );
  }
  if (computedHash === null) {
    return makeResult(
      'hash-recorded',
      false,
      `recorded value ${m[1]} present but cannot be compared: archived source missing so no hash was computed`,
    );
  }
  const pass = m[1] === computedHash;
  const detail = pass
    ? `recorded ${m[1]} equals computed ${computedHash}`
    : `recorded ${m[1]} does NOT equal computed ${computedHash} — INDEX records a hash nobody ran`;
  return makeResult('hash-recorded', pass, detail);
}

function checkHeaderBlock(indexText, hasSourceDir) {
  if (indexText === null) {
    return makeResult('header-block', false, 'cannot check: rulebook/INDEX.md missing');
  }
  const labels = ['Edition:', 'Source:', 'Source hash:', 'Transcribed:'];
  const found = {};
  for (const label of labels) {
    found[label] = findHeaderLabel(indexText, label);
  }

  const failures = [];

  for (const label of labels) {
    if (!found[label] || found[label].value === '') {
      failures.push(`"${label}" line missing or has an empty value`);
    }
  }

  if (failures.length === 0) {
    const indices = labels.map((l) => found[l].index);
    for (let i = 1; i < indices.length; i++) {
      if (indices[i] <= indices[i - 1]) {
        failures.push(
          `header labels out of order: expected Edition:, Source:, Source hash:, Transcribed: in that order`,
        );
        break;
      }
    }
  }

  if (found['Source:'] && found['Source:'].value !== '') {
    const value = found['Source:'].value;
    if (!value.startsWith('rulebook/source/') || value.startsWith('/') || value.startsWith('~')) {
      failures.push(
        `"Source:" value "${value}" does not begin with "rulebook/source/" (must be an in-project archived path, never an external absolute path)`,
      );
    }
  }

  if (found['Transcribed:'] && found['Transcribed:'].value !== '') {
    const value = found['Transcribed:'].value;
    if (!/^\d{4}-\d{2}-\d{2}/.test(value)) {
      failures.push(`"Transcribed:" value "${value}" does not start with an ISO date (YYYY-MM-DD)`);
    }
  }

  if (found['Edition:'] && found['Edition:'].value === 'unpublished — designer statement' && hasSourceDir) {
    failures.push(
      '"Edition:" reads "unpublished — designer statement" (the interview-path wording) while rulebook/source/ exists — this is the exact defect the 2026-07-27 proof run recorded',
    );
  }

  const pass = failures.length === 0;
  const detail = pass ? 'all four header labels present, ordered, and valid' : failures.join('; ');
  return makeResult('header-block', pass, detail);
}

function checkGapsHeading(indexText) {
  if (indexText === null) {
    return makeResult('gaps-heading', false, 'cannot check: rulebook/INDEX.md missing');
  }
  const hasExact = /^## Open Rules Gaps$/m.test(indexText);
  const hasParenthetical = indexText.includes('## Open Rules Gaps (');
  if (hasExact && !hasParenthetical) {
    return makeResult('gaps-heading', true, 'found exact "## Open Rules Gaps" heading');
  }
  const lines = indexText.split('\n');
  const candidate = lines.find((line) => /^##\s.*(gap|question)/i.test(line));
  const detail = hasParenthetical
    ? `heading carries a parenthetical suffix (not exactly "## Open Rules Gaps"): "${lines.find((l) => l.includes('## Open Rules Gaps (')) ?? ''}"`
    : candidate
      ? `expected "## Open Rules Gaps" but found instead: "${candidate.trim()}"`
      : 'no gaps-shaped heading found at all';
  return makeResult('gaps-heading', false, detail);
}

const GAPS_BEGIN = '<!-- boardsmith:gaps:begin -->';
const GAPS_END = '<!-- boardsmith:gaps:end -->';

function checkGapsMachineOwned(indexText) {
  if (indexText === null) {
    return makeResult('gaps-machine-owned', false, 'cannot check: rulebook/INDEX.md missing');
  }
  const begin = indexText.indexOf(GAPS_BEGIN);
  const end = indexText.indexOf(GAPS_END);
  if (begin === -1 || end === -1) {
    return makeResult(
      'gaps-machine-owned',
      false,
      `machine-owned fences missing (begin=${begin !== -1}, end=${end !== -1}) — the section was rewritten wholesale rather than left to \`boardsmith-pipeline ingest-gaps\``,
    );
  }
  if (end < begin) {
    return makeResult('gaps-machine-owned', false, 'fences are out of order (end before begin)');
  }

  const inner = indexText.slice(begin + GAPS_BEGIN.length, end);
  const stray = inner
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && l !== '_None._' && !l.startsWith('Named-but-undefined'));
  if (stray.length) {
    return makeResult(
      'gaps-machine-owned',
      false,
      `${stray.length} hand-authored line(s) inside the machine-owned fences: ${stray.slice(0, 3).map((l) => JSON.stringify(l)).join(', ')}${stray.length > 3 ? ', …' : ''}`,
    );
  }

  const bodyLines = getGapsSectionBodyLines(indexText) ?? [];
  const outside = [];
  let insideFence = false;
  for (const line of bodyLines) {
    const t = line.trim();
    if (t === GAPS_BEGIN) { insideFence = true; continue; }
    if (t === GAPS_END) { insideFence = false; continue; }
    if (insideFence) continue;
    if (t === '' || t.startsWith('<!--') || t.startsWith('-->') || t.endsWith('-->')) continue;
    if (t.startsWith('Named-but-undefined') || t === '_None._') outside.push(t);
  }
  if (outside.length) {
    return makeResult(
      'gaps-machine-owned',
      false,
      `${outside.length} gap entr${outside.length === 1 ? 'y' : 'ies'} written OUTSIDE the machine-owned fences — the sweep will not see or replace them`,
    );
  }

  const entries = inner.split('\n').filter((l) => l.trim().startsWith('Named-but-undefined')).length;
  return makeResult(
    'gaps-machine-owned',
    true,
    `fences intact, nothing hand-authored; ${entries} swept entr${entries === 1 ? 'y' : 'ies'} between them`,
  );
}

function getGapsSectionBodyLines(indexText) {
  const lines = indexText.split('\n');
  const headingIdx = lines.findIndex((l) => l.trim() === '## Open Rules Gaps');
  if (headingIdx === -1) return null;
  const body = [];
  for (let i = headingIdx + 1; i < lines.length; i++) {
    if (lines[i].startsWith('## ')) break;
    body.push(lines[i]);
  }
  return body;
}

function countOrderedListEntries(bodyLines) {
  const numbered = bodyLines.filter((line) => /^\s*\d+[.)]\s+/.test(line)).length;
  const markers = bodyLines.filter((line) => /^\s*Named-but-undefined\b/.test(line)).length;
  return Math.max(numbered, markers);
}

function isExplicitNoneBody(bodyLines) {
  const substantive = bodyLines
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('<!--') && !l.startsWith('-->'));
  return substantive.length === 1 && substantive[0] === '_None._';
}

function checkGapsReconciliation(indexText, sliceFiles) {
  if (indexText === null) {
    return makeResult('gaps-reconciliation', false, 'cannot check: rulebook/INDEX.md missing');
  }

  const sliceMarkerCount = sliceFiles.reduce((sum, f) => {
    const matches = f.text.match(/Named-but-undefined/g);
    return sum + (matches ? matches.length : 0);
  }, 0);

  const bodyLines = getGapsSectionBodyLines(indexText);
  const sectionAbsent = bodyLines === null;

  // Only between the fences: the explainer comment's continuation lines would otherwise count as content.
  const begin = indexText.indexOf(GAPS_BEGIN);
  const end = indexText.indexOf(GAPS_END);
  const fenced = begin !== -1 && end > begin;
  const scanLines = fenced
    ? indexText.slice(begin + GAPS_BEGIN.length, end).split('\n')
    : (bodyLines ?? []);

  const explicitNone = !sectionAbsent && isExplicitNoneBody(scanLines);
  const entryCount = explicitNone ? 0 : countOrderedListEntries(scanLines);

  // Pristine _None._ is exempt: ingest leaves synthesis to /bs-build-chunk, but any partial fill must fail.
  const pass = !sectionAbsent && (explicitNone || entryCount === sliceMarkerCount);

  let direction = '';
  if (!pass && !sectionAbsent) {
    direction = explicitNone
      ? ''
      : sliceMarkerCount > entryCount
        ? ' (markers greater than entries: the section was PARTIALLY filled — the 2026-07-28 defect)'
        : ' (entries greater than markers: the section is not built purely from the slice markers)';
  }
  const sectionNote = sectionAbsent ? ' [no "## Open Rules Gaps" section found; treated as 0 entries]' : '';
  const detail = `section entries=${entryCount}, slice Named-but-undefined markers=${sliceMarkerCount}${direction}${sectionNote}`;
  return makeResult('gaps-reconciliation', pass, detail);
}

function checkTablesIntact(indexText) {
  if (indexText === null) {
    return makeResult('tables-intact', false, 'cannot check: rulebook/INDEX.md missing');
  }
  const lines = indexText.split('\n');
  const hasSlices = lines.some((l) => l.trim() === '## Slices');
  const hasTermSlice = lines.some((l) => l.trim() === '## Term → Slice');

  if (hasSlices && hasTermSlice) {
    return makeResult('tables-intact', true, 'both "## Slices" and "## Term → Slice" headings present');
  }

  const missing = [];
  if (!hasSlices) {
    const found = lines.find((l) => /^##\s.*slice/i.test(l) && l.trim() !== '## Slices');
    missing.push(`"## Slices" missing${found ? ` (found instead: "${found.trim()}")` : ''}`);
  }
  if (!hasTermSlice) {
    const found = lines.find((l) => /^##\s.*term/i.test(l));
    missing.push(`"## Term → Slice" missing${found ? ` (found instead: "${found.trim()}")` : ''}`);
  }
  return makeResult('tables-intact', false, missing.join('; '));
}

function checkVisualLines(sliceFiles, surveyText) {
  let visualTotal = 0;
  let derivedTotal = 0;
  const perFile = [];
  for (const f of sliceFiles) {
    const visualCount = (f.text.match(/^Visual \(p\.\d+/gm) || []).length;
    const derivedCount = (f.text.match(/^Derived \(p\.\d+/gm) || []).length;
    visualTotal += visualCount;
    derivedTotal += derivedCount;
    perFile.push(`${f.name}: Visual=${visualCount}, Derived=${derivedCount}`);
  }

  const surveyBody = (surveyText || '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#') && !l.startsWith('<!--') && !l.startsWith('-->'));
  const surveyPopulated = surveyBody.length >= 3;

  const presentationRecorded = visualTotal >= 1 || surveyPopulated;
  const pass = derivedTotal >= 1 && presentationRecorded;

  const where = visualTotal >= 1 ? `${visualTotal} inline Visual line(s)` : surveyPopulated ? '00-visual-survey.md' : 'NOWHERE';
  const detail =
    `totals: Visual=${visualTotal}, Derived=${derivedTotal}; presentation recorded in: ${where}` +
    ` | per-file: ${perFile.join('; ') || '(no slice files found)'}`;
  return makeResult('visual-lines', pass, detail);
}

function checkDerivedPurity(sliceFiles) {
  const lexiconRe = new RegExp(`(${PRESENTATION_LEXICON.join('|')})`, 'i');
  const offenses = [];
  for (const f of sliceFiles) {
    const lines = f.text.split('\n');
    lines.forEach((line, idx) => {
      if (/^Derived \(p\.\d+/.test(line)) {
        const m = line.match(lexiconRe);
        if (m) {
          offenses.push(`${f.name}:${idx + 1} (matched "${m[1]}")`);
        }
      }
    });
  }
  const pass = offenses.length === 0;
  const detail = pass
    ? 'no Derived (p. line matches the presentation lexicon'
    : `offending lines: ${offenses.join('; ')}`;
  return makeResult('derived-purity', pass, detail);
}

export function checkIngestArtifacts({ projectDir, sourceFileName, expectedSourceHash }) {
  const dir = rulebookDir(projectDir);
  const indexText = readIndexText(projectDir);
  const hasSourceDir = existsSync(path.join(dir, 'source')) && statSync(path.join(dir, 'source')).isDirectory();
  const sliceFiles = getSliceFiles(dir);

  const archiveExists = checkArchiveExists({ projectDir, sourceFileName });
  const { result: archiveHash, computedHash } = checkArchiveHash({
    projectDir,
    sourceFileName,
    expectedSourceHash,
  });
  const hashRecorded = checkHashRecorded(indexText, computedHash);
  const headerBlock = checkHeaderBlock(indexText, hasSourceDir);
  const gapsHeading = checkGapsHeading(indexText);
  const gapsMachineOwned = checkGapsMachineOwned(indexText);
  const gapsReconciliation = checkGapsReconciliation(indexText, sliceFiles);
  const tablesIntact = checkTablesIntact(indexText);
  const surveyPath = path.join(rulebookDir(projectDir), '00-visual-survey.md');
  const surveyText = existsSync(surveyPath) ? readFileSync(surveyPath, 'utf8') : '';
  const visualLines = checkVisualLines(sliceFiles, surveyText);
  const derivedPurity = checkDerivedPurity(sliceFiles);

  const checks = [
    archiveExists,
    archiveHash,
    hashRecorded,
    headerBlock,
    gapsHeading,
    gapsMachineOwned,
    gapsReconciliation,
    tablesIntact,
    visualLines,
    derivedPurity,
  ];

  return {
    pass: checks.every((c) => c.pass),
    checks,
  };
}
