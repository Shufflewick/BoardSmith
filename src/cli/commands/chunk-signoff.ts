import { codeHash } from '../lib/hash.js';
import { isSameOrInside } from '../lib/path-inside.js';
import { promises as fs } from 'node:fs';
import { posix, resolve } from 'node:path';
import { styleText } from 'node:util';
import {
  GATE_TRANSITION_MD,
  SKETCH_MD,
  WAIVERS_MD,
  chunkMdPath,
  chunkSlugs,
  designDir,
  designPath,
  relChunkMdPath,
} from '../lib/project-paths.js';
import { assertBareName } from '../lib/user-name.js';
import { type GateTransition, readGateTransition } from '../lib/gate-transition.js';
import { type MergeSignoff, readMergeSignoffs } from '../lib/merge-signoffs.js';
import {
  extractSection,
  fencedSectionBody,
  findHeadingIndex,
  parseBuildManifest,
  resolveManifestPath,
  stripHtmlComments,
} from './build-manifest.js';
import { atomicWriteFile } from '../lib/atomic-write-file.js';
import { withLedgerLock } from '../lib/ledger-lock.js';
import { checkConstraints } from './constraint-check.js';
import { verifiedProblem } from '../lib/verify-result.js';
import { escapeRegExp } from '../../utils/regexp.js';
import { gitNames, gitOutput as git, gitSucceeds } from '../lib/git-output.js';
import { type ChunkCommit, blobAtCommit, commitName } from '../lib/chunk-commits.js';
import { readIfExists } from '../lib/read-if-exists.js';
import { bodyField } from '../lib/ledger-entries.js';
import { projectDirOption } from '../lib/user-path.js';

// Status: verified is derived from a recorded sign-off, and recordSignoff is its only writer, so a hand-typed status is refused (#291).

export const SIGNOFF_HEADING = '## Sign-off';
export const SIGNOFF_BEGIN = '<!-- boardsmith:signoff:begin -->';
export const SIGNOFF_END = '<!-- boardsmith:signoff:end -->';
const SIGNOFF_EMPTY = '_Not yet signed off._';

export const VERIFIED = 'verified';
const VERIFIED_WAIVED = 'verified (user-waived)';

type SignoffBasis =
  | { basis: 'designer'; by: string; when: string; observed: number[] }
  | { basis: 'waiver'; waiver: string; by: string; when: string }
  | { basis: 'automated'; when: string; evidence: string }
  | { basis: 'transition'; by: string; when: string; status: string };

type CodeFiles = Record<string, string>;

export type SignoffRecord = SignoffBasis & { code: CodeFiles };

interface ParsedSignoff {
  state: 'absent' | 'empty' | 'reopened' | 'malformed' | 'recorded';
  record?: SignoffRecord;
  reopened?: { when: string; reason: string };
}

interface Waiver {
  id: string;
  grantedBy: string;
  granted: string;
  chunks: string[];
  expires: string;
}

// Matched as whole words, so a person whose name merely contains one (Botham) is not refused.
const RUN_IDENTITIES = new Set([
  'orchestrator',
  'run',
  'agent',
  'subagent',
  'claude',
  'assistant',
  'bot',
  'ai',
  'llm',
  'model',
  'automated',
  'automation',
  'machine',
  'system',
]);

export function designerNameProblem(by: string, flag: string): string | undefined {
  const name = by.trim();
  if (!name) {
    return `${flag} is empty. Pass the designer's own name: the person who answered.`;
  }
  const words = name.toLowerCase().split(/[^a-z0-9]+/);
  if (!words.some((w) => RUN_IDENTITIES.has(w))) return undefined;
  return (
    `${flag} "${name}" names the run, not the designer. Only the designer signs off a playtest ` +
    `or grants a waiver. If no designer is here, leave the chunk parked at its gate and ask them.`
  );
}

export function readStatus(chunkText: string): string | undefined {
  return /^Status:[ \t]*(.*)$/m.exec(chunkText)?.[1].trim();
}

function countChecklistItems(chunkText: string): number {
  const body = stripHtmlComments(extractSection(chunkText, '## Verified Checklist') ?? '');
  return body.split('\n').filter((line) => /^- \[[ xX]\]\s*\S/.test(line.trim())).length;
}

const UI_VALUES = ['none', 'touches', 'major'];
const MILESTONE_VALUES = ['none', 'core-loop', 'mid-build', 'scoring', 'animation', 'final-acceptance'] as const;
export type Milestone = (typeof MILESTONE_VALUES)[number];

function readUi(chunkText: string, slug: string): string {
  const body = stripHtmlComments(extractSection(chunkText, '## ui:') ?? '');
  const ui = body.trim().split('\n')[0].trim();
  if (UI_VALUES.includes(ui)) return ui;
  throw new Error(
    `${relChunkMdPath(slug)}'s "## ui:" section does not read none, touches, or major, so it is ` +
      `not known whether this chunk needs a designer playtest. Fix that section, then retry.`,
  );
}

async function readSketch(projectDir: string): Promise<string> {
  const text = await readIfExists(designPath(projectDir, SKETCH_MD), (p) => fs.readFile(p, 'utf-8'));
  if (text === undefined) {
    throw new Error(
      `No ${SKETCH_MD} in this project's design/ folder. Run this from the game project, or ` +
        `pass --project <dir>.`,
    );
  }
  return text;
}

function sketchEntryRange(sketch: string, slug: string): { start: number; end: number } | undefined {
  const start = findHeadingIndex(sketch, `### ${slug}`);
  if (start === -1) return undefined;
  const lineEnd = sketch.indexOf('\n', start);
  const bodyStart = lineEnd === -1 ? sketch.length : lineEnd + 1;
  const next = /^#{2,3} /m.exec(sketch.slice(bodyStart));
  return { start, end: next ? bodyStart + next.index : sketch.length };
}

