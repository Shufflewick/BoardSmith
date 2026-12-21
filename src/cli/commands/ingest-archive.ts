import {
  designRulebookDir,
} from '../lib/project-paths.js';
import { projectDirOption, resolveUserPath } from '../lib/user-path.js';
import { codeHash, sha256Hex } from '../lib/hash.js';
import { readIfExists } from '../lib/read-if-exists.js';
import { promises as fs } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { styleText } from 'node:util';
import { DERIVED_LINE_RE } from './derived-line-pattern.js';
import {
  ADDITIONAL_SOURCES_BEGIN,
  ADDITIONAL_SOURCES_END,
  ADDITIONAL_SOURCES_HEADING,
  ARCHIVE_PREFIX,
  type AdditionalSourceRecord,
  parseAdditionalSources,
} from './rulebook-sources.js';

export interface IngestArchiveOptions {
  project?: string;
  edition?: string;
  json?: boolean;
  additionalSource?: string[];
  gameName?: string;
}

function archivePathFor(projectDir: string, userPath: string): string {
  return join(designRulebookDir(resolve(projectDir)), 'source', basename(resolveUserPath(process.cwd(), userPath)));
}

export function rulebookArchivePaths(
  projectDir: string,
  rulebook: string,
  additionalSources: readonly string[] = [],
): { archivePaths: string[]; indexPath: string } {
  return {
    archivePaths: [rulebook, ...additionalSources].map((path) => archivePathFor(projectDir, path)),
    indexPath: join(designRulebookDir(resolve(projectDir)), 'INDEX.md'),
  };
}

export const INDEX_HEADINGS = ['## Open Rules Gaps', '## Slices', '## Term → Slice'] as const;
export const HEADER_LABELS = ['Edition:', 'Source:', 'Source hash:', 'Transcribed:'] as const;
export const EDITION_UNKNOWN = 'not stated in the rulebook';
export const GAPS_EMPTY = '_None._';

// Bare 'edition' and 'unknown' are left out: they would fire on real editions like "First edition".
export const EDITION_EMPTY_LEXICON = Object.freeze([
  'not stated',
  'none stated',
  'no edition',
  'not specified',
  'unspecified',
  'none given',
  'unknown edition',
  'n/a',
]);

const EDITION_NOTE_LABEL = 'Edition note:';

export function normalizeEdition(raw: string | undefined): string {
  const trimmed = raw?.trim();
  if (!trimmed) return EDITION_UNKNOWN;
  const lower = trimmed.toLowerCase();
  if (EDITION_EMPTY_LEXICON.some((phrase) => lower.includes(phrase))) return EDITION_UNKNOWN;
  return trimmed;
}

// Fenced so hand-authoring is detectable: a session once filled this by hand with 2 of 5 gaps and it looked healthy.
export const GAPS_BEGIN = '<!-- boardsmith:gaps:begin -->';
export const GAPS_END = '<!-- boardsmith:gaps:end -->';

