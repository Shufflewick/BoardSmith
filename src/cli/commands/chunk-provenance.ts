import {
  chunkMdPath,
  designDir,
  designRulebookDir,
  readChunkMdIfExists,
  relChunkMdPath,
  requireChunkSlugs,
  DESIGN_DIR,
} from '../lib/project-paths.js';
import { assertBareName } from '../lib/user-name.js';
import { codeHash, sha256Hex } from '../lib/hash.js';
import { promises as fs } from 'node:fs';
import { pathExists, readIfExists } from '../lib/read-if-exists.js';
import { basename, join, resolve } from 'node:path';
import { styleText } from 'node:util';
import { normalizeEdition } from './ingest-archive.js';
import {
  NON_SLICE_FILES,
  parseAdditionalSources,
  parseSliceSource,
  readRecordedSourcePaths,
  sliceDocuments,
} from './rulebook-sources.js';
import { ENGINE_REVISION } from '../../contract/index.js';
import { hashSkillsTree } from '../lib/skills-tree-hash.js';
import { fencedSectionBody, findHeadingIndex } from './build-manifest.js';
import { chunkStructureProblems } from './chunk-structure.js';
import { type SharedEdit, assessSignoffs, checkSignoff, readStatus } from './chunk-signoff.js';
import { projectDirOption } from '../lib/user-path.js';

export const SCOPE_FULL = 'full';
export const SCOPE_CODE_ONLY = 'code-conformance-only';

// pre-provenance-project stays distinct from source-missing, so a project that never had provenance does not read as damaged.
export const SCOPE_REASONS = Object.freeze([
  'source-missing',
  'source-hash-mismatch',
  'index-missing',
  'no-rulebook-project',
  'pre-provenance-project',
  'additional-source-missing',
  'additional-source-hash-mismatch',
  'slice-source-unrecorded',
] as const);

export type ScopeReason = (typeof SCOPE_REASONS)[number];

export interface VerificationScope {
  scope: typeof SCOPE_FULL | typeof SCOPE_CODE_ONLY;
  reason?: ScopeReason;
  edition?: string;
  sourcePath?: string;
  sourceHash?: string;
  additionalSources?: Array<{ sourcePath: string; sourceHash: string }>;
  failedAdditionalSources?: Array<{
    sourcePath: string;
    sourceHash: string;
    reason: 'additional-source-missing' | 'additional-source-hash-mismatch';
  }>;
}

// Takes no caller-declared scope, ever: a session declaring its own scope is how a partial verification passes as full.
export async function computeVerificationScope(projectDir: string): Promise<VerificationScope> {
  const dir = resolve(projectDir);
  const rulebookDir = designRulebookDir(dir);

  if (!(await pathExists(rulebookDir))) {
    return { scope: SCOPE_CODE_ONLY, reason: 'no-rulebook-project' };
  }

  const indexPath = join(rulebookDir, 'INDEX.md');
  const index = await readIfExists(indexPath, (p) => fs.readFile(p, 'utf-8'));
  if (index === undefined) return { scope: SCOPE_CODE_ONLY, reason: 'index-missing' };

  const { additionalSources, failedAdditionalSources } = await verifyAdditionalSources(dir, index);
  const additional = { additionalSources, failedAdditionalSources };

  const editionMatch = /^Edition:\s*(.*)$/m.exec(index);
  const edition = editionMatch ? normalizeEdition(editionMatch[1]) : undefined;

  const hashMatch = /^Source hash:\s*(.*)$/m.exec(index);
  if (!hashMatch) {
    return { scope: SCOPE_CODE_ONLY, reason: 'pre-provenance-project', edition, ...additional };
  }
  const sourceHash = hashMatch[1].trim();

  const sourceMatch = /^Source:\s*(.*)$/m.exec(index);
  const sourcePath = sourceMatch ? sourceMatch[1].trim() : undefined;

  // Source: is relative to design/, like every citation; resolving it anywhere else reports source-missing for a source that is there.
  const archivedFullPath = sourcePath ? join(designDir(dir), sourcePath) : undefined;
  const archivedBuf = archivedFullPath === undefined ? undefined : await readIfExists(archivedFullPath, (p) => fs.readFile(p));
  if (!archivedBuf) {
    return {
      scope: SCOPE_CODE_ONLY,
      reason: 'source-missing',
      edition,
      sourcePath,
      sourceHash,
      ...additional,
    };
  }

  if (!matchesRecordedHash(archivedBuf, sourceHash)) {
    return {
      scope: SCOPE_CODE_ONLY,
      reason: 'source-hash-mismatch',
      edition,
      sourcePath,
      sourceHash,
      ...additional,
    };
  }

  const firstFailure =
    failedAdditionalSources.find((f) => f.reason === 'additional-source-missing') ??
    failedAdditionalSources[0];
  if (firstFailure) {
    return {
      scope: SCOPE_CODE_ONLY,
      reason: firstFailure.reason,
      edition,
      sourcePath,
      sourceHash,
      ...additional,
    };
  }

  return { scope: SCOPE_FULL, edition, sourcePath, sourceHash, ...additional };
}