function readMilestone(sketch: string, slug: string): string {
  const range = sketchEntryRange(sketch, slug);
  const entry = range ? sketch.slice(range.start, range.end) : '';
  const milestone = bodyField(entry, 'Milestone') ?? '';
  if ((MILESTONE_VALUES as readonly string[]).includes(milestone)) return milestone;
  throw new Error(
    `${SKETCH_MD} has no "### ${slug}" entry with a "- Milestone:" line reading ` +
      `${MILESTONE_VALUES.join(', ')}, so it is not known whether ${slug} needs a designer ` +
      `playtest. Fix that entry, then retry.`,
  );
}

// Throws rather than guess: a guess here is how a UI chunk gets an automated sign-off.
async function needsDesignerPlaytest(projectDir: string, slug: string, chunkText: string): Promise<boolean> {
  const ui = readUi(chunkText, slug);
  const milestone = readMilestone(await readSketch(projectDir), slug);
  return milestone !== 'none' && ui !== 'none';
}

const MISSING = 'missing';
const OUTSIDE_PROJECT = 'outside-project';

// design/ is left out: close writes the ledgers after the sign-off, and none of it is the code the designer played.
export async function chunkCodeFiles(projectDir: string, chunkText: string): Promise<CodeFiles> {
  const design = designDir(projectDir);
  const files: CodeFiles = {};
  const paths = [...new Set(parseBuildManifest(chunkText).entries.map((e) => posix.normalize(e.path)))].sort();
  for (const path of paths) {
    const abs = resolveManifestPath(projectDir, path);
    if (abs === 'escapes') {
      files[path] = OUTSIDE_PROJECT;
      continue;
    }
    if (isSameOrInside(design, abs)) continue;
    const content = await readIfExists(abs, (file) => fs.readFile(file));
    files[path] = content ? codeHash(content) : MISSING;
  }
  return files;
}

const BASIS_FIELDS = {
  designer: ['By', 'When', 'Observed'],
  waiver: ['Waiver', 'By', 'When'],
  automated: ['When', 'Evidence'],
  transition: ['By', 'When', 'Status'],
} as const;

function fieldValues(record: SignoffBasis): Record<string, string> {
  switch (record.basis) {
    case 'designer':
      return { By: record.by, When: record.when, Observed: record.observed.join(', ') };
    case 'waiver':
      return { Waiver: record.waiver, By: record.by, When: record.when };
    case 'automated':
      return { When: record.when, Evidence: record.evidence };
    case 'transition':
      return { By: record.by, When: record.when, Status: record.status };
  }
}

function renderCode(code: CodeFiles): string[] {
  const paths = Object.keys(code).sort();
  return paths.length ? paths.map((p) => `Code: ${p} ${code[p]}`) : ['Code: none'];
}

export function renderSignoff(record: SignoffRecord): string {
  const values = fieldValues(record);
  const lines = [
    `Basis: ${record.basis}`,
    ...BASIS_FIELDS[record.basis].map((f) => `${f}: ${values[f]}`),
    ...renderCode(record.code),
  ];
  return `\n${lines.join('\n')}\n`;
}

function renderReopened(when: string, reason: string): string {
  return `\nReopened: ${when}\nReason: ${reason}\n`;
}

function renderSignoffSection(body: string): string {
  return `${SIGNOFF_HEADING}

<!-- MACHINE-OWNED. Written by \`npx --no-install boardsmith-pipeline chunk-signoff <slug>\` and \`npx --no-install boardsmith-pipeline chunk-reopen
     <slug>\` and by nothing else. The Status line above is derived from this block;
     \`npx --no-install boardsmith-pipeline chunk-check\` refuses a verified Status that this block does not back. -->

${SIGNOFF_BEGIN}${body}${SIGNOFF_END}
`;
}

function parseObserved(raw: string): number[] | undefined {
  const observed = raw.split(',').map((n) => Number(n.trim()));
  return observed.every((n) => Number.isInteger(n)) ? observed : undefined;
}

function buildBasis(basis: keyof typeof BASIS_FIELDS, f: Record<string, string>): SignoffBasis | undefined {
  if (basis === 'waiver') return { basis, waiver: f.Waiver, by: f.By, when: f.When };
  if (basis === 'automated') return { basis, when: f.When, evidence: f.Evidence };
  if (basis === 'transition') return { basis, by: f.By, when: f.When, status: f.Status };
  const observed = parseObserved(f.Observed);
  return observed ? { basis, by: f.By, when: f.When, observed } : undefined;
}

function readCode(body: string): CodeFiles | undefined {
  const values = [...body.matchAll(/^Code:[ \t]*(.*)$/gm)].map((m) => m[1].trim());
  if (values.length === 1 && values[0] === 'none') return {};
  if (values.length === 0) return undefined;
  const code: CodeFiles = {};
  for (const value of values) {
    const match = /^(.+)[ \t]+(\S+)$/.exec(value);
    if (!match) return undefined;
    code[posix.normalize(match[1])] = match[2];
  }
  return code;
}

function signoffBody(chunkText: string): ReturnType<typeof fencedSectionBody> {
  return fencedSectionBody(chunkText, SIGNOFF_HEADING, SIGNOFF_BEGIN, SIGNOFF_END);
}

function readFields(body: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const match of body.matchAll(/^([A-Za-z]+):[ \t]*(.*)$/gm)) {
    if (match[2].trim()) fields[match[1]] = match[2].trim();
  }
  return fields;
}

function basisFromFields(fields: Record<string, string>): SignoffBasis | undefined {
  const basis = fields.Basis ?? '';
  if (!(basis in BASIS_FIELDS)) return undefined;
  const key = basis as keyof typeof BASIS_FIELDS;
  return BASIS_FIELDS[key].every((f) => fields[f]) ? buildBasis(key, fields) : undefined;
}

function readRecordedSignoff(body: string, fields: Record<string, string>): ParsedSignoff {
  const basis = basisFromFields(fields);
  const code = readCode(body);
  if (!basis || code === undefined) return { state: 'malformed' };
  return { state: 'recorded', record: { ...basis, code } };
}