function isoDate(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function renderAdditionalSourcesSection(records: AdditionalSourceRecord[]): string {
  const rows = records.map((r) => `| ${r.path.replaceAll('|', '\\|')} | ${r.sourceHash} |`).join('\n');
  return `${ADDITIONAL_SOURCES_HEADING}

<!-- MACHINE-OWNED. Do not write between the fences below, and do not move or delete them.

     A project's PRIMARY \`Source:\`/\`Source hash:\` pair (in the header above) is the one
     \`computeVerificationScope()\` checks — that contract is unchanged. Additional archived source
     documents are recorded here instead, so a second \`npx --no-install boardsmith-pipeline ingest-archive <file>\` call
     augments this project's provenance rather than silently discarding the first source's record.
     Written and repaired by \`npx --no-install boardsmith-pipeline ingest-archive\`; do not edit by hand. -->

${ADDITIONAL_SOURCES_BEGIN}
| file | sha256 |
|------|--------|
${rows}
${ADDITIONAL_SOURCES_END}
`;
}

async function addAdditionalSource(
  indexPath: string,
  record: AdditionalSourceRecord,
): Promise<boolean> {
  const before = await fs.readFile(indexPath, 'utf-8');
  const existing = parseAdditionalSources(before);
  const already = existing.find((r) => r.path === record.path);
  if (already && already.sourceHash === record.sourceHash) return false;

  const merged = already
    ? existing.map((r) => (r.path === record.path ? record : r))
    : [...existing, record];
  merged.sort((a, b) => a.path.localeCompare(b.path));
  const newSection = renderAdditionalSourcesSection(merged);

  const begin = before.indexOf(ADDITIONAL_SOURCES_BEGIN);
  const end = before.indexOf(ADDITIONAL_SOURCES_END);
  let after: string;
  if (begin !== -1 && end !== -1 && end > begin) {
    const headingMatch = /^## Additional Sources[ \t]*$/m.exec(before);
    const headingStart = headingMatch ? headingMatch.index : begin;
    const sectionEnd = end + ADDITIONAL_SOURCES_END.length;
    after = before.slice(0, headingStart) + newSection + before.slice(sectionEnd);
  } else {
    const gapsHeadingMatch = /^## Open Rules Gaps[ \t]*$/m.exec(before);
    if (gapsHeadingMatch) {
      after = before.slice(0, gapsHeadingMatch.index) + newSection + '\n' + before.slice(gapsHeadingMatch.index);
    } else {
      const sep = before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
      after = before + sep + newSection;
    }
  }

  await fs.writeFile(indexPath, after);
  return true;
}

export function renderIndex(params: {
  gameName: string;
  edition: string | undefined;
  archivedPath: string;
  sourceHash: string;
  transcribed: string;
}): string {
  const { gameName, edition, archivedPath, sourceHash, transcribed } = params;
  const normalizedEdition = normalizeEdition(edition);
  const originalEdition = edition?.trim();
  const editionNoteLine =
    originalEdition && normalizedEdition === EDITION_UNKNOWN && originalEdition !== EDITION_UNKNOWN
      ? `\n${EDITION_NOTE_LABEL} ${originalEdition}`
      : '';
  return `# Rulebook Index — ${gameName}

Edition: ${normalizedEdition}${editionNoteLine}
Source: ${archivedPath}
Source hash: ${sourceHash}
Transcribed: ${transcribed}

<!-- The four header lines above are written by \`npx --no-install boardsmith-pipeline ingest-archive\` and are the
     provenance record a later verify pass reads. Do not edit them by hand.

     The two TABLE sections below are scaffolding for this ingest session to FILL. Keep every
     heading exactly as written — downstream tooling parses these strings. Add rows; do not
     rename, reword, reorder, or "improve" the headings.

     "## Open Rules Gaps" is NOT yours to fill — see the fence inside it. -->

${INDEX_HEADINGS[0]}

<!-- MACHINE-OWNED. Do not write between the fences below, and do not move or delete them.

     \`npx --no-install boardsmith-pipeline ingest-gaps\` fills this section by sweeping every
     \`Named-but-undefined (p.N): <rule name>\` marker out of the slice files. It runs
     automatically from the pre-commit hook \`boardsmith init\` installs, and from
     \`npx --no-install boardsmith-pipeline ingest-check\`. Anything you write here is overwritten on the next run.

     Why this is fenced rather than requested politely: on 2026-07-28 an ingest session filled
     this section by hand with 2 entries while its own slices carried 5 markers. Three real gaps
     vanished, and the result looked perfectly healthy — both entries were correctly worded. A
     hand-authored section cannot be distinguished from a swept one by reading it, so it is made
     structurally impossible instead. \`npx --no-install boardsmith-pipeline ingest-check\` fails if the fences are gone.

     Do NOT deduplicate these entries anywhere downstream, and note that the sweep does not
     either: a rule named in two slices and defined in neither is two entries, and that
     recurrence is signal.

     This section reports what transcription MARKED as named-but-undefined. It does not claim to
     be an exhaustive list of the rulebook's gaps. -->

${GAPS_BEGIN}
${GAPS_EMPTY}
${GAPS_END}

${INDEX_HEADINGS[1]}

| slice | pages | covers |
|-------|-------|--------|

${INDEX_HEADINGS[2]}

| term | slice |
|------|-------|
`;
}

// Not deduplicated: a rule named in two slices is two entries, and the harness reconciles this count against slice markers.
export async function ingestGapsCommand(
  options: { project?: string; json?: boolean; skipRelabel?: boolean; quiet?: boolean; printChanged?: boolean } = {},
): Promise<{ gapsWritten: number; slicesScanned: number; changed: boolean; files: string[] }> {
  const projectDir = projectDirOption(options.project);
  const quiet = options.quiet || options.printChanged;

  // Relabel first, inside this command, because a separate step was forgotten; the gaps sweep must read final slice content.
  const rulebookDir = designRulebookDir(projectDir);
  const files = new Set<string>();
  if (!options.skipRelabel) {
    const { changes } = await relabelDerivedLines({ project: projectDir, quiet });
    for (const c of changes) files.add(relative(projectDir, join(rulebookDir, c.file)));
  }
  const indexPath = join(rulebookDir, 'INDEX.md');

  const index = await readIfExists(indexPath, (p) => fs.readFile(p, 'utf-8'));
  if (index === undefined) {
    throw new Error(
      `No rulebook/INDEX.md in ${projectDir}.\n` +
        `Run \`boardsmith init <name> --rulebook <path>\` first, or \`npx --no-install boardsmith-pipeline ingest-archive <path>\` in an existing project.`,
    );
  }

  const entries: string[] = [];
  const names = (await fs.readdir(rulebookDir)).filter(
    (f) => f.endsWith('.md') && f !== 'INDEX.md',
  );
  for (const name of names.sort()) {
    const text = await fs.readFile(join(rulebookDir, name), 'utf-8');
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (trimmed.startsWith('Named-but-undefined')) entries.push(trimmed);
    }
  }

  const heading = INDEX_HEADINGS[0];
  if (index.indexOf(heading) === -1) {
    throw new Error(
      `rulebook/INDEX.md has no "${heading}" heading. It may have been hand-edited — restore it by re-running ingest-archive.`,
    );
  }

  const begin = index.indexOf(GAPS_BEGIN);
  const end = index.indexOf(GAPS_END);
  if (begin === -1 || end === -1 || end < begin) {
    throw new Error(
      `rulebook/INDEX.md's "${heading}" section is missing its machine-owned fences.\n` +
        `Expected ${GAPS_BEGIN} ... ${GAPS_END}.\n` +
        `This section is written by \`npx --no-install boardsmith-pipeline ingest-gaps\`, never by hand. Restore the fences by\n` +
        `re-running \`npx --no-install boardsmith-pipeline ingest-archive <rulebook>\`, then re-run this command.`,
    );
  }

  const before = index.slice(begin + GAPS_BEGIN.length, end);
  const body = entries.length
    ? `\n${entries.join('\n')}\n`
    : `\n${GAPS_EMPTY}\n`;
  if (before !== body) {
    await fs.writeFile(
      indexPath,
      index.slice(0, begin + GAPS_BEGIN.length) + body + index.slice(end),
    );
    files.add(relative(projectDir, indexPath));
  }

  const result = { gapsWritten: entries.length, slicesScanned: names.length, changed: files.size > 0, files: [...files] };
  if (options.printChanged) {
    process.stdout.write(result.files.map((f) => `${f}\0`).join(''));
    return result;
  }
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }
  if (!quiet) {
    console.log(
      styleText('green',
        `✓ Filled ${heading} — ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'} from ${names.length} slice${names.length === 1 ? '' : 's'}`,
      ),
    );
  }
  return result;
}