const PROJECT_WIDE_REASONS: ReadonlySet<ScopeReason> = new Set([
  'no-rulebook-project',
  'index-missing',
  'pre-provenance-project',
]);

const DOCUMENT_REASON_PRECEDENCE: readonly ScopeReason[] = [
  'source-missing',
  'source-hash-mismatch',
  'additional-source-missing',
  'additional-source-hash-mismatch',
  'slice-source-unrecorded',
];

export function documentFailure(scope: VerificationScope, document: string): ScopeReason | undefined {
  if (scope.reason && PROJECT_WIDE_REASONS.has(scope.reason)) return scope.reason;
  if (document === scope.sourcePath) {
    return scope.reason === 'source-missing' || scope.reason === 'source-hash-mismatch'
      ? scope.reason
      : undefined;
  }
  const failed = scope.failedAdditionalSources?.find((f) => f.sourcePath === document);
  if (failed) return failed.reason;
  if (scope.additionalSources?.some((a) => a.sourcePath === document)) return undefined;
  return 'slice-source-unrecorded';
}

export function scopeForDocuments(scope: VerificationScope, documents: readonly string[]): VerificationScope {
  if (documents.length === 0) return scope;
  if (scope.reason && PROJECT_WIDE_REASONS.has(scope.reason)) return scope;
  const failures = new Set(documents.map((d) => documentFailure(scope, d)).filter((r) => r !== undefined));
  const reason = DOCUMENT_REASON_PRECEDENCE.find((r) => failures.has(r));
  if (reason) return { ...scope, scope: SCOPE_CODE_ONLY, reason };
  const full: VerificationScope = { ...scope, scope: SCOPE_FULL };
  delete full.reason;
  return full;
}

// ingest-archive records the raw bytes, and git may check a text source out with the other line endings (#2121).
function matchesRecordedHash(content: Buffer, recorded: string): boolean {
  const lf = content.toString('latin1').replaceAll('\r\n', '\n');
  return [content, Buffer.from(lf, 'latin1'), Buffer.from(lf.replaceAll('\n', '\r\n'), 'latin1')].some(
    (form) => sha256Hex(form) === recorded,
  );
}

async function verifyAdditionalSources(
  dir: string,
  index: string,
): Promise<Required<Pick<VerificationScope, 'additionalSources' | 'failedAdditionalSources'>>> {
  const additionalSources: Array<{ sourcePath: string; sourceHash: string }> = [];
  const failedAdditionalSources: NonNullable<VerificationScope['failedAdditionalSources']> = [];
  for (const record of parseAdditionalSources(index)) {
    const row = { sourcePath: record.path, sourceHash: record.sourceHash };
    const buf = await readIfExists(join(designDir(dir), record.path), (p) => fs.readFile(p));
    if (buf === undefined) {
      failedAdditionalSources.push({ ...row, reason: 'additional-source-missing' });
      continue;
    }
    if (matchesRecordedHash(buf, record.sourceHash)) {
      additionalSources.push(row);
    } else {
      failedAdditionalSources.push({ ...row, reason: 'additional-source-hash-mismatch' });
    }
  }
  return { additionalSources, failedAdditionalSources };
}

// Resolves against the rulebook/ listing, not INDEX.md Slices, which some projects lack; an unresolvable citation is kept verbatim.
export function resolveCitedSlices(
  chunkText: string,
  sliceFilenames: string[],
): { resolved: string[]; unresolved: string[] } {
  const resolved = new Set<string>();
  const unresolved = new Set<string>();

  const CITATION = /rulebook\/[A-Za-z0-9._-]+/g;

  for (const match of chunkText.matchAll(CITATION)) {
    const raw = match[0];
    let token = raw;
    while (token.endsWith('.')) token = token.slice(0, -1);

    const name = token.slice('rulebook/'.length);
    if (!name) continue;

    if (name.endsWith('.md')) {
      if (sliceFilenames.includes(name)) {
        resolved.add(`rulebook/${name}`);
      } else {
        unresolved.add(token);
      }
      continue;
    }

    const candidates = sliceFilenames.filter((f) => f.startsWith(name));
    if (candidates.length === 1) {
      resolved.add(`rulebook/${candidates[0]}`);
    } else {
      unresolved.add(token);
    }
  }

  return { resolved: [...resolved].sort(), unresolved: [...unresolved].sort() };
}

async function readCitedSlices(
  projectDir: string,
  resolved: string[],
): Promise<{ citedSlices: Array<{ path: string; hash: string }>; documents: string[] }> {
  const recorded = await readRecordedSourcePaths(projectDir);
  const citedSlices: Array<{ path: string; hash: string }> = [];
  const documents = new Set<string>();
  for (const rel of resolved) {
    const bytes = await fs.readFile(join(designDir(projectDir), rel));
    citedSlices.push({ path: rel, hash: codeHash(bytes) });
    const sliceSource = NON_SLICE_FILES.includes(basename(rel)) ? undefined : parseSliceSource(bytes.toString('utf-8'));
    for (const d of sliceDocuments(sliceSource, recorded)) documents.add(d);
  }
  return { citedSlices, documents: [...documents] };
}

