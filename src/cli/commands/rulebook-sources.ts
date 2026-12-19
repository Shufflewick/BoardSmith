import { designRulebookDir } from '../lib/project-paths.js';
import { promises as fs } from 'node:fs';
import { readIfExists } from '../lib/read-if-exists.js';
import { join, resolve } from 'node:path';
import { styleText } from 'node:util';
import { projectDirOption } from '../lib/user-path.js';

// A slice's p.N citations are pages of its own document, so a companion's p.3 and the rulebook's p.3 differ.

// A separate section, never a second Source: pair: computeVerificationScope() reads the first Source: line as the primary.
export const ADDITIONAL_SOURCES_HEADING = '## Additional Sources';
export const ADDITIONAL_SOURCES_BEGIN = '<!-- boardsmith:additional-sources:begin -->';
export const ADDITIONAL_SOURCES_END = '<!-- boardsmith:additional-sources:end -->';

export interface AdditionalSourceRecord {
  path: string;
  sourceHash: string;
}

export function parseAdditionalSources(indexText: string): AdditionalSourceRecord[] {
  const begin = indexText.indexOf(ADDITIONAL_SOURCES_BEGIN);
  const end = indexText.indexOf(ADDITIONAL_SOURCES_END);
  if (begin === -1 || end === -1 || end < begin) return [];
  const body = indexText.slice(begin + ADDITIONAL_SOURCES_BEGIN.length, end);
  const records: AdditionalSourceRecord[] = [];
  // A | in a file name is written as \| so it cannot end the cell (#823).
  for (const row of body.matchAll(/^\|\s*((?:\\\||[^|])+?)\s*\|\s*([0-9a-f]{64})\s*\|\s*$/gm)) {
    records.push({ path: row[1].trim().replaceAll('\\|', '|'), sourceHash: row[2].trim() });
  }
  return records;
}

export const ARCHIVE_PREFIX = 'rulebook/source/';

export function recordedSourcePaths(indexText: string): string[] {
  const primary = /^Source:\s*(.*)$/m.exec(indexText)?.[1].trim();
  const paths = primary?.startsWith(ARCHIVE_PREFIX) ? [primary] : [];
  for (const row of parseAdditionalSources(indexText)) paths.push(row.path);
  return paths;
}

export const NON_SLICE_FILES = Object.freeze(['INDEX.md', '00-visual-survey.md']);

const SLICE_SOURCE_LINE_RE = /^Source:[ \t]+(\S.*?)[ \t]*$/;

function sourceLineIndex(lines: string[]): number {
  let i = 0;
  while (i < lines.length && lines[i].trim() === '') i++;
  if (i < lines.length && lines[i].startsWith('# ')) {
    i++;
    while (i < lines.length && lines[i].trim() === '') i++;
  }
  return i;
}

export function parseSliceSource(sliceText: string): string | undefined {
  const lines = sliceText.split(/\r?\n/);
  return SLICE_SOURCE_LINE_RE.exec(lines[sourceLineIndex(lines)] ?? '')?.[1];
}

export function withSliceSource(sliceText: string, source: string): string {
  const lines = sliceText.split('\n');
  const at = sourceLineIndex(lines);
  const line = `Source: ${source}`;
  if (SLICE_SOURCE_LINE_RE.test((lines[at] ?? '').replace(/\r$/, ''))) {
    lines[at] = line;
  } else if (at > 0 && lines[0].startsWith('# ')) {
    lines.splice(1, at - 1, '', line, '');
  } else {
    lines.splice(0, 0, line, '');
  }
  return lines.join('\n');
}

// A slice that names no document may come from any recorded one, matching the verify pass's answer before #311.
export function sliceDocuments(sliceSource: string | undefined, recorded: readonly string[]): string[] {
  return sliceSource ? [sliceSource] : [...recorded];
}

export async function readSliceSources(projectDir: string): Promise<Map<string, string | undefined>> {
  const rulebookDir = designRulebookDir(resolve(projectDir));
  const names = ((await readIfExists(rulebookDir, (p) => fs.readdir(p, { withFileTypes: true }))) ?? [])
    .filter((e) => e.isFile() && e.name.endsWith('.md') && !NON_SLICE_FILES.includes(e.name))
    .map((e) => e.name)
    .sort();
  const sources = new Map<string, string | undefined>();
  for (const name of names) {
    sources.set(name, parseSliceSource(await fs.readFile(join(rulebookDir, name), 'utf-8')));
  }
  return sources;
}

export async function readRecordedSourcePaths(projectDir: string): Promise<string[]> {
  const text = await readIfExists(join(designRulebookDir(resolve(projectDir)), 'INDEX.md'), (p) => fs.readFile(p, 'utf-8'));
  return text === undefined ? [] : recordedSourcePaths(text);
}

interface SliceSourceCheck {
  recorded: string[];
  unattributed: string[];
  unrecorded: Array<{ slice: string; source: string }>;
}

export async function checkSliceSources(projectDir: string): Promise<SliceSourceCheck> {
  const recorded = await readRecordedSourcePaths(projectDir);
  const result: SliceSourceCheck = { recorded, unattributed: [], unrecorded: [] };
  if (recorded.length === 0) return result;
  for (const [slice, source] of await readSliceSources(projectDir)) {
    if (!source) result.unattributed.push(slice);
    else if (!recorded.includes(source)) result.unrecorded.push({ slice, source });
  }
  return result;
}