export function parseSignoff(chunkText: string): ParsedSignoff {
  const at = signoffBody(chunkText);
  if (at === 'absent') return { state: 'absent' };
  if (at === 'unfenced') return { state: 'malformed' };
  const body = chunkText.slice(at.start, at.end).trim();
  if (body === SIGNOFF_EMPTY) return { state: 'empty' };
  const fields = readFields(body);
  if (fields.Reopened) {
    return { state: 'reopened', reopened: { when: fields.Reopened, reason: fields.Reason ?? '' } };
  }
  return readRecordedSignoff(body, fields);
}

function derivedStatus(record: SignoffBasis): string {
  if (record.basis === 'transition') return record.status;
  return record.basis === 'waiver' ? VERIFIED_WAIVED : VERIFIED;
}

const WAIVERS_HEADER = `# Waivers

<!-- MACHINE-OWNED. Written by \`npx --no-install boardsmith-pipeline chunk-waiver\` and by nothing else. Each waiver is
     the designer's own decision to skip playtesting the chunks it names, until it expires. It
     covers exactly those chunks: \`npx --no-install boardsmith-pipeline chunk-signoff --waiver\` refuses it for any other
     chunk, and a decision about one chunk is never a precedent for the next. A rules question
     cannot be waived at all. -->
`;

function parseWaivers(text: string): Waiver[] {
  const parts = text.split(/^### Waiver (W\d+)[ \t]*$/m);
  const waivers: Waiver[] = [];
  for (let i = 1; i < parts.length; i += 2) {
    const body = parts[i + 1] ?? '';
    const field = (label: string): string => bodyField(body, label) ?? '';
    waivers.push({
      id: parts[i],
      grantedBy: field('Granted by'),
      granted: field('Granted'),
      chunks: splitList(field('Chunks')),
      expires: field('Expires'),
    });
  }
  return waivers;
}

function splitList(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

async function readWaivers(projectDir: string): Promise<Waiver[]> {
  const text = (await readIfExists(designPath(projectDir, WAIVERS_MD), (path) => fs.readFile(path, 'utf-8'))) ?? '';
  return parseWaivers(text);
}

function expiryEnd(expires: string): Date | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expires)) return undefined;
  const end = new Date(`${expires}T23:59:59.999Z`);
  return Number.isNaN(end.getTime()) ? undefined : end;
}

interface SignoffContext {
  slug: string;
  checklistItems: number;
  needsDesigner: boolean | Error;
  waivers: Waiver[];
  transition: GateTransition | undefined;
}

function designerProblems(record: { by: string; observed: number[] }, ctx: SignoffContext): string[] {
  const problems: string[] = [];
  const nameProblem = designerNameProblem(record.by, 'The sign-off By');
  if (nameProblem) problems.push(nameProblem);
  if (ctx.checklistItems === 0) {
    problems.push(
      `${ctx.slug}'s Verified Checklist has no items. Write one line per playtest script item ` +
        `before the designer signs off.`,
    );
  }
  for (let item = 1; item <= ctx.checklistItems; item++) {
    if (record.observed.includes(item)) continue;
    problems.push(
      `Verified Checklist item ${item} has no observation recorded. The designer must confirm ` +
        `every item, or the chunk goes to revise.`,
    );
  }
  for (const item of record.observed.filter((n) => n < 1 || n > ctx.checklistItems)) {
    problems.push(
      `Observed item ${item} is not on ${ctx.slug}'s Verified Checklist (items 1 to ${ctx.checklistItems}).`,
    );
  }
  return problems;
}

function waiverTimeProblems(waiver: Waiver, when: Date, slug: string): string[] {
  const problems: string[] = [];
  const end = expiryEnd(waiver.expires);
  if (!end) {
    problems.push(`Waiver ${waiver.id} has no valid Expires date (YYYY-MM-DD).`);
  } else if (when.getTime() > end.getTime()) {
    problems.push(
      `Waiver ${waiver.id} expired on ${waiver.expires}, before this sign-off. Ask the designer ` +
        `to play ${slug}, or to grant a fresh waiver.`,
    );
  }
  const granted = new Date(waiver.granted);
  if (Number.isNaN(granted.getTime()) || when.getTime() < granted.getTime()) {
    problems.push(`This sign-off is dated before waiver ${waiver.id} was granted.`);
  }
  return problems;
}

function waiverProblems(record: { waiver: string; by: string; when: string }, ctx: SignoffContext): string[] {
  const waiver = ctx.waivers.find((w) => w.id === record.waiver);
  if (!waiver) {
    return [
      `Waiver ${record.waiver} is not in design/${WAIVERS_MD}. Only a waiver the designer ` +
        `granted with \`npx --no-install boardsmith-pipeline chunk-waiver\` can be cited.`,
    ];
  }
  const problems: string[] = [];
  if (!waiver.chunks.includes(ctx.slug)) {
    problems.push(
      `Waiver ${waiver.id} does not name ${ctx.slug} (it names ${waiver.chunks.join(', ') || 'no chunk'}). ` +
        `A waiver covers only the chunks it names. Ask the designer to play ${ctx.slug}, or to ` +
        `grant a waiver that names it.`,
    );
  }
  if (waiver.grantedBy !== record.by) {
    problems.push(
      `The sign-off says By "${record.by}" but waiver ${waiver.id} was granted by "${waiver.grantedBy}".`,
    );
  }
  return [...problems, ...waiverTimeProblems(waiver, new Date(record.when), ctx.slug)];
}

function automatedProblems(ctx: SignoffContext): string[] {
  if (ctx.needsDesigner instanceof Error) return [ctx.needsDesigner.message];
  if (!ctx.needsDesigner) return [];
  return [
    `${ctx.slug} needs a designer playtest (it is a milestone chunk with visible UI), so an ` +
      `automated pass cannot sign it off. The designer plays it, or grants a waiver naming it.`,
  ];
}