export const VERIFIED_AGAINST_HEADING = '## Verified Against';

// Its own fence pair: two machine-owned sections sharing one pair risks one write corrupting the other.
export const VERIFIED_AGAINST_BEGIN = '<!-- boardsmith:verified-against:begin -->';
export const VERIFIED_AGAINST_END = '<!-- boardsmith:verified-against:end -->';

// The block is chunk-check's own output, so ledger-check must not read its source paths as cited evidence (#1927).
export function withoutVerifiedAgainst(chunkText: string): string {
  const fenced = fencedSectionBody(chunkText, VERIFIED_AGAINST_HEADING, VERIFIED_AGAINST_BEGIN, VERIFIED_AGAINST_END);
  if (typeof fenced === 'string') return chunkText;
  const blanked = chunkText.slice(fenced.start, fenced.end).replace(/[^\n]/g, '');
  return chunkText.slice(0, fenced.start) + blanked + chunkText.slice(fenced.end);
}

export const VERIFIED_AGAINST_LABELS = Object.freeze([
  'Scope:',
  'Reason:',
  'Rulebook edition:',
  'Rulebook source hash:',
  'Engine revision:',
  'Skills tree hash:',
  'Cited slices:',
  'Unresolved citations:',
  'Additional source hash:',
] as const);

const [
  LABEL_SCOPE,
  LABEL_REASON,
  LABEL_EDITION,
  LABEL_SOURCE_HASH,
  LABEL_ENGINE,
  LABEL_SKILLS_HASH,
  LABEL_CITED,
  LABEL_UNRESOLVED,
  LABEL_ADDITIONAL_SOURCE,
] = VERIFIED_AGAINST_LABELS;

// Blocks before #440 recorded package.json's version, 0.0.1 for every engine, so they name no engine and recording one does not make them stale.
const PRE_ENGINE_LINE_RE = /^BoardSmith version:.*$/m;
const ENGINE_LINE_RE = new RegExp(`^${LABEL_ENGINE} (\\d+)$`, 'm');

// Hash first because it is fixed-width, so a path containing spaces still parses.
const ADDITIONAL_SOURCE_LINE_RE = new RegExp(
  `^${LABEL_ADDITIONAL_SOURCE}\\s+([0-9a-f]{64})\\s+(\\S.*)$`,
  'gm',
);

export const VERIFIED_AGAINST_EMPTY = '_Not yet recorded._';

export interface VerifiedAgainstRecord {
  scope: typeof SCOPE_FULL | typeof SCOPE_CODE_ONLY;
  reason?: ScopeReason;
  edition?: string;
  sourceHash?: string;
  additionalSources?: Array<{ sourcePath: string; sourceHash: string }>;
  engineRevision: number;
  skillsTreeHash: string;
  citedSlices: Array<{ path: string; hash: string }>;
  unresolved: string[];
}

export function renderVerifiedAgainst(record: VerifiedAgainstRecord): string {
  const lines: string[] = [];
  lines.push(`${LABEL_SCOPE} ${record.scope}`);
  if (record.scope === SCOPE_CODE_ONLY && record.reason) {
    lines.push(`${LABEL_REASON} ${record.reason}`);
  }
  lines.push(`${LABEL_EDITION} ${record.edition ?? 'none recorded'}`);
  lines.push(`${LABEL_SOURCE_HASH} ${record.sourceHash ?? 'none recorded'}`);
  for (const additional of record.additionalSources ?? []) {
    lines.push(`${LABEL_ADDITIONAL_SOURCE} ${additional.sourceHash} ${additional.sourcePath}`);
  }
  lines.push(`${LABEL_ENGINE} ${record.engineRevision}`);
  lines.push(`${LABEL_SKILLS_HASH} ${record.skillsTreeHash}`);
  lines.push('');
  lines.push(LABEL_CITED);
  lines.push('');
  if (record.citedSlices.length) {
    lines.push('| slice | sha256 |');
    lines.push('|---|---|');
    for (const s of record.citedSlices) lines.push(`| ${s.path} | ${s.hash} |`);
  } else {
    lines.push(VERIFIED_AGAINST_EMPTY);
  }
  if (record.unresolved.length) {
    lines.push('');
    lines.push(LABEL_UNRESOLVED);
    lines.push('');
    for (const u of record.unresolved) lines.push(`- ${u}`);
  }
  return `\n${lines.join('\n')}\n`;
}

function renderVerifiedAgainstSection(record: VerifiedAgainstRecord): string {
  return `${VERIFIED_AGAINST_HEADING}

<!-- MACHINE-OWNED. Do not write between the fences below, and do not move or delete them.

     \`npx --no-install boardsmith-pipeline chunk-check <slug>\` computes this block from disk state: the SHA-256 of each
     rulebook slice this chunk cites, the rulebook index's own \`Source hash:\` line as the
     edition anchor, the installed engine's contract revision, and the verification scope
     \`computeVerificationScope()\` derives from disk. Any of those changing makes the block stale.
     The skills-tree content hash is provenance only: it records which skill text governed the
     verification, and a later skills reinstall leaves the block current. It runs from \`close\`
     and repairs this block on every run. Anything you write here is overwritten on the next run.

     It is fenced rather than requested politely because a hand-authored provenance block is
     indistinguishable from a correct one by reading it, so it is made structurally impossible
     instead —
     \`npx --no-install boardsmith-pipeline chunk-check\` refuses to write, rather than silently re-fencing, when these
     markers are gone. -->

${VERIFIED_AGAINST_BEGIN}${renderVerifiedAgainst(record)}${VERIFIED_AGAINST_END}
`;
}