const PRESENTATION_LEXICON = Object.freeze([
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
  // Rendering terms only; 'numeral', 'pip' and 'card face' are left out because they can name rule-bearing properties.
  'card art',
  'color field',
  'colour field',
  'flat color',
  'flat colour',
  'saturated',
  'rounded corner',
  'background fill',
]);

const DERIVED_CITATION_BODY_SOURCE = DERIVED_LINE_RE.source.replace(/^\^Derived /, '');
const RELABEL_DERIVED_LINE_RE = new RegExp(
  `^(\\s*)Derived (${DERIVED_CITATION_BODY_SOURCE}):(.*)$`,
);

export async function relabelDerivedLines(
  options: { project?: string; quiet?: boolean } = {},
): Promise<{ relabelled: number; changes: Array<{ file: string; line: number; matched: string }> }> {
  const projectDir = projectDirOption(options.project);
  const dir = designRulebookDir(projectDir);
  const lexicon = new RegExp(`(${PRESENTATION_LEXICON.join('|')})`, 'i');

  let names: string[];
  try {
    names = (await fs.readdir(dir)).filter(
      (f) => f.endsWith('.md') && f !== 'INDEX.md' && f !== '00-visual-survey.md',
    );
  } catch {
    throw new Error(`No rulebook/ directory in ${projectDir}. Run transcription first.`);
  }

  const changed: Array<{ file: string; line: number; matched: string }> = [];

  for (const name of names.sort()) {
    const full = join(dir, name);
    const lines = (await fs.readFile(full, 'utf-8')).split('\n');
    let touched = false;

    for (let i = 0; i < lines.length; i++) {
      const m = RELABEL_DERIVED_LINE_RE.exec(lines[i]);
      if (!m) continue;
      const hit = lexicon.exec(m[3]);
      if (!hit) continue;
      lines[i] = `${m[1]}Visual ${m[2]}:${m[3]}`;
      changed.push({ file: name, line: i + 1, matched: hit[1] });
      touched = true;
    }

    if (touched) await fs.writeFile(full, lines.join('\n'));
  }

  const result = { relabelled: changed.length, changes: changed };
  if (options.quiet) return result;
  if (!changed.length) {
    console.log(styleText('green', '✓ No Derived (p. line carries presentation-only vocabulary'));
    return result;
  }
  console.log(
    styleText('green',
      `✓ Relabelled ${changed.length} line${changed.length === 1 ? '' : 's'} Derived → Visual`,
    ),
  );
  for (const c of changed) {
    console.log(`  ${styleText('gray', `${c.file}:${c.line}`)} matched "${c.matched}"`);
  }
  return result;
}