function transitionProblems(record: { by: string; when: string; status: string }, ctx: SignoffContext): string[] {
  if (!ctx.transition) {
    return [
      `${ctx.slug}'s sign-off cites the gate transition, but design/${GATE_TRANSITION_MD} does not ` +
        `exist. Only \`npx --no-install boardsmith-pipeline chunk-gate-transition\` writes a transition sign-off.`,
    ];
  }
  const entry = ctx.transition.signoffs.find((s) => s.slug === ctx.slug);
  if (!entry) {
    return [
      `The gate transition (design/${GATE_TRANSITION_MD}) does not name ${ctx.slug}. It covers only ` +
        `the chunks verified before the gates when it was recorded; a chunk verified since is ` +
        `signed off with \`npx --no-install boardsmith-pipeline chunk-signoff ${ctx.slug}\` and one of ${SIGNOFF_BASES}.`,
    ];
  }
  const recorded = { By: ctx.transition.by, When: ctx.transition.recorded, Status: entry.status };
  const given = { By: record.by, When: record.when, Status: record.status };
  const problems = (Object.keys(recorded) as Array<keyof typeof recorded>)
    .filter((k) => recorded[k] !== given[k])
    .map(
      (k) =>
        `The sign-off says ${k} "${given[k]}" but design/${GATE_TRANSITION_MD} records ` +
        `"${recorded[k]}" for ${ctx.slug}.`,
    );
  if (![VERIFIED, VERIFIED_WAIVED].includes(record.status)) {
    problems.push(`A transition sign-off keeps a verified Status; "${record.status}" is not one.`);
  }
  return problems;
}

function signoffProblems(record: SignoffBasis, ctx: SignoffContext): string[] {
  const whenProblems = Number.isNaN(new Date(record.when).getTime())
    ? [`The sign-off's When "${record.when}" is not a date and time.`]
    : [];
  switch (record.basis) {
    case 'designer':
      return [...whenProblems, ...designerProblems(record, ctx)];
    case 'waiver':
      return [...whenProblems, ...waiverProblems(record, ctx)];
    case 'automated':
      return [...whenProblems, ...automatedProblems(ctx)];
    case 'transition':
      return [...whenProblems, ...transitionProblems(record, ctx)];
  }
}

async function loadContext(projectDir: string, slug: string, chunkText: string): Promise<SignoffContext> {
  const needsDesigner = await needsDesignerPlaytest(projectDir, slug, chunkText).catch(
    (err: unknown) => (err instanceof Error ? err : new Error(String(err))),
  );
  return {
    slug,
    checklistItems: countChecklistItems(chunkText),
    needsDesigner,
    waivers: await readWaivers(projectDir),
    transition: await readGateTransition(projectDir),
  };
}

interface ChunkState {
  slug: string;
  text: string;
  status: string;
  parsed: ParsedSignoff;
  code: CodeFiles;
}

export interface SharedEdit {
  path: string;
  coveredBy: string;
  how: 'signed-off' | 'being-built' | 'merged' | 'fixed';
}

interface SignoffAssessment {
  problems: string[];
  sharedEdits: SharedEdit[];
}

const BEING_BUILT = new Set(['approved', 'built']);

async function readProjectState(dir: string): Promise<ProjectState> {
  return { chunks: await readChunkStates(dir), merges: await readMergeSignoffs(dir) };
}

async function readChunkStates(dir: string): Promise<ChunkState[]> {
  const states: ChunkState[] = [];
  for (const slug of await chunkSlugs(dir)) {
    const text = await readIfExists(chunkMdPath(dir, slug), (path) => fs.readFile(path, 'utf-8'));
    if (text === undefined) continue;
    states.push({
      slug,
      text,
      status: readStatus(text) ?? '',
      parsed: parseSignoff(text),
      code: await chunkCodeFiles(dir, text),
    });
  }
  return states;
}

interface ProjectState {
  chunks: ChunkState[];
  merges: MergeSignoff[];
}

function coverFor(path: string, now: string, self: ChunkState, signedAt: number, project: ProjectState): SharedEdit | undefined {
  const others = project.chunks.filter((c) => c.slug !== self.slug);
  const signed = others.find((c) => {
    const record = c.status.startsWith(VERIFIED) ? c.parsed.record : undefined;
    return record !== undefined && new Date(record.when).getTime() > signedAt && record.code[path] === now;
  });
  if (signed) return { path, coveredBy: signed.slug, how: 'signed-off' };
  const evidence = project.merges.find(
    (m) => m.path === posix.normalize(path) && m.content === now && new Date(m.when).getTime() > signedAt &&
      ('merge' in m || m.chunks.includes(self.slug)),
  );
  if (evidence) {
    return 'fix' in evidence
      ? { path, coveredBy: evidence.fix, how: 'fixed' }
      : { path, coveredBy: evidence.chunks.join(', '), how: 'merged' };
  }
  const building = others.find((c) => BEING_BUILT.has(c.status) && path in c.code);
  return building ? { path, coveredBy: building.slug, how: 'being-built' } : undefined;
}

function listFiles(paths: string[]): string {
  return paths.join(', ');
}

function signedFileEdits(
  self: ChunkState,
  record: SignoffRecord,
  project: ProjectState,
): { sharedEdits: SharedEdit[]; unaccounted: string[] } {
  const signedAt = new Date(record.when).getTime();
  const sharedEdits: SharedEdit[] = [];
  const unaccounted: string[] = [];
  for (const path of Object.keys(record.code).filter((p) => p in self.code && self.code[p] !== record.code[p])) {
    const cover = coverFor(path, self.code[path], self, signedAt, project);
    if (cover) sharedEdits.push(cover);
    else unaccounted.push(path);
  }
  return { sharedEdits, unaccounted };
}

interface UnaccountedEdit {
  path: string;
  signed: string;
}