// The writer sets no exit code and prints nothing, because a verify Close that calls it must exit 0.
export interface VerifiedAgainstWriteResult {
  slug: string;
  scope: typeof SCOPE_FULL | typeof SCOPE_CODE_ONLY;
  reason?: ScopeReason;
  changed: boolean;
  citedSlices: string[];
  unresolved: string[];
  citedSliceHashes: Array<{ path: string; hash: string }>;
  skillsTreeChanged?: { recorded: string; installed: string };
  engineRecorded?: number;
  previousBody?: string;
}

export async function recordVerifiedAgainst(
  slug: string,
  options: VerifiedAgainstOptions = {},
): Promise<VerifiedAgainstWriteResult> {
  const { result, chunkPath, updated } = await planVerifiedAgainst(slug, options);
  if (result.changed || result.engineRecorded !== undefined) await fs.writeFile(chunkPath, updated);
  return result;
}

export async function verifiedAgainstIsCurrent(projectDir: string, slug: string): Promise<boolean> {
  return !(await planVerifiedAgainst(slug, { project: projectDir })).result.changed;
}

interface VerifiedAgainstOptions {
  project?: string;
}

const namesNoEngine = (body: string): boolean => !ENGINE_LINE_RE.test(body) && PRE_ENGINE_LINE_RE.test(body);

function skillsReinstalled(
  recorded: string | undefined,
  installed: string,
): { skillsTreeChanged?: { recorded: string; installed: string } } {
  return recorded !== undefined && recorded !== installed ? { skillsTreeChanged: { recorded, installed } } : {};
}

// The skills hash is provenance, not an input (#438): a reinstall alone never makes a block stale.
function compareToRecorded(
  previousBody: string | undefined,
  record: VerifiedAgainstRecord,
  newBody: string,
): { changed: boolean; skillsTreeChanged?: { recorded: string; installed: string }; engineRecorded?: number; compared?: string } {
  if (previousBody === undefined) return { changed: true };
  const recordedSkills = new RegExp(`^${LABEL_SKILLS_HASH} (.*)$`, 'm').exec(previousBody)?.[1];
  const asRecorded =
    recordedSkills === undefined ? newBody : renderVerifiedAgainst({ ...record, skillsTreeHash: recordedSkills });
  const engineUnknown = namesNoEngine(previousBody);
  const compared = engineUnknown
    ? previousBody.replace(PRE_ENGINE_LINE_RE, `${LABEL_ENGINE} ${record.engineRevision}`)
    : previousBody;
  if (compared.replaceAll('\r\n', '\n') !== asRecorded) return { changed: true };
  return {
    changed: false,
    compared,
    ...skillsReinstalled(recordedSkills, record.skillsTreeHash),
    ...(engineUnknown ? { engineRecorded: record.engineRevision } : {}),
  };
}