interface SourceToArchive {
  sourcePath: string;
  bytes: Buffer;
  archivePath: string;
  relArchivePath: string;
}

async function readSourceToArchive(
  projectDir: string,
  userPath: string,
  role: 'Rulebook' | 'Additional source',
): Promise<SourceToArchive> {
  const sourcePath = resolveUserPath(process.cwd(), userPath);
  const bytes = await readIfExists(sourcePath, (p) => fs.readFile(p));
  if (bytes === undefined) {
    throw new Error(
      `${role} not found: ${sourcePath}\n` +
        (role === 'Rulebook'
          ? 'Pass the path to the rulebook file (PDF, images, or text) as the first argument.'
          : 'Pass the path to a document the rules incorporate (PDF, images, or text) to --additional-source.'),
    );
  }
  return {
    sourcePath,
    bytes,
    archivePath: archivePathFor(projectDir, userPath),
    relArchivePath: `${ARCHIVE_PREFIX}${basename(sourcePath)}`,
  };
}

async function assertArchiveSlotFree(source: SourceToArchive): Promise<void> {
  const existing = await readIfExists(source.archivePath, (p) => fs.readFile(p));
  if (existing === undefined) return;
  if (codeHash(existing) !== codeHash(source.bytes)) {
    throw new Error(
      `${source.relArchivePath} already exists in this project and differs from ${source.sourcePath}.\n` +
        `Remove or rename the archived copy and re-run, or pass --project to target a different project.`,
    );
  }
}

async function archiveSource(source: SourceToArchive): Promise<string> {
  await fs.mkdir(dirname(source.archivePath), { recursive: true });
  await fs.writeFile(source.archivePath, source.bytes);
  const sourceHash = sha256Hex(await fs.readFile(source.archivePath));
  if (sourceHash !== sha256Hex(source.bytes)) {
    throw new Error(`Archived copy at ${source.relArchivePath} does not match the source. Aborting.`);
  }
  return sourceHash;
}

