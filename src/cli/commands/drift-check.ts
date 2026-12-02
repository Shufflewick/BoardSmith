import { join, relative, sep } from 'node:path';
import {
  type Finding,
  parseBuildManifest,
  extractVerifiedCommitHash,
  resolveManifestPath,
} from './build-manifest.js';
import { readChunkMdIfExists, requireChunkSlugs } from '../lib/project-paths.js';
import { gitNames, gitOutput as git, gitSucceeds, requireGitRepo } from '../lib/git-output.js';
import { pathExists } from '../lib/read-if-exists.js';
import { projectDirOption } from '../lib/user-path.js';

// Checked before git runs: a hash from a hand-edited CHUNK.md that starts with - would be read by git as a flag (T-172-01).
const HASH_SHAPE = /^[0-9a-f]{7,40}$/;

export const UNRESOLVABLE = 'unresolvable' as const;

export async function diffedFilesSince(
  projectDir: string,
  hash: string,
): Promise<string[] | typeof UNRESOLVABLE> {
  if (!HASH_SHAPE.test(hash)) return UNRESOLVABLE;

  try {
    return await gitNames(projectDir, ['diff', '--name-only', '--relative', hash, 'HEAD']);
  } catch {
    return UNRESOLVABLE;
  }
}

function isAncestorOfHead(projectDir: string, hash: string): Promise<boolean> {
  return gitSucceeds(projectDir, ['merge-base', '--is-ancestor', hash, 'HEAD']);
}

async function resolveHead(projectDir: string): Promise<string> {
  return (await git(projectDir, ['rev-parse', 'HEAD'])).trim();
}

export interface ChunkDrift {
  chunk: string;
  hash?: string;
  state: 'clean' | 'drifted' | 'unknown';
  changedFiles: string[];
  missingFiles: string[];
  manifestFileCount: number;
}

export interface DriftCheckResult {
  chunks: ChunkDrift[];
  findings: Finding[];
  counts: { clean: number; drifted: number; unknown: number };
  head: string;
}