async function planVerifiedAgainst(
  slug: string,
  options: VerifiedAgainstOptions,
): Promise<{ result: VerifiedAgainstWriteResult; chunkPath: string; updated: string }> {
  const projectDir = projectDirOption(options.project);
  const chunkPath = chunkMdPath(projectDir, slug);
  const relChunkPath = relChunkMdPath(slug);

  const chunkText = await readIfExists(chunkPath, (p) => fs.readFile(p, 'utf-8'));
  if (chunkText === undefined) {
    throw new Error(
      `No chunk found at ${relChunkPath} in ${projectDir}.\n` +
        `Check the slug, or run \`npx --no-install boardsmith-pipeline chunk-provenance-status\` to list known chunks.`,
    );
  }
  const structureProblems = chunkStructureProblems(chunkText);
  if (structureProblems.length) {
    throw new Error(
      `${relChunkPath} has more than one place an edit to a heading or checklist line could land, so ` +
        `an edit can miss the real one. Fix these, then run \`npx --no-install boardsmith-pipeline chunk-check\` again:\n` +
        structureProblems.map((p) => `  • ${p}`).join('\n') +
        '\nA CHUNK.md made from an older CHUNK.template.md has such lines in its guidance comments; ' +
        'delete them from the comments, since the template no longer writes them.',
    );
  }

  const projectScope = await computeVerificationScope(projectDir);

  const rulebookDir = designRulebookDir(projectDir);
  const sliceFilenames = ((await readIfExists(rulebookDir, (p) => fs.readdir(p))) ?? []).filter(
    (f) => f.endsWith('.md') && f !== 'INDEX.md',
  );

  const headingIdx = findHeadingIndex(chunkText, VERIFIED_AGAINST_HEADING);

  // Scan only before this section: the block's own comment mentions the rulebook index, and reading it would keep `changed` from settling.
  const citableText = headingIdx === -1 ? chunkText : chunkText.slice(0, headingIdx);
  const { resolved, unresolved } = resolveCitedSlices(citableText, sliceFilenames);
  const { citedSlices, documents } = await readCitedSlices(projectDir, resolved);
  const scope = scopeForDocuments(projectScope, documents);

  const record: VerifiedAgainstRecord = {
    scope: scope.scope,
    reason: scope.reason,
    edition: scope.edition,
    sourceHash: scope.sourceHash,
    additionalSources: scope.additionalSources ?? [],
    engineRevision: ENGINE_REVISION,
    skillsTreeHash: await hashSkillsTree(projectDir),
    citedSlices,
    unresolved,
  };

  const newBody = renderVerifiedAgainst(record);

  let updated: string;
  let previousBody: string | undefined;

  const fenced = fencedSectionBody(chunkText, VERIFIED_AGAINST_HEADING, VERIFIED_AGAINST_BEGIN, VERIFIED_AGAINST_END);
  if (fenced === 'absent') {
    const separator = chunkText.endsWith('\n\n') ? '' : chunkText.endsWith('\n') ? '\n' : '\n\n';
    updated = chunkText + separator + renderVerifiedAgainstSection(record);
  } else {
    // Written strictly between the fences: a heading-to-heading range would silently overwrite a hand-written section.
    if (fenced === 'unfenced') {
      throw new Error(
        `${relChunkPath}'s "${VERIFIED_AGAINST_HEADING}" section is missing its machine-owned fences.\n` +
          `Expected ${VERIFIED_AGAINST_BEGIN} ... ${VERIFIED_AGAINST_END}.\n` +
          `This section is written by \`npx --no-install boardsmith-pipeline chunk-check\`, never by hand. Restore it by\n` +
          `deleting the entire "${VERIFIED_AGAINST_HEADING}" section from ${relChunkPath},\n` +
          `then re-run \`npx --no-install boardsmith-pipeline chunk-check ${slug}\`.`,
      );
    }
    previousBody = chunkText.slice(fenced.start, fenced.end);
    updated = chunkText.slice(0, fenced.start) + newBody + chunkText.slice(fenced.end);
  }

  const { changed, skillsTreeChanged, engineRecorded, compared } = compareToRecorded(previousBody, record, newBody);
  if (engineRecorded !== undefined) updated = chunkText.replace(previousBody!, compared!);

  const result: VerifiedAgainstWriteResult = {
    slug,
    scope: record.scope,
    reason: record.reason,
    changed,
    citedSlices: citedSlices.map((c) => c.path),
    citedSliceHashes: citedSlices,
    unresolved,
    ...(previousBody !== undefined ? { previousBody } : {}),
    ...(skillsTreeChanged ? { skillsTreeChanged } : {}),
    ...(engineRecorded !== undefined ? { engineRecorded } : {}),
  };
  return { result, chunkPath, updated };
}

function reportUpToDate(
  slug: string,
  record: { scope: string; reason?: string },
  skillsTreeChanged: VerifiedAgainstWriteResult['skillsTreeChanged'],
  engineRecorded: number | undefined,
): void {
  console.log(
    styleText('green',
      `✓ ${relChunkMdPath(slug)} — Verified Against up to date (${record.scope}${record.reason ? `, ${record.reason}` : ''})`,
    ),
  );
  if (skillsTreeChanged) {
    console.log(
      `  The bs skills have been reinstalled since ${slug} was verified (skills tree hash ` +
        `${skillsTreeChanged.recorded} then, ${skillsTreeChanged.installed} now). That is recorded ` +
        `as provenance only and does not make the chunk stale; nothing to do.`,
    );
  }
  if (engineRecorded !== undefined) {
    console.log(
      `  ${slug} was verified before its Verified Against block recorded the engine. It now records ` +
        `engine revision ${engineRecorded}, the one installed; that does not make the chunk stale. ` +
        `Commit ${DESIGN_DIR}/${relChunkMdPath(slug)}.`,
    );
  }
}