async function readAllSources(
  projectDir: string,
  rulebook: string,
  additional: readonly string[],
  indexPath: string,
): Promise<{ primary: SourceToArchive; additional: SourceToArchive[] }> {
  const primary = await readSourceToArchive(projectDir, rulebook, 'Rulebook');
  const extras: SourceToArchive[] = [];
  for (const path of additional) {
    extras.push(await readSourceToArchive(projectDir, path, 'Additional source'));
  }

  const indexText = await readIfExists(indexPath, (p) => fs.readFile(p, 'utf-8'));
  const recordedPrimary = indexText === undefined ? undefined : readCanonicalPrimarySource(indexText)?.path;

  const claimed = new Map<string, string>([[primary.relArchivePath, primary.sourcePath]]);
  for (const extra of extras) {
    if (extra.relArchivePath === primary.relArchivePath || extra.relArchivePath === recordedPrimary) {
      throw new Error(
        `${basename(extra.sourcePath)} is already the primary source (${extra.relArchivePath}).\n` +
          'Pass it once, as the first argument; --additional-source is for the other documents the rules incorporate.',
      );
    }
    const other = claimed.get(extra.relArchivePath);
    if (other !== undefined) {
      throw new Error(
        `${other} and ${extra.sourcePath} both archive to ${extra.relArchivePath}.\n` +
          'Rename one of them so every archived source has its own file name, then re-run.',
      );
    }
    claimed.set(extra.relArchivePath, extra.sourcePath);
  }

  for (const source of [primary, ...extras]) await assertArchiveSlotFree(source);
  return { primary, additional: extras };
}

export async function ingestArchiveCommand(
  rulebook: string,
  options: IngestArchiveOptions = {},
): Promise<void> {
  const projectDir = projectDirOption(options.project);
  const { indexPath } = rulebookArchivePaths(projectDir, rulebook);
  const sources = await readAllSources(projectDir, rulebook, options.additionalSource ?? [], indexPath);

  const relArchivePath = sources.primary.relArchivePath;
  const sourceHash = await archiveSource(sources.primary);

  const gameName = options.gameName ?? basename(projectDir);
  const transcribed = isoDate(new Date());

  // Probe before any write: a shared try once overwrote a designer's INDEX.md with a fresh scaffold on any repair error (T-173-01).
  const existingText = await readIfExists(indexPath, (p) => fs.readFile(p, 'utf-8'));

  let wroteIndex = false;
  let headerBroughtToContract = false;
  let recordedAsAdditionalSource = false;
  if (existingText === undefined) {
    await fs.mkdir(dirname(indexPath), { recursive: true });
    await fs.writeFile(
      indexPath,
      renderIndex({
        gameName,
        edition: options.edition,
        archivedPath: relArchivePath,
        sourceHash,
        transcribed,
      }),
    );
    wroteIndex = true;
    headerBroughtToContract = true;
  } else {
    const canonicalPrimary = readCanonicalPrimarySource(existingText);

    // A different canonical primary is kept and this file recorded as an additional source, so a second call never discards the first's provenance.
    if (canonicalPrimary && canonicalPrimary.path !== relArchivePath) {
      recordedAsAdditionalSource = await addAdditionalSource(indexPath, {
        path: relArchivePath,
        sourceHash,
      });
    } else {
      headerBroughtToContract = await repairExistingIndex(indexPath, {
        edition: options.edition,
        relArchivePath,
        sourceHash,
        transcribed,
      });
    }
  }

  const additionalSources: Array<{ archivedPath: string; sourceHash: string }> = [];
  for (const extra of sources.additional) {
    const extraHash = await archiveSource(extra);
    await addAdditionalSource(indexPath, { path: extra.relArchivePath, sourceHash: extraHash });
    additionalSources.push({ archivedPath: extra.relArchivePath, sourceHash: extraHash });
  }

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          archivedPath: relArchivePath,
          sourceHash,
          indexPath: 'rulebook/INDEX.md',
          wroteIndex,
          recordedAsAdditionalSource,
          additionalSources,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (recordedAsAdditionalSource) {
    console.log(styleText('green', '✓ Archived ADDITIONAL source rulebook (a different primary source is already recorded)'));
    console.log(`  ${styleText('gray', 'path:')} ${relArchivePath}`);
    console.log(`  ${styleText('gray', 'sha256:')} ${sourceHash}`);
    console.log(
      `  ${styleText('gray', 'index:')} rulebook/INDEX.md's "${ADDITIONAL_SOURCES_HEADING}" section updated (primary Source:/Source hash: untouched)`,
    );
  } else {
    console.log(styleText('green', '✓ Archived source rulebook'));
    console.log(`  ${styleText('gray', 'path:')} ${relArchivePath}`);
    console.log(`  ${styleText('gray', 'sha256:')} ${sourceHash}`);
    if (wroteIndex) {
      console.log(
        `  ${styleText('gray', 'index:')} rulebook/INDEX.md written with provenance header + section scaffolding`,
      );
    } else if (headerBroughtToContract) {
      console.log(
        `  ${styleText('gray', 'index:')} rulebook/INDEX.md provenance header updated (existing sections untouched)`,
      );
    } else {
      console.log(
        `  ${styleText('gray', 'index:')} rulebook/INDEX.md was NOT updated — its provenance header was already at contract`,
      );
    }
  }
  for (const extra of additionalSources) {
    console.log(styleText('green', '✓ Archived additional source'));
    console.log(`  ${styleText('gray', 'path:')} ${extra.archivedPath}`);
    console.log(`  ${styleText('gray', 'sha256:')} ${extra.sourceHash}`);
    console.log(`  ${styleText('gray', 'index:')} recorded in rulebook/INDEX.md's "${ADDITIONAL_SOURCES_HEADING}" section`);
  }
  if (recordedAsAdditionalSource) return;
  console.log();
  console.log(styleText('gray', 'Fill the scaffolded sections from the transcription summaries.'));
  console.log(styleText('gray', 'Keep every heading exactly as written — downstream tooling parses them.'));
}