export function describeSliceSourceProblems(check: SliceSourceCheck): string[] {
  const lines: string[] = [];
  const documents = check.recorded.join(', ');
  if (check.unattributed.length > 0) {
    lines.push(
      `${check.unattributed.length} slice${check.unattributed.length === 1 ? ' does' : 's do'} not say which document ${check.unattributed.length === 1 ? 'it was' : 'they were'} transcribed from:`,
      ...check.unattributed.map((s) => `  rulebook/${s}`),
    );
  }
  if (check.unrecorded.length > 0) {
    lines.push(
      `${check.unrecorded.length} slice${check.unrecorded.length === 1 ? ' names' : 's name'} a document rulebook/INDEX.md does not record:`,
      ...check.unrecorded.map((u) => `  rulebook/${u.slice} → ${u.source}`),
    );
  }
  lines.push(
    `A slice's first line under its title must be "Source: <document>", naming one of: ${documents}.`,
    `Its p.N citations are pages of that document. Record the document with:`,
    check.recorded.length === 1
      ? `  npx --no-install boardsmith-pipeline ingest-slice-source ${check.recorded[0]} ${[...check.unattributed, ...check.unrecorded.map((u) => u.slice)].join(' ')}`
      : `  npx --no-install boardsmith-pipeline ingest-slice-source <document> <slice...>   (once per document)`,
  );
  return lines;
}

export async function ingestSliceSourceCommand(
  document: string,
  slices: string[],
  options: { project?: string; json?: boolean } = {},
): Promise<{ document: string; written: string[]; unchanged: string[] }> {
  const projectDir = projectDirOption(options.project);
  await assertRecordedDocument(projectDir, document);
  const texts = await readNamedSlices(projectDir, slices);

  const rulebookDir = designRulebookDir(projectDir);
  const written: string[] = [];
  const unchanged: string[] = [];
  for (const [name, text] of texts) {
    const updated = withSliceSource(text, document);
    if (updated === text) {
      unchanged.push(name);
      continue;
    }
    await fs.writeFile(join(rulebookDir, name), updated);
    written.push(name);
  }

  const result = { document, written, unchanged };
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(styleText('green', `✓ ${written.length} slice${written.length === 1 ? ' now names' : 's now name'} ${document}`));
    if (unchanged.length > 0) console.log(styleText('gray', `  already recorded: ${unchanged.join(', ')}`));
  }
  return result;
}

async function assertRecordedDocument(projectDir: string, document: string): Promise<void> {
  const recorded = await readRecordedSourcePaths(projectDir);
  if (recorded.includes(document)) return;
  throw new Error(
    `"${document}" is not a document rulebook/INDEX.md records.\n` +
      (recorded.length > 0
        ? `Recorded documents: ${recorded.join(', ')}.\n`
        : `This project records no archived document, so its slices have none to name.\n`) +
      `Archive a further document first with \`npx --no-install boardsmith-pipeline ingest-archive <rulebook> --additional-source <path>\`.`,
  );
}

async function readNamedSlices(projectDir: string, slices: string[]): Promise<Map<string, string>> {
  if (slices.length === 0) {
    throw new Error('Name at least one slice, e.g. `npx --no-install boardsmith-pipeline ingest-slice-source <document> 01-setup.md`.');
  }
  const rulebookDir = designRulebookDir(projectDir);
  const texts = new Map<string, string>();
  for (const raw of slices) {
    const name = raw.startsWith('rulebook/') ? raw.slice('rulebook/'.length) : raw;
    if (name.includes('/') || !name.endsWith('.md') || NON_SLICE_FILES.includes(name)) {
      throw new Error(
        `"${raw}" is not a slice. Name a slice file in rulebook/, e.g. 01-setup.md ` +
          `(${NON_SLICE_FILES.join(' and ')} are not slices of one document).`,
      );
    }
    const text = await readIfExists(join(rulebookDir, name), (p) => fs.readFile(p, 'utf-8'));
    if (text === undefined) throw new Error(`No slice rulebook/${name} in ${projectDir}. Nothing was written.`);
    texts.set(name, text);
  }
  return texts;
}

export async function readLiveSlices(
  projectDir: string,
): Promise<{ path: string; text: string }[]> {
  const rulebookDir = designRulebookDir(projectDir);
  const entries = await readIfExists(rulebookDir, (p) => fs.readdir(p, { withFileTypes: true }));
  if (entries === undefined) {
    throw new Error(
      `No rulebook/ directory in ${projectDir}.\n` +
        `Pass --project <dir> to target the bs-project this check should read.`,
    );
  }
  const names = entries
    .filter(
      (e) =>
        e.isFile() &&
        e.name.endsWith('.md') &&
        e.name !== 'INDEX.md' &&
        e.name !== '00-visual-survey.md',
    )
    .map((e) => e.name)
    .sort();
  return Promise.all(
    names.map(async (name) => ({
      path: `rulebook/${name}`,
      text: await fs.readFile(join(rulebookDir, name), 'utf-8'),
    })),
  );
}