export async function driftCheckCommand(
  options: { project?: string; json?: boolean; quiet?: boolean } = {},
): Promise<DriftCheckResult> {
  const projectDir = projectDirOption(options.project);

  await requireGitRepo(
    projectDir,
    `drift-check needs git history to diff each chunk's Build Manifest files against — run it ` +
      `from inside a game project's git repo, or pass --project <dir>.`,
  );
  const head = await resolveHead(projectDir);

  const slugs = await requireChunkSlugs(projectDir);

  const findings: Finding[] = [];
  const chunks: ChunkDrift[] = [];
  const counts = { clean: 0, drifted: 0, unknown: 0 };

  const diffCache = new Map<string, string[] | typeof UNRESOLVABLE>();
  const ancestorCache = new Map<string, boolean>();

  async function cachedDiff(hash: string): Promise<string[] | typeof UNRESOLVABLE> {
    let cached = diffCache.get(hash);
    if (cached === undefined) {
      cached = await diffedFilesSince(projectDir, hash);
      diffCache.set(hash, cached);
    }
    return cached;
  }
  async function cachedIsAncestor(hash: string): Promise<boolean> {
    let cached = ancestorCache.get(hash);
    if (cached === undefined) {
      cached = await isAncestorOfHead(projectDir, hash);
      ancestorCache.set(hash, cached);
    }
    return cached;
  }

  function markUnknown(slug: string, hash: string | undefined, manifestFileCount: number, detail: string): void {
    chunks.push({ chunk: slug, hash, state: 'unknown', changedFiles: [], missingFiles: [], manifestFileCount });
    counts.unknown++;
    findings.push({ kind: 'drift-unknown', chunk: slug, subject: slug, detail });
  }

  for (const slug of slugs) {
    const chunkText = await readChunkMdIfExists(projectDir, slug);
    if (chunkText === undefined) continue;

    const manifest = parseBuildManifest(chunkText);
    for (const rowIndex of manifest.pathlessRowIndexes) {
      findings.push({
        kind: 'manifest-file-missing',
        chunk: slug,
        subject: `row ${rowIndex}`,
        detail: `row ${rowIndex} has no path token`,
      });
    }

    if (!manifest.tabular) {
      findings.push({
        kind: 'manifest-file-missing',
        chunk: slug,
        subject: 'Build Manifest',
        detail: 'manifest is not table-shaped',
      });
      markUnknown(slug, extractVerifiedCommitHash(chunkText), 0, 'manifest is not table-shaped; no computable diff base');
      continue;
    }

    const manifestPaths = [...new Set(manifest.entries.map((e) => e.path))];
    const hash = extractVerifiedCommitHash(chunkText);

    if (!hash) {
      markUnknown(slug, undefined, manifestPaths.length, 'no ## Verified Commit Hash recorded for this chunk');
      continue;
    }
    if (!HASH_SHAPE.test(hash)) {
      markUnknown(slug, hash, manifestPaths.length, `recorded hash "${hash}" is not a valid commit-hash shape`);
      continue;
    }

    const ancestor = await cachedIsAncestor(hash);
    if (!ancestor) {
      markUnknown(slug, hash, manifestPaths.length, `hash ${hash} is not resolvable as an ancestor of HEAD`);
      continue;
    }

    const diff = await cachedDiff(hash);
    if (diff === UNRESOLVABLE) {
      markUnknown(slug, hash, manifestPaths.length, `hash ${hash} could not be diffed against HEAD`);
      continue;
    }
    const diffSet = new Set(diff);

    const changedFiles: string[] = [];
    const missingFiles: string[] = [];

    for (const path of manifestPaths) {
      const resolved = resolveManifestPath(projectDir, path);
      if (resolved === 'escapes') {
        findings.push({
          kind: 'manifest-file-missing',
          chunk: slug,
          subject: path,
          detail: `manifest path escapes the project root: ${path}`,
        });
        continue;
      }

      if (!(await pathExists(resolved))) {
        missingFiles.push(path);
        continue;
      }

      if (diffSet.has(relative(projectDir, resolved).split(sep).join('/'))) {
        changedFiles.push(path);
      }
    }

    const state: ChunkDrift['state'] = changedFiles.length > 0 || missingFiles.length > 0 ? 'drifted' : 'clean';
    chunks.push({ chunk: slug, hash, state, changedFiles, missingFiles, manifestFileCount: manifestPaths.length });
    counts[state]++;

    if (changedFiles.length > 0) {
      findings.push({
        kind: 'chunk-code-drifted',
        chunk: slug,
        subject: slug,
        detail: `changed since ${hash}: ${changedFiles.join(', ')}`,
      });
    }
    if (missingFiles.length > 0) {
      findings.push({
        kind: 'chunk-code-drifted',
        chunk: slug,
        subject: slug,
        detail: `manifest file(s) deleted from disk since ${hash}: ${missingFiles.join(', ')}`,
      });
    }
  }

  const result: DriftCheckResult = { chunks, findings, counts, head };

  // quiet returns the result with no output; json: false alone still prints the human report into a composing caller's stdout.
  if (options.quiet) return result;

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  printHumanReport(result);
  return result;
}

const MAX_FILES_PER_CHUNK = 10;
const MAX_FINDINGS_SHOWN = 10;

function printHumanReport(result: DriftCheckResult): void {
  const { counts, chunks, findings, head } = result;

  console.log(`HEAD: ${head}`);
  console.log(`clean: ${counts.clean}  drifted: ${counts.drifted}  unknown: ${counts.unknown}`);

  for (const c of chunks) {
    if (c.state === 'clean') continue;

    if (c.state === 'unknown') {
      const detail = findings.find((f) => f.kind === 'drift-unknown' && f.chunk === c.chunk)?.detail ?? '';
      console.log(`  ${c.chunk} — unknown — ${detail}`);
      continue;
    }

    const files = [...c.changedFiles, ...c.missingFiles.map((f) => `${f} (deleted)`)];
    const shown = files.slice(0, MAX_FILES_PER_CHUNK);
    const remaining = files.length - shown.length;
    const tail = remaining > 0 ? ` +${remaining} more — run --json for the full list` : '';
    console.log(`  ${c.chunk} — drifted since ${c.hash} — ${shown.join(', ')}${tail}`);
  }

  const manifestFindings = findings.filter((f) => f.kind === 'manifest-file-missing');
  if (manifestFindings.length > 0) {
    console.log(`\nmanifest-file-missing (${manifestFindings.length})`);
    const shown = manifestFindings.slice(0, MAX_FINDINGS_SHOWN);
    for (const f of shown) {
      console.log(`  [${f.chunk || '-'}] ${f.subject}: ${f.detail}`);
    }
    const remaining = manifestFindings.length - shown.length;
    if (remaining > 0) {
      console.log(`  +${remaining} more — run --json for the full list`);
    }
  }
}