function findLabelLine(
  text: string,
  label: string,
): { start: number; end: number; value: string } | undefined {
  const re = new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(.*)$`, 'm');
  const match = re.exec(text);
  if (!match) return undefined;
  return { start: match.index, end: match.index + match[0].length, value: match[1].trim() };
}

function isBarePathSource(text: string, sourceLine: { end: number; value: string }): boolean {
  const lineEnd = text.indexOf('\n', sourceLine.end);
  const nextLine = lineEnd === -1 ? undefined : text.slice(lineEnd + 1).split('\n')[0];
  return (
    (sourceLine.value.startsWith(ARCHIVE_PREFIX) || !/\s/.test(sourceLine.value)) &&
    (nextLine === undefined ||
      nextLine.trim() === '' ||
      nextLine.startsWith('## ') ||
      HEADER_LABELS.some((label) => nextLine.startsWith(label)))
  );
}

function readCanonicalPrimarySource(text: string): { path: string; hash: string } | undefined {
  const sourceLine = findLabelLine(text, 'Source:');
  const hashLine = findLabelLine(text, 'Source hash:');
  if (!sourceLine || !hashLine) return undefined;

  if (!isBarePathSource(text, sourceLine)) return undefined;

  return { path: sourceLine.value, hash: hashLine.value };
}

// Below the title, never offset 0, which once put the header line above the document's title (WR-01).
function afterTitleInsertionPoint(text: string): number {
  const titleMatch = /^# .*\r?\n/m.exec(text);
  if (!titleMatch) return 0;
  let insertAt = titleMatch.index + titleMatch[0].length;
  if (text.slice(insertAt, insertAt + 1) === '\n') {
    insertAt += 1;
  }
  return insertAt;
}

async function repairExistingIndex(
  indexPath: string,
  params: { edition: string | undefined; relArchivePath: string; sourceHash: string; transcribed: string },
): Promise<boolean> {
  const { edition, relArchivePath, sourceHash, transcribed } = params;
  const before = await fs.readFile(indexPath, 'utf-8');
  let text = before;

  const editionLine = findLabelLine(text, 'Edition:');
  const suppliedEdition = edition?.trim();
  if (suppliedEdition) {
    const normalizedEdition = normalizeEdition(suppliedEdition);
    const editionNoteLine =
      normalizedEdition === EDITION_UNKNOWN && suppliedEdition !== EDITION_UNKNOWN
        ? `${EDITION_NOTE_LABEL} ${suppliedEdition}`
        : undefined;
    text = text.replace(/^Edition note:.*\n?/m, '');
    const replacement = editionNoteLine
      ? `Edition: ${normalizedEdition}\n${editionNoteLine}`
      : `Edition: ${normalizedEdition}`;
    const at = findLabelLine(text, 'Edition:');
    if (at) {
      text = text.slice(0, at.start) + replacement + text.slice(at.end);
    } else {
      text = `Edition: ${normalizedEdition}${editionNoteLine ? `\n${editionNoteLine}` : ''}\n\n${text}`;
    }
  } else if (!editionLine) {
    const at = afterTitleInsertionPoint(text);
    text = text.slice(0, at) + `Edition: ${EDITION_UNKNOWN}\n\n` + text.slice(at);
  }

  const sourceLine = findLabelLine(text, 'Source:');
  if (!sourceLine) {
    const editionAt = findLabelLine(text, 'Edition:');
    if (editionAt) {
      const insertAt = text.indexOf('\n', editionAt.end);
      const at = insertAt === -1 ? text.length : insertAt + 1;
      text = text.slice(0, at) + `Source: ${relArchivePath}\n` + text.slice(at);
    } else {
      const at = afterTitleInsertionPoint(text);
      text = text.slice(0, at) + `Source: ${relArchivePath}\n\n` + text.slice(at);
    }
  } else if (sourceLine.value === relArchivePath) {
    // Already canonical — leave untouched. Load-bearing for idempotence (B9/B11): after a first
    // repair the file reads "Source: <canonical>" followed by the designer's now-unlabeled prose
    // continuation line, which is non-blank and would otherwise look like wrapped prose again.
  } else {
    const lineEnd = text.indexOf('\n', sourceLine.end);
    if (isBarePathSource(text, sourceLine)) {
      text = text.slice(0, sourceLine.start) + `Source: ${relArchivePath}` + text.slice(sourceLine.end);
    } else {
      // Wrapped prose is never cut: only its Source: label moves to a new canonical line inserted above it.
      text =
        text.slice(0, sourceLine.start) +
        `Source: ${relArchivePath}\n` +
        sourceLine.value +
        text.slice(lineEnd === -1 ? sourceLine.end : lineEnd);
    }
  }

  const hashLine = findLabelLine(text, 'Source hash:');
  if (hashLine) {
    text = text.slice(0, hashLine.start) + `Source hash: ${sourceHash}` + text.slice(hashLine.end);
  } else {
    const at = findLabelLine(text, 'Source:');
    const insertAfter = at ? text.indexOf('\n', at.end) : -1;
    const pos = insertAfter === -1 ? text.length : insertAfter + 1;
    text = text.slice(0, pos) + `Source hash: ${sourceHash}\n` + text.slice(pos);
  }

  // The transcription date moves only when the primary record changed (#351), not on a rerun or an added source.
  const transcribedLine = findLabelLine(text, 'Transcribed:');
  const priorPrimary = readCanonicalPrimarySource(before);
  const primaryUnchanged =
    priorPrimary !== undefined &&
    priorPrimary.path === relArchivePath &&
    priorPrimary.hash === sourceHash;
  if (transcribedLine && primaryUnchanged) {
    // The primary is the one already recorded: its transcription date stands.
  } else if (transcribedLine) {
    text =
      text.slice(0, transcribedLine.start) + `Transcribed: ${transcribed}` + text.slice(transcribedLine.end);
  } else {
    const at = findLabelLine(text, 'Source hash:');
    const insertAfter = at ? text.indexOf('\n', at.end) : -1;
    const pos = insertAfter === -1 ? text.length : insertAfter + 1;
    text = text.slice(0, pos) + `Transcribed: ${transcribed}\n` + text.slice(pos);
  }

  if (text === before) return false;
  await fs.writeFile(indexPath, text);
  return true;
}