export async function chunkCheckCommand(
  slug: string,
  options: {
    project?: string;
    json?: boolean;
  } = {},
): Promise<void> {
  // Refused before it is joined into a path, so a path-shaped slug cannot write into another project's CHUNK.md (#240).
  assertBareName(
    '<slug>',
    slug,
    'Pass the slug of a chunk in this project, which is the name of a directory under ' +
      'design/chunks/ holding a CHUNK.md.\n' +
      '`npx --no-install boardsmith-pipeline chunk-provenance-status` lists them; `--project <dir>` picks a different ' +
      'project.',
  );

  const relChunkPath = relChunkMdPath(slug);

  const {
    scope: recordScope,
    reason: recordReason,
    changed,
    citedSlices,
    citedSliceHashes,
    unresolved,
    previousBody,
    skillsTreeChanged,
    engineRecorded,
  } = await recordVerifiedAgainst(slug, { project: options.project });
  const record = { scope: recordScope, reason: recordReason };

  const signoffProblems = await checkSignoff(projectDirOption(options.project), slug);

  const result = {
    slug,
    scope: record.scope,
    reason: record.reason,
    changed,
    citedSlices,
    unresolved,
    signoffProblems,
    ...(skillsTreeChanged ? { skillsTreeChanged } : {}),
    ...(engineRecorded !== undefined ? { engineRecorded } : {}),
  };

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  }

  if (signoffProblems.length) {
    if (!options.json) {
      console.error(styleText('red', `${relChunkPath}'s verified status is not backed by a valid sign-off:`));
      for (const p of signoffProblems) console.error(`  • ${p}`);
      console.error('');
    }
    process.exitCode = 1;
  }

  if (!changed) {
    if (!options.json && !signoffProblems.length) reportUpToDate(slug, record, skillsTreeChanged, engineRecorded);
    return;
  }

  if (!options.json) {
    const bullets: string[] = [];
    if (previousBody === undefined) {
      bullets.push('block created');
    } else {
      if (!previousBody.includes(`${LABEL_SCOPE} ${record.scope}`)) {
        bullets.push(`scope changed → ${record.scope}${record.reason ? ` (${record.reason})` : ''}`);
      }
      if (citedSliceHashes.some((s) => !previousBody!.includes(`| ${s.path} | ${s.hash} |`))) {
        bullets.push('cited-slice hashes rewritten');
      }
      if (unresolved.length && !unresolved.every((u) => previousBody!.includes(u))) {
        bullets.push('unresolved citations changed');
      }
      if (!bullets.length) bullets.push('provenance fields refreshed');
    }

    console.error(styleText('yellow', `${relChunkPath}'s "${VERIFIED_AGAINST_HEADING}" was out of sync. It has been REPAIRED:`));
    for (const b of bullets) {
      console.error(`  • ${b}`);
    }
    console.error('');
    console.error(styleText('yellow', `Re-read ${relChunkPath} before continuing — the copy you have is stale.`));
    console.error(styleText('dim', `Then re-run \`npx --no-install boardsmith-pipeline chunk-check ${slug}\`; it will pass.`));
  }

  process.exitCode = 1;
}

const engineKey = (parsed: ParsedVerifiedAgainst): string => String(parsed.engineRevision ?? 'unknown');

function engineDriftLine(key: string, slugs: string[]): string {
  const note = key === 'unknown' ? ' (verified before the block recorded the engine; chunk-check records it)' : '';
  return `  engine revision ${key}: ${slugs.join(', ')}${note}`;
}

// unknown is its own state: a chunk verified before provenance existed is older, not damaged, and must not read as code-conformance-only.
export const PROVENANCE_UNKNOWN = 'unknown';

export interface ParsedVerifiedAgainst {
  state: typeof SCOPE_FULL | typeof SCOPE_CODE_ONLY | typeof PROVENANCE_UNKNOWN;
  reason?: ScopeReason;
  edition?: string;
  sourceHash?: string;
  additionalSources: Array<{ sourcePath: string; sourceHash: string }>;
  engineRevision?: number;
  skillsTreeHash?: string;
  citedSlices: string[];
  unresolved: string[];
  blockMalformed: boolean;
}

function unparsed(blockMalformed: boolean): ParsedVerifiedAgainst {
  return {
    state: PROVENANCE_UNKNOWN,
    additionalSources: [],
    citedSlices: [],
    unresolved: [],
    blockMalformed,
  };
}

// Strict: a partially parsed block is unknown, so a forged or damaged block cannot pass as a verification record.
export function parseVerifiedAgainst(chunkText: string): ParsedVerifiedAgainst {
  const fenced = fencedSectionBody(chunkText, VERIFIED_AGAINST_HEADING, VERIFIED_AGAINST_BEGIN, VERIFIED_AGAINST_END);
  if (fenced === 'absent') return unparsed(false);
  if (fenced === 'unfenced') return unparsed(true);

  const body = chunkText.slice(fenced.start, fenced.end).replaceAll('\r\n', '\n').trim();
  if (body === VERIFIED_AGAINST_EMPTY) return unparsed(false);

  const readLabel = (label: string): string | undefined => {
    const match = new RegExp(`^${label}\\s*(.*)$`, 'm').exec(body);
    return match ? match[1].trim() : undefined;
  };

  const scopeRaw = readLabel(LABEL_SCOPE);
  const editionRaw = readLabel(LABEL_EDITION);
  const sourceHashRaw = readLabel(LABEL_SOURCE_HASH);
  const engineRaw = ENGINE_LINE_RE.exec(body)?.[1];
  const skillsHashRaw = readLabel(LABEL_SKILLS_HASH);

  if (
    (scopeRaw !== SCOPE_FULL && scopeRaw !== SCOPE_CODE_ONLY) ||
    editionRaw === undefined ||
    sourceHashRaw === undefined ||
    (engineRaw === undefined && !PRE_ENGINE_LINE_RE.test(body)) ||
    !skillsHashRaw ||
    !body.includes(LABEL_CITED)
  ) {
    return unparsed(true);
  }

  let reason: ScopeReason | undefined;
  if (scopeRaw === SCOPE_CODE_ONLY) {
    const reasonRaw = readLabel(LABEL_REASON);
    if (!reasonRaw || !(SCOPE_REASONS as readonly string[]).includes(reasonRaw)) {
      return unparsed(true);
    }
    reason = reasonRaw as ScopeReason;
  }

  const citedSlices: string[] = [];
  const citedSectionMatch = new RegExp(
    `${LABEL_CITED}\\s*\\n\\n([\\s\\S]*?)(?:\\n\\n${LABEL_UNRESOLVED}|$)`,
  ).exec(body);
  if (citedSectionMatch) {
    for (const row of citedSectionMatch[1].matchAll(/^\|\s*(rulebook\/[^\s|]+)\s*\|/gm)) {
      citedSlices.push(row[1]);
    }
  }

  const unresolved: string[] = [];
  const unresolvedSectionMatch = new RegExp(`${LABEL_UNRESOLVED}\\s*\\n\\n([\\s\\S]*)$`).exec(
    body,
  );
  if (unresolvedSectionMatch) {
    for (const bullet of unresolvedSectionMatch[1].matchAll(/^-\s*(.+)$/gm)) {
      unresolved.push(bullet[1].trim());
    }
  }

  return {
    state: scopeRaw,
    reason,
    edition: editionRaw === 'none recorded' ? undefined : editionRaw,
    sourceHash: sourceHashRaw === 'none recorded' ? undefined : sourceHashRaw,
    additionalSources: [...body.matchAll(ADDITIONAL_SOURCE_LINE_RE)].map((m) => ({
      sourcePath: m[2].trim(),
      sourceHash: m[1],
    })),
    ...(engineRaw !== undefined ? { engineRevision: Number(engineRaw) } : {}),
    skillsTreeHash: skillsHashRaw,
    citedSlices,
    unresolved,
    blockMalformed: false,
  };
}