function* unaccountedFiles(project: ProjectState) {
  for (const chunk of project.chunks) {
    const record = chunk.parsed.record;
    if (!chunk.status.startsWith(VERIFIED) || !record) continue;
    for (const path of signedFileEdits(chunk, record, project).unaccounted) {
      yield { chunk, record, path };
    }
  }
}

export async function unaccountedEdits(projectDir: string): Promise<Map<string, UnaccountedEdit[]>> {
  const project = await readProjectState(resolve(projectDir));
  const result = new Map<string, UnaccountedEdit[]>();
  for (const { chunk, record, path } of unaccountedFiles(project)) {
    const edits = result.get(chunk.slug) ?? [];
    edits.push({ path, signed: record.code[path] });
    result.set(chunk.slug, edits);
  }
  return result;
}

async function fixBaseHash(dir: string, path: string, base: string, fix: string): Promise<string> {
  const log = await git(dir, ['--literal-pathspecs', 'log', '--full-history', '--format=%H%x09%s', `${base}..${fix}`, '--', path]);
  for (const line of log.split('\n')) {
    const [hash, label = ''] = line.split('\t');
    const slug = /^chunk-([^/]+)\//.exec(label)?.[1];
    if (slug) {
      throw new Error(`${commitName({ hash, label })} changed ${path}. Sign off the editing chunk with \`npx --no-install boardsmith-pipeline chunk-signoff ${slug}\`.`);
    }
  }
  const before = await blobAtCommit(dir, base, path);
  if (before !== undefined) return codeHash(before);
  if ((await gitNames(dir, ['--literal-pathspecs', 'ls-tree', '--name-only', base, '--', path])).length > 0) {
    throw new Error(`Cannot read ${path} at ${base}, though git lists it there. Run \`git fsck\` to find what the repository has lost, or \`git fetch\` in a partial clone.`);
  }
  return MISSING;
}

// Where the fix moved each file it renamed.
async function movedFiles(dir: string, base: string, fix: string): Promise<Map<string, string>> {
  const names = await gitNames(dir, ['diff', '--relative', '--name-status', '--find-renames', '--diff-filter=R', base, fix, '--']);
  return new Map(names.flatMap((name, i) => (i % 3 === 1 ? [[name, names[i + 1]!] as const] : [])));
}

export async function planFixSignoffs(dir: string, changed: Set<string>, base: string, fix: string): Promise<MergeSignoff[]> {
  const project = await readProjectState(dir);
  const files = new Map<string, { original: string; entry: MergeSignoff }>();
  const affected = new Set<ChunkState>();
  const when = new Date().toISOString();
  const moved = await movedFiles(dir, base, fix);
  for (const { chunk, record, path } of unaccountedFiles(project)) {
    if (!changed.has(path)) continue;
    const content = chunk.code[path];
    const to = moved.get(path);
    if (to !== undefined && !project.chunks.some(({ code }) => to in code)) {
      throw new Error(`The fix moved ${path} to ${to}, which no chunk's Build Manifest names, so no sign-off would cover it there. Reopen ${chunk.slug} with \`npx --no-install boardsmith-pipeline chunk-reopen ${chunk.slug} --reason "<why>"\` and name ${to} in its "## Build Manifest".`);
    }
    const file = files.get(path) ?? {
      original: await fixBaseHash(dir, path, base, fix),
      entry: { path, content, chunks: [], fix, when },
    };
    const { original } = file;
    if (record.code[path] !== original && !coverFor(path, original, chunk, Date.parse(record.when), project)) {
      throw new Error(`${path} had an unverified edit before the fix. Pass --base at the last signed version or reopen ${chunk.slug}.`);
    }
    file.entry.chunks.push(chunk.slug);
    files.set(path, file);
    affected.add(chunk);
  }
  const entries = [...files.values()].map((file) => file.entry);
  project.merges.push(...entries);
  for (const chunk of affected) {
    const { problems } = await assessChunk(dir, chunk, project);
    if (problems.length) throw new Error(problems.join('\n'));
  }
  return entries;
}

async function lastChunkEdit(dir: string, path: string): Promise<{ slug: string; commit: ChunkCommit } | undefined> {
  if (resolveManifestPath(dir, path) === 'escapes' || !(await gitSucceeds(dir, ['rev-parse', '--verify', 'HEAD^{commit}']))) {
    return undefined;
  }
  if ((await git(dir, ['--literal-pathspecs', 'status', '--porcelain', '--', path])).trim() !== '') return undefined;
  const [hash, label = ''] = (await git(dir, ['--literal-pathspecs', 'log', '-1', '--format=%H%x09%s', '--', path])).trim().split('\t');
  const slug = /^chunk-([^/]+)\//.exec(label)?.[1];
  return slug ? { slug, commit: { hash, label } } : undefined;
}

async function editingChunk(dir: string, path: string, self: ChunkState, project: ProjectState): Promise<{ chunk: ChunkState; commit: ChunkCommit } | undefined> {
  const edit = await lastChunkEdit(dir, path);
  const chunk = project.chunks.find((c) => c.slug === edit?.slug && c.slug !== self.slug);
  return chunk && edit ? { chunk, commit: edit.commit } : undefined;
}

const manifestRow = (path: string) => `| \`${path}\` | written |`;

function editorRemedy(path: string, editor: { chunk: ChunkState; commit: ChunkCommit }): string {
  const { slug, status, code } = editor.chunk;
  const name =
    path in code
      ? `${relChunkMdPath(slug)}'s Build Manifest names ${path}, but no sign-off of ${slug} saw the edit. `
      : `${relChunkMdPath(slug)}'s Build Manifest does not name ${path}: add the row "${manifestRow(path)}" to its "## Build Manifest". `;
  const reopen = status.startsWith(VERIFIED) ? `Reopen ${slug} with \`npx --no-install boardsmith-pipeline chunk-reopen ${slug} --reason "<why>"\`, then s` : 'S';
  return (
    `${commitName(editor.commit)} made that edit. ${name}${reopen}ign ${slug} off with ` +
    `\`npx --no-install boardsmith-pipeline chunk-signoff ${slug}\` and one of ${SIGNOFF_BASES}: that sign-off accounts for the edit, and this one stands.`
  );
}

