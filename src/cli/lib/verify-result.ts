import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { ENGINE_REVISION } from '../../contract/index.js';
import { boardsmithPackageRoot, readBoardsmithVersion } from './boardsmith-version.js';
import { gitOutput as git } from './git-output.js';
import { readIfExists } from './read-if-exists.js';
import { atomicWriteFile } from './atomic-write-file.js';

// Results live under .boardsmith/verify, which .gitignore keeps out of git, so writing one never dirties the tree it describes.

export const VERIFY_RESULT_FORMAT = 3;

export const VERIFY_CHECK_NAMES = ['test', 'typecheck', 'build', 'validate', 'verbs'] as const;
export const CHUNK_VERIFY_CHECK_NAMES = ['test', 'typecheck'] as const;

export type VerifyCheckName = (typeof VERIFY_CHECK_NAMES)[number];

export type VerifyCheckOutcome = {
  summary: string;
  next?: string;
  counts?: Record<string, number>;
  bundle?: string;
} & (
  | { passed: boolean; skipped?: never }
  | { passed: true; skipped: true }
);

export type VerifyCheckResult = VerifyCheckOutcome & { name: VerifyCheckName };

export interface VerifyResult {
  format: typeof VERIFY_RESULT_FORMAT;
  commit: string;
  cleanTree: boolean;
  base: { ref: string; commit: string };
  chunk: string | null;
  boardsmith: { version: string; engineRevision: number; commit: string | null };
  finishedAt: string;
  passed: boolean;
  checks: VerifyCheckResult[];
}

// An installed copy sits inside the game's own repository, so a toplevel other than the package root means no BoardSmith checkout.
async function boardsmithCommit(): Promise<string | null> {
  const root = boardsmithPackageRoot();
  try {
    const top = (await git(root, ['rev-parse', '--show-toplevel'])).trim();
    const [realTop, realRoot] = await Promise.all([fs.realpath(top), fs.realpath(root)]);
    if (realTop !== realRoot) return null;
    return (await git(root, ['rev-parse', 'HEAD'])).trim();
  } catch {
    return null;
  }
}

let cachedBoardsmithCommit: Promise<string | null> | undefined;

export function buildVerifyResult(input: {
  commit: string;
  cleanTree: boolean;
  base: { ref: string; commit: string };
  chunk?: string | null;
  checks: VerifyCheckResult[];
  boardsmithCommit?: string | null;
}): VerifyResult {
  return {
    format: VERIFY_RESULT_FORMAT,
    commit: input.commit,
    cleanTree: input.cleanTree,
    base: input.base,
    chunk: input.chunk ?? null,
    boardsmith: {
      version: readBoardsmithVersion(),
      engineRevision: ENGINE_REVISION,
      commit: input.boardsmithCommit ?? null,
    },
    finishedAt: new Date().toISOString(),
    passed: input.checks.every((c) => c.passed),
    checks: input.checks,
  };
}

export function currentBoardsmithCommit(): Promise<string | null> {
  cachedBoardsmithCommit ??= boardsmithCommit();
  return cachedBoardsmithCommit;
}

export function verifyResultsDir(projectDir: string): string {
  return join(projectDir, '.boardsmith', 'verify');
}

export function verifyResultPath(projectDir: string, commit: string): string {
  return join(verifyResultsDir(projectDir), `${commit}.json`);
}

export async function writeVerifyResult(projectDir: string, result: VerifyResult): Promise<string> {
  const path = verifyResultPath(projectDir, result.commit);
  await fs.mkdir(join(path, '..'), { recursive: true });
  await atomicWriteFile(path, `${JSON.stringify(result, null, 2)}\n`);
  return path;
}

export async function readVerifyResult(projectDir: string, commit: string): Promise<VerifyResult | 'unreadable' | undefined> {
  const text = await readIfExists(verifyResultPath(projectDir, commit), (p) => fs.readFile(p, 'utf-8'));
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as VerifyResult;
  } catch {
    return 'unreadable';
  }
}

const short = (commit: string) => commit.slice(0, 12);

const RUN_AGAIN = 'Commit your work, then run `boardsmith verify`.';