export interface ChunkProvenanceEntry {
  slug: string;
  status: string;
  state: typeof SCOPE_FULL | typeof SCOPE_CODE_ONLY | typeof PROVENANCE_UNKNOWN;
  reason?: ScopeReason;
  edition?: string;
  skillsTreeHash?: string;
  engineRevision?: number;
  citedSliceCount: number;
  unresolvedCount: number;
  blockMalformed: boolean;
}

export interface ChunkProvenanceStatusResult {
  chunks: ChunkProvenanceEntry[];
  counts: { full: number; codeConformanceOnly: number; unknown: number };
  byEdition: Record<string, string[]>;
  bySkillsTreeHash: Record<string, string[]>;
  byEngineRevision: Record<string, string[]>;
  verifiedWithoutProvenance: string[];
  verifiedWithoutSignoff: Array<{ slug: string; problems: string[] }>;
  signoffSharedEdits: Array<{ slug: string; edits: SharedEdit[] }>;
  projectProvenanceState: 'pre-provenance' | 'partial' | 'complete' | 'empty';
}

const SHARED_EDIT_LABEL: Record<SharedEdit['how'], string> = {
  'signed-off': 'signed off with',
  'being-built': 'being built by',
  merged: 'vouched for by the merge of',
  fixed: 'checked by fix',
};

