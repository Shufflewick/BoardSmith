import { existsSync, promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, posix, resolve } from 'node:path';
import { readIfExists } from './read-if-exists.js';
import { posixRelative } from './posix-path.js';

export const DESIGN_DIR = 'design';

export function designDir(projectDir: string): string {
  return join(projectDir, DESIGN_DIR);
}

export const RULEBOOK_DIR = 'rulebook';

export const CHUNKS_DIR = 'chunks';

// Not named rulebookDir or chunksDir: commands use those as local variable names, and a shadowed import reads as a call to itself.
export function designRulebookDir(projectDir: string): string {
  return join(designDir(projectDir), RULEBOOK_DIR);
}

export function designChunksDir(projectDir: string): string {
  return join(designDir(projectDir), CHUNKS_DIR);
}

export async function chunkSlugs(projectDir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(designChunksDir(projectDir), { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}

export async function requireChunkSlugs(projectDir: string): Promise<string[]> {
  if (!existsSync(designChunksDir(projectDir))) {
    throw new Error(
      `No ${DESIGN_DIR}/${CHUNKS_DIR}/ directory in ${projectDir}.\n` +
        `This command looks for ${DESIGN_DIR}/${CHUNKS_DIR}/<slug>/${CHUNK_MD} files — run it from a\n` +
        `BoardSmith game project directory, or pass --project <dir>.\n` +
        `If this project still uses the old flat layout, run: npx --no-install boardsmith-pipeline doctor --fix`,
    );
  }
  return chunkSlugs(projectDir);
}

export function chunkMdPath(projectDir: string, slug: string): string {
  return join(designChunksDir(projectDir), slug, CHUNK_MD);
}

export function readChunkMdIfExists(projectDir: string, slug: string): Promise<string | undefined> {
  return readIfExists(chunkMdPath(projectDir, slug), (p) => fs.readFile(p, 'utf-8'));
}

export function relChunkMdPath(slug: string): string {
  return posix.join(CHUNKS_DIR, slug, CHUNK_MD);
}

export const CHUNK_MD = 'CHUNK.md';

export const SKETCH_MD = 'SKETCH.md';
export const RULINGS_MD = 'RULINGS.md';
export const DECISIONS_MD = 'DECISIONS.md';
const ASSETS_MD = 'ASSETS.md';
const DESIGN_MD = 'DESIGN.md';
const BRIEF_MD = 'BRIEF.md';
const BOARDSMITH_BUGS_MD = 'BOARDSMITH-BUGS.md';
export const CONSTRAINTS_MD = 'CONSTRAINTS.md';
export const FILINGS_MD = 'FILINGS.md';
export const RUN_MD = 'RUN.md';
export const QUESTIONS_MD = 'QUESTIONS.md';
export const RUN_LOG_DIR = 'run-log';
export const CROSS_CHUNK_MD = 'CROSS-CHUNK.md';
export const WAIVERS_MD = 'WAIVERS.md';
export const GATE_TRANSITION_MD = 'GATE-TRANSITION.md';
export const MERGE_SIGNOFFS_MD = 'MERGE-SIGNOFFS.md';

export const DESIGN_LEDGERS = [
  BRIEF_MD,
  SKETCH_MD,
  DESIGN_MD,
  DECISIONS_MD,
  RULINGS_MD,
  ASSETS_MD,
  BOARDSMITH_BUGS_MD,
  WAIVERS_MD,
  GATE_TRANSITION_MD,
  MERGE_SIGNOFFS_MD,
] as const;

export function designPath(projectDir: string, ...segments: string[]): string {
  return join(designDir(projectDir), ...segments);
}

export const SCRATCH_DIR = join('.boardsmith', 'scratch');

export function scratchDir(projectDir: string): string {
  return join(projectDir, SCRATCH_DIR);
}

// Uses resolve, not join, so an absolute or ..-escaping path lands outside projectDir, where designRecordPath can catch it.
export function resolveDesignRelative(projectDir: string, path: string): string {
  const written = path.replace(/\\/g, '/');
  if (written.startsWith('~/')) return resolve(homedir(), written.slice(2));
  const fromDesign = isDesignArtifact(written) || written === '..' || written.startsWith('../');
  return resolve(fromDesign ? designDir(projectDir) : projectDir, written);
}

export function designRecordPath(projectDir: string, path: string): string | undefined {
  const rel = posixRelative(resolve(projectDir), resolveDesignRelative(projectDir, path));
  if (rel === '..' || rel.startsWith('../') || isAbsolute(rel)) return undefined;
  return rel;
}

export const PACKAGE_NAME = '@boardsmith/engine';

// The npm registry of BoardSmith's releases, whose site also holds the docs.
export const REGISTRY = 'https://boardsmith.dev';

export const INSTALLED_BOARDSMITH_DIR = `node_modules/${PACKAGE_NAME}`;

export function installedBoardSmithPath(rel: string): string | undefined {
  const prefix = `${INSTALLED_BOARDSMITH_DIR}/`;
  return rel.startsWith(prefix) && rel.length > prefix.length ? rel.slice(prefix.length) : undefined;
}

const DESIGN_FILES: readonly string[] = [
  ...DESIGN_LEDGERS,
  CONSTRAINTS_MD,
  QUESTIONS_MD,
  FILINGS_MD,
  RUN_MD,
  CROSS_CHUNK_MD,
];

function isDesignArtifact(path: string): boolean {
  const normalized = path.replace(/\\/g, '/');
  if ([RULEBOOK_DIR, CHUNKS_DIR, RUN_LOG_DIR].some((dir) => normalized.startsWith(`${dir}/`))) return true;
  return DESIGN_FILES.includes(normalized);
}