export function resultProblem(result: VerifyResult, head: string): string | undefined {
  if (result.format !== VERIFY_RESULT_FORMAT || !Array.isArray(result.checks)) {
    return `The \`boardsmith verify\` result for ${short(head)} was written by a different version of BoardSmith. Run \`boardsmith verify\` again.`;
  }
  if (result.commit !== head) {
    return `The \`boardsmith verify\` result on file is for a different commit (${short(result.commit)}), not the current one (${short(head)}). Run \`boardsmith verify\`.`;
  }
  if (!result.cleanTree) {
    return (
      `The \`boardsmith verify\` run for ${short(head)} ran while the working tree had uncommitted changes, ` +
      `so it does not show what this commit does. ${RUN_AGAIN}`
    );
  }
  const required = result.chunk !== null ? CHUNK_VERIFY_CHECK_NAMES : VERIFY_CHECK_NAMES;
  const missing = required.filter((name) => !result.checks.some((c) => c.name === name));
  if (missing.length > 0) {
    return (
      `The \`boardsmith verify\` result for ${short(head)} has no ${missing.join(', ')} check: it was made before ` +
      `this BoardSmith required ${missing.length === 1 ? 'it' : 'them'}. Run \`boardsmith verify\` again.`
    );
  }
  const failed = result.checks.filter((c) => !c.passed);
  if (failed.length > 0 || !result.passed) {
    const lines = failed.map((c) => `  - ${c.name}: ${c.summary}${c.next ? ` ${c.next}` : ''}`);
    return [
      `\`boardsmith verify\` did not pass for ${short(head)}:`,
      ...lines,
      'Fix what it names, commit, and run `boardsmith verify` again.',
    ].join('\n');
  }
  return undefined;
}

export async function checkoutState(projectDir: string): Promise<{ commit: string; clean: boolean } | { problem: string }> {
  let commit: string;
  try {
    commit = (await git(projectDir, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim();
  } catch {
    try {
      await git(projectDir, ['rev-parse', '--git-dir']);
    } catch {
      return {
        problem:
          `${projectDir} is not a git repository, so no \`boardsmith verify\` result can be tied to a commit. ` +
          'Run `git init`, commit your work, then run `boardsmith verify`.',
      };
    }
    return { problem: `${projectDir} has no commit yet. ${RUN_AGAIN}` };
  }
  const status = await git(projectDir, ['status', '--porcelain', '--untracked-files=all']);
  return { commit, clean: status.trim() === '' };
}

function kindProblem(result: VerifyResult, chunk: string | undefined): string | undefined {
  if (chunk === undefined && result.chunk !== null) {
    return (
      `The \`boardsmith verify\` result for ${short(result.commit)} is chunk "${result.chunk}"'s fast checks (its tests and ` +
      'typecheck), not the full verify. Run `boardsmith verify`.'
    );
  }
  if (chunk !== undefined && result.chunk !== chunk) {
    return `The \`boardsmith verify\` result for ${short(result.commit)} was not made for chunk "${chunk}". Run \`boardsmith verify --chunk ${chunk}\`.`;
  }
  return undefined;
}

export async function verifiedProblem(projectDir: string, chunk?: string): Promise<string | undefined> {
  const state = await checkoutState(projectDir);
  if ('problem' in state) return state.problem;
  if (!state.clean) {
    return (
      'The working tree has uncommitted changes, so no `boardsmith verify` result can vouch for it. ' +
      `${RUN_AGAIN} (\`git status\` lists the changes.)`
    );
  }
  const result = await readVerifyResult(projectDir, state.commit);
  if (result === undefined) {
    return `No \`boardsmith verify\` result for the current commit (${short(state.commit)}). Run \`boardsmith verify\`.`;
  }
  if (result === 'unreadable') {
    return `The \`boardsmith verify\` result for ${short(state.commit)} could not be read. Run \`boardsmith verify\` again.`;
  }
  return resultVouchProblem(result, state.commit, chunk);
}

export function resultVouchProblem(result: VerifyResult, commit: string, chunk?: string): string | undefined {
  return kindProblem(result, chunk) ?? resultProblem(result, commit);
}