export async function chunkProvenanceStatusCommand(
  options: { project?: string; json?: boolean; quiet?: boolean } = {},
): Promise<ChunkProvenanceStatusResult> {
  const projectDir = projectDirOption(options.project);
  const slugs = await requireChunkSlugs(projectDir);

  const chunks: ChunkProvenanceEntry[] = [];
  const byEdition: Record<string, string[]> = {};
  const bySkillsTreeHash: Record<string, string[]> = {};
  const byEngineRevision: Record<string, string[]> = {};
  const verifiedWithoutProvenance: string[] = [];
  const verifiedWithoutSignoff: Array<{ slug: string; problems: string[] }> = [];
  const signoffSharedEdits: Array<{ slug: string; edits: SharedEdit[] }> = [];
  const signoffs = await assessSignoffs(projectDir);
  const counts = { full: 0, codeConformanceOnly: 0, unknown: 0 };

  for (const slug of slugs) {
    const chunkText = await readChunkMdIfExists(projectDir, slug);
    if (chunkText === undefined) continue;

    const status = readStatus(chunkText) ?? 'unknown';

    const parsed = parseVerifiedAgainst(chunkText);

    if (parsed.state === SCOPE_FULL) counts.full++;
    else if (parsed.state === SCOPE_CODE_ONLY) counts.codeConformanceOnly++;
    else counts.unknown++;

    const editionKey = normalizeEdition(parsed.edition);
    (byEdition[editionKey] ??= []).push(slug);
    if (parsed.skillsTreeHash) (bySkillsTreeHash[parsed.skillsTreeHash] ??= []).push(slug);
    if (parsed.state !== PROVENANCE_UNKNOWN) (byEngineRevision[engineKey(parsed)] ??= []).push(slug);

    if (status.startsWith('verified') && parsed.state === PROVENANCE_UNKNOWN) {
      verifiedWithoutProvenance.push(slug);
    }

    const signoff = signoffs.get(slug);
    if (signoff?.problems.length) verifiedWithoutSignoff.push({ slug, problems: signoff.problems });
    if (signoff?.sharedEdits.length) signoffSharedEdits.push({ slug, edits: signoff.sharedEdits });

    chunks.push({
      slug,
      status,
      state: parsed.state,
      reason: parsed.reason,
      edition: parsed.edition,
      skillsTreeHash: parsed.skillsTreeHash,
      engineRevision: parsed.engineRevision,
      citedSliceCount: parsed.citedSlices.length,
      unresolvedCount: parsed.unresolved.length,
      blockMalformed: parsed.blockMalformed,
    });
  }

  const withBlocks = counts.full + counts.codeConformanceOnly;
  const projectProvenanceState: ChunkProvenanceStatusResult['projectProvenanceState'] =
    chunks.length === 0
      ? 'empty'
      : withBlocks === 0
        ? 'pre-provenance'
        : verifiedWithoutProvenance.length > 0
          ? 'partial'
          : 'complete';

  const result: ChunkProvenanceStatusResult = {
    chunks,
    counts,
    byEdition,
    bySkillsTreeHash,
    byEngineRevision,
    verifiedWithoutProvenance,
    verifiedWithoutSignoff,
    signoffSharedEdits,
    projectProvenanceState,
  };

  if (options.quiet) return result;

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  for (const c of chunks) {
    const label = c.blockMalformed ? `${c.state} (block malformed)` : c.state;
    const reasonSuffix = c.reason ? `, ${c.reason}` : '';
    console.log(`${c.slug} — ${c.status} — ${label}${reasonSuffix}`);
  }
  console.log('');
  console.log(
    `full: ${counts.full}  code-conformance-only: ${counts.codeConformanceOnly}  unknown: ${counts.unknown}`,
  );

  const editionKeys = Object.keys(byEdition);
  const skillsHashKeys = Object.keys(bySkillsTreeHash);
  const engineKeys = Object.keys(byEngineRevision);
  if (editionKeys.length > 1 || skillsHashKeys.length > 1 || engineKeys.length > 1) {
    console.log('');
    console.log(styleText('yellow', 'Drift:'));
    if (editionKeys.length > 1) {
      for (const key of editionKeys) {
        console.log(`  edition ${key}: ${byEdition[key].join(', ')}`);
      }
    }
    if (skillsHashKeys.length > 1) {
      for (const key of skillsHashKeys) {
        console.log(`  skills-tree hash ${key}: ${bySkillsTreeHash[key].join(', ')}`);
      }
    }
    if (engineKeys.length > 1) {
      for (const key of engineKeys) {
        console.log(engineDriftLine(key, byEngineRevision[key]));
      }
    }
  }

  if (verifiedWithoutProvenance.length) {
    console.log('');
    // Severity follows the project's state: painting every chunk of a pre-provenance project red trains readers to miss the partial case.
    if (projectProvenanceState === 'pre-provenance') {
      console.log(
        styleText('yellow',
          `NO RECORDED PROVENANCE YET — this project's verifications predate provenance ` +
            `recording, so all ${verifiedWithoutProvenance.length} verified chunk(s) lack a ` +
            `"${VERIFIED_AGAINST_HEADING}" block. This is expected for a project built before ` +
            `this phase, not a fault. Run \`npx --no-install boardsmith-pipeline chunk-check <slug>\` per chunk to record ` +
            `provenance from here on.`,
        ),
      );
    } else {
      console.log(
        styleText('red',
          `VERIFIED WITHOUT PROVENANCE — this project DOES record provenance elsewhere, yet ` +
            `these chunks' Status claims verification with no valid ` +
            `"${VERIFIED_AGAINST_HEADING}" block behind it. That is the signature of a skipped ` +
            `\`chunk-check\` at close. Run \`npx --no-install boardsmith-pipeline chunk-check <slug>\` on each:`,
        ),
      );
    }
    for (const slug of verifiedWithoutProvenance) {
      console.log(`  • ${slug}`);
    }
  }

  if (verifiedWithoutSignoff.length) {
    console.log('');
    console.log(
      styleText('red',
        `VERIFIED WITHOUT SIGN-OFF: these chunks' Status claims verification that no valid ` +
          `designer sign-off backs. Where another chunk's commit made the edit that voided it, that ` +
          `chunk names the file and signs off again. For a fix outside a chunk, run \`npx --no-install boardsmith-pipeline fix-signoff\`. ` +
          `Otherwise, reopen the chunk and have the ` +
          `designer sign it off with \`npx --no-install boardsmith-pipeline chunk-signoff <slug>\`:`,
      ),
    );
    for (const { slug, problems } of verifiedWithoutSignoff) {
      console.log(`  • ${slug}`);
      for (const p of problems) console.log(`      ${p}`);
    }
  }

  if (signoffSharedEdits.length) {
    console.log('');
    console.log(
      `Shared files edited since sign-off (for information; each sign-off still stands, because ` +
        `a checked fix covers it, the chunk named signed off the edit or is building it, or the merge named vouched for it):`,
    );
    for (const { slug, edits } of signoffSharedEdits) {
      const described = edits.map((e) =>
        `${e.path} (${SHARED_EDIT_LABEL[e.how]} ${e.coveredBy})`,
      );
      console.log(`  • ${slug}: ${described.join(', ')}`);
    }
  }

  return result;
}