async function codeAssessment(dir: string, self: ChunkState, record: SignoffRecord, project: ProjectState, resign: string): Promise<SignoffAssessment> {
  const rel = relChunkMdPath(self.slug);
  const problems: string[] = [];
  const signedPaths = Object.keys(record.code);
  const added = Object.keys(self.code).filter((p) => !(p in record.code));
  const removed = signedPaths.filter((p) => !(p in self.code));
  if (added.length || removed.length) {
    const changes = [
      ...(added.length ? [`added ${listFiles(added)}`] : []),
      ...(removed.length ? [`removed ${listFiles(removed)}`] : []),
    ];
    problems.push(
      `${rel}'s sign-off (${record.when}) was for a different chunk: its Build Manifest has since ` +
        `${changes.join(' and ')}. A sign-off applies only to the chunk as it was signed. ${resign}`,
    );
  }

  const { sharedEdits, unaccounted } = signedFileEdits(self, record, project);
  const unattributed: string[] = [];
  for (const path of unaccounted) {
    const editor = await editingChunk(dir, path, self, project);
    if (!editor) {
      unattributed.push(path);
      continue;
    }
    problems.push(
      `${rel}'s sign-off (${record.when}) is void: ${path} changed after it, and nothing accounts ` +
        `for that change. ${editorRemedy(path, editor)} Only if ${self.slug}'s own code was reworked: ${resign}`,
    );
  }
  if (unattributed.length) {
    problems.push(
      `${rel}'s sign-off (${record.when}) was for different code: ${listFiles(unattributed)} ` +
        `changed after it, and no later sign-off, merge or checked fix covers that change. No chunk being built ` +
        `names the file. For a fix outside a chunk, run \`npx --no-install boardsmith-pipeline fix-signoff --base <before-fix>\`. For chunk work, reopen ${self.slug}. ${resign}`,
    );
  }
  return { problems, sharedEdits };
}

function transitionHint(transitioned: boolean): string {
  if (transitioned) return '';
  return (
    ` If this chunk was verified before BoardSmith recorded sign-offs, the designer records that ` +
    `once for the whole project with \`npx --no-install boardsmith-pipeline chunk-gate-transition --by "<designer>"\`.`
  );
}

async function assessChunk(dir: string, self: ChunkState, project: ProjectState): Promise<SignoffAssessment> {
  const none: SignoffAssessment = { problems: [], sharedEdits: [] };
  const { slug, status, parsed } = self;
  if (!status.startsWith(VERIFIED)) return none;

  const rel = relChunkMdPath(slug);
  const resign =
    `Set Status back to built, then record the designer's sign-off with ` +
    `\`npx --no-install boardsmith-pipeline chunk-signoff ${slug} --by <designer> --observed <items>\`.`;
  const transitioned = (await readGateTransition(dir)) !== undefined;
  if (parsed.reopened) {
    return {
      ...none,
      problems: [
        `${rel} says "Status: ${status}" but it was reopened on ${parsed.reopened.when} ` +
          `(${parsed.reopened.reason}), which voided its sign-off. Nobody has signed off the ` +
          `reworked chunk. ${resign}`,
      ],
    };
  }
  if (!parsed.record) {
    const damaged = parsed.state === 'malformed' ? ' (its "## Sign-off" block is damaged)' : '';
    const hint = parsed.state === 'absent' ? transitionHint(transitioned) : '';
    return {
      ...none,
      problems: [
        `${rel} says "Status: ${status}" but has no designer sign-off entry${damaged}. A verified ` +
          `status is derived from a sign-off and cannot be set by hand. ${resign}${hint}`,
      ],
    };
  }

  const record = parsed.record;
  const code = await codeAssessment(dir, self, record, project, resign);
  const problems = [...signoffProblems(record, await loadContext(dir, slug, self.text)), ...code.problems];
  const expected = derivedStatus(record);
  if (status !== expected) {
    problems.push(
      `${rel} says "Status: ${status}" but its sign-off (basis: ${record.basis}) derives ` +
        `"${expected}". Status is written only by \`npx --no-install boardsmith-pipeline chunk-signoff\`.`,
    );
  }
  return { problems, sharedEdits: code.sharedEdits };
}

export async function assessSignoffs(projectDir: string): Promise<Map<string, SignoffAssessment>> {
  const dir = resolve(projectDir);
  const project = await readProjectState(dir);
  const result = new Map<string, SignoffAssessment>();
  for (const chunk of project.chunks) result.set(chunk.slug, await assessChunk(dir, chunk, project));
  return result;
}

export async function checkSignoff(projectDir: string, slug: string): Promise<string[]> {
  const dir = resolve(projectDir);
  const project = await readProjectState(dir);
  const self = project.chunks.find((c) => c.slug === slug);
  if (!self) {
    throw new Error(`No chunk found at ${relChunkMdPath(slug)} in ${dir}.\n${SLUG_REMEDY}`);
  }
  return (await assessChunk(dir, self, project)).problems;
}

interface SignoffOptions {
  project?: string;
  by?: string;
  observed?: string;
  waiver?: string;
  automated?: string;
  now?: Date;
}

const SLUG_REMEDY =
  'Pass the slug of a chunk in this project, which is the name of a directory under ' +
  'design/chunks/ holding a CHUNK.md.';

export const SIGNOFF_BASES = '`--by <designer> --observed <items>`, `--waiver <id>` or `--automated <evidence>`';

const ONE_BASIS =
  'Give exactly one of: --by <designer> with --observed <items> (the designer played it), ' +
  '--waiver <id> (the designer waived it), or --automated <evidence> (no designer playtest is ' +
  'due for this chunk).';

function designerRecord(options: SignoffOptions, when: string): SignoffBasis {
  if (options.by === undefined || options.observed === undefined) {
    throw new Error(
      'A designer sign-off needs both --by <designer> and --observed <items>, e.g. ' +
        '--observed 1,2,3 for every Verified Checklist item the designer confirmed.',
    );
  }
  const observed = parseObserved(options.observed);
  if (!observed) {
    throw new Error(`--observed "${options.observed}" is not a list of item numbers like 1,2,3.`);
  }
  const unique = [...new Set(observed)].sort((a, b) => a - b);
  return { basis: 'designer', by: options.by.trim(), when, observed: unique };
}

function automatedRecord(evidence: string, ctx: SignoffContext, when: string): SignoffBasis {
  if (!evidence.trim()) {
    throw new Error('--automated needs the evidence: the test and sim pass that exercised this chunk.');
  }
  if (ctx.needsDesigner instanceof Error) throw ctx.needsDesigner;
  return { basis: 'automated', when, evidence: evidence.trim() };
}

function recordFromOptions(options: SignoffOptions, ctx: SignoffContext, when: string): SignoffBasis {
  const designerGiven = options.by !== undefined || options.observed !== undefined;
  const given = [designerGiven, options.waiver !== undefined, options.automated !== undefined];
  if (given.filter(Boolean).length !== 1) throw new Error(ONE_BASIS);
  if (designerGiven) return designerRecord(options, when);
  if (options.automated !== undefined) return automatedRecord(options.automated, ctx, when);
  const waiver = ctx.waivers.find((w) => w.id === options.waiver);
  return { basis: 'waiver', waiver: options.waiver!, by: waiver?.grantedBy ?? '', when };
}

async function readChunkText(dir: string, slug: string): Promise<string> {
  const text = await readIfExists(chunkMdPath(dir, slug), (p) => fs.readFile(p, 'utf-8'));
  if (text === undefined) throw new Error(`No chunk found at ${relChunkMdPath(slug)} in ${dir}.\n${SLUG_REMEDY}`);
  return text;
}

async function readBuiltChunk(dir: string, slug: string): Promise<string> {
  const rel = relChunkMdPath(slug);
  const chunkText = await readChunkText(dir, slug);
  const status = readStatus(chunkText);
  if (status !== 'built') {
    throw new Error(
      `${rel} is "${status ?? 'missing a Status line'}", not built. A chunk is signed off once ` +
        `its build and test steps (for the final-acceptance chunk, its final-acceptance step) are done ` +
        `and its playtest (or waiver) has happened.`,
    );
  }
  return chunkText;
}

function sketchWithStatus(sketch: string, slug: string, status: string): string {
  const range = sketchEntryRange(sketch, slug);
  const pointer = new RegExp(
    `^- Status \\(derived from chunks/${escapeRegExp(slug)}/CHUNK\\.md\\):.*$`,
    'm',
  );
  const match = range ? pointer.exec(sketch.slice(range.start, range.end)) : null;
  if (!range || !match) {
    throw new Error(
      `${SKETCH_MD}'s "### ${slug}" entry has no "- Status (derived from chunks/${slug}/CHUNK.md):" ` +
        `line, so the derived status cannot follow. Repair that entry, then retry.`,
    );
  }
  const at = range.start + match.index;
  return (
    sketch.slice(0, at) +
    `- Status (derived from chunks/${slug}/CHUNK.md): ${status}` +
    sketch.slice(at + match[0].length)
  );
}

export async function recordSignoff(slug: string, options: SignoffOptions): Promise<SignoffRecord> {
  assertBareName('<slug>', slug, SLUG_REMEDY);
  const dir = projectDirOption(options.project);
  const chunkText = await readBuiltChunk(dir, slug);
  const ctx = await loadContext(dir, slug, chunkText);
  const record: SignoffRecord = {
    ...recordFromOptions(options, ctx, (options.now ?? new Date()).toISOString()),
    code: await chunkCodeFiles(dir, chunkText),
  };

  // Only the ledger and the chunk's review are read here; the measurement tests ran at audit and run again in the full suite (#288).
  const constraints = await checkConstraints(dir, { slug });
  const unverified = await verifiedProblem(dir, slug);
  const problems = [
    ...signoffProblems(record, ctx),
    ...constraints.refusals,
    ...(unverified ? [unverified] : []),
    ...(await unnamedSharedEdits(dir, slug)),
  ];
  if (problems.length) {
    throw new Error(`${slug} was not signed off:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  }

  const status = derivedStatus(record);
  const sketchPath = designPath(dir, SKETCH_MD);
  const updatedSketch = sketchWithStatus(await readSketch(dir), slug, status);
  const updatedChunk = writeSignoffBlock(chunkText, renderSignoff(record), relChunkMdPath(slug)).replace(
    /^Status:.*$/m,
    `Status: ${status}`,
  );
  await atomicWriteFile(chunkMdPath(dir, slug), updatedChunk);
  await atomicWriteFile(sketchPath, updatedSketch);
  return record;
}

async function unnamedSharedEdits(dir: string, slug: string): Promise<string[]> {
  const signedBy = new Map<string, string[]>();
  for (const [other, edits] of await unaccountedEdits(dir)) {
    for (const { path } of edits) signedBy.set(path, [...(signedBy.get(path) ?? []), other]);
  }
  const problems: string[] = [];
  for (const [path, others] of signedBy) {
    const edit = await lastChunkEdit(dir, path);
    if (edit?.slug !== slug) continue;
    problems.push(
      `${commitName(edit.commit)} changed ${path}, which ${others.join(' and ')}'s sign-off names, but ` +
        `${relChunkMdPath(slug)}'s Build Manifest does not, so nothing accounts for the edit and it voids ` +
        `${others.join(' and ')}'s sign-off. Add the row "${manifestRow(path)}" to ${slug}'s "## Build Manifest", ` +
        `commit, run \`boardsmith verify --chunk ${slug}\`, then sign off again.`,
    );
  }
  return problems;
}

function insertSignoffSection(chunkText: string, body: string): string {
  const anchor = findHeadingIndex(chunkText, '## Verified Commit Hash');
  const at = anchor === -1 ? chunkText.length : anchor;
  const before = chunkText.slice(0, at).replace(/\n*$/, '\n\n');
  const after = anchor === -1 ? '' : `\n${chunkText.slice(at)}`;
  return before + renderSignoffSection(body) + after;
}

export function writeSignoffBlock(chunkText: string, body: string, rel: string): string {
  const at = signoffBody(chunkText);
  if (at === 'absent') return insertSignoffSection(chunkText, body);
  if (at === 'unfenced') {
    throw new Error(
      `${rel}'s "${SIGNOFF_HEADING}" section is missing its machine-owned fences ` +
        `(${SIGNOFF_BEGIN} ... ${SIGNOFF_END}). Delete the whole "${SIGNOFF_HEADING}" section, ` +
        `then retry; this command writes it fresh.`,
    );
  }
  return chunkText.slice(0, at.start) + body + chunkText.slice(at.end);
}

interface ReopenOptions {
  project?: string;
  reason: string;
  now?: Date;
}

export async function recordReopen(slug: string, options: ReopenOptions): Promise<void> {
  assertBareName('<slug>', slug, SLUG_REMEDY);
  const dir = projectDirOption(options.project);
  const rel = relChunkMdPath(slug);
  const chunkText = await readChunkText(dir, slug);
  const status = readStatus(chunkText) ?? '';
  if (!status.startsWith(VERIFIED)) {
    throw new Error(
      `${rel} is "${status || 'missing a Status line'}", not verified, so there is no sign-off to ` +
        `reopen. Only a verified chunk is reopened.`,
    );
  }
  const reason = (options.reason ?? '').trim();
  if (!reason) throw new Error('--reason is empty. Record why this chunk goes back for rework.');

  const body = renderReopened((options.now ?? new Date()).toISOString(), reason);
  const updatedSketch = sketchWithStatus(await readSketch(dir), slug, 'built');
  const updatedChunk = writeSignoffBlock(chunkText, body, rel).replace(/^Status:.*$/m, 'Status: built');
  await atomicWriteFile(chunkMdPath(dir, slug), updatedChunk);
  await atomicWriteFile(designPath(dir, SKETCH_MD), updatedSketch);
}

interface WaiverOptions {
  project?: string;
  chunks: string;
  by: string;
  expires: string;
  reason: string;
  now?: Date;
}

function assertWaiverTerms(options: WaiverOptions, now: Date): void {
  const nameProblem = designerNameProblem(options.by ?? '', '--by');
  if (nameProblem) throw new Error(nameProblem);
  const end = expiryEnd(options.expires ?? '');
  if (!end) {
    throw new Error(`--expires "${options.expires}" is not a date. Use YYYY-MM-DD; every waiver ends.`);
  }
  if (end.getTime() < now.getTime()) {
    throw new Error(`--expires ${options.expires} has already passed. A waiver must expire in the future.`);
  }
  if (!(options.reason ?? '').trim()) {
    throw new Error('--reason is empty. Record why the designer waived these chunks.');
  }
}

function waiverChunks(raw: string, sketch: string): string[] {
  const chunks = splitList(raw ?? '');
  if (!chunks.length) throw new Error('--chunks is empty. Name each chunk the waiver covers.');
  for (const slug of chunks) {
    assertBareName('--chunks entry', slug, 'Name each chunk by its slug, separated by commas.');
    if (findHeadingIndex(sketch, `### ${slug}`) !== -1) continue;
    throw new Error(
      `--chunks names "${slug}", which is not a chunk in ${SKETCH_MD}. A waiver names real ` +
        `chunks one by one; it never covers "all" or "every later chunk".`,
    );
  }
  return chunks;
}

export async function recordWaiver(options: WaiverOptions): Promise<string> {
  const dir = projectDirOption(options.project);
  const now = options.now ?? new Date();
  assertWaiverTerms(options, now);
  const chunks = waiverChunks(options.chunks, await readSketch(dir));

  const ledgerPath = designPath(dir, WAIVERS_MD);
  return withLedgerLock(ledgerPath, async () => {
    const existing = (await readIfExists(ledgerPath, (p) => fs.readFile(p, 'utf-8'))) ?? WAIVERS_HEADER;
    const next = parseWaivers(existing).reduce((max, w) => Math.max(max, Number(w.id.slice(1))), 0) + 1;
    const id = `W${next}`;
    const entry = [
      `### Waiver ${id}`,
      `- Granted by: ${options.by.trim()}`,
      `- Granted: ${now.toISOString()}`,
      `- Chunks: ${chunks.join(', ')}`,
      `- Expires: ${options.expires}`,
      `- Reason: ${options.reason.trim()}`,
      '',
    ].join('\n');
    await atomicWriteFile(ledgerPath, `${existing.replace(/\n*$/, '\n\n')}${entry}`);
    return id;
  });
}

export async function chunkSignoffCommand(
  slug: string,
  options: Omit<SignoffOptions, 'now'>,
): Promise<void> {
  const record = await recordSignoff(slug, options);
  console.log(styleText('green', `✓ ${slug} signed off (${record.basis}); Status: ${derivedStatus(record)}`));
}

export async function chunkReopenCommand(slug: string, options: Omit<ReopenOptions, 'now'>): Promise<void> {
  await recordReopen(slug, options);
  console.log(styleText('green', `✓ ${slug} reopened; its sign-off is void and Status: built`));
}

export async function chunkWaiverCommand(options: Omit<WaiverOptions, 'now'>): Promise<void> {
  const id = await recordWaiver(options);
  console.log(styleText('green', `✓ Waiver ${id} recorded for ${options.chunks}, until ${options.expires}`));
}
