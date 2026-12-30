// What is under review comes from the run log, never the caller (#829), and no model review starts before verify --chunk passes (#454).
import { promises as fs } from 'node:fs';
import { posixRelative } from '../lib/posix-path.js';
import { styleText } from 'node:util';
import { gitOutput as git, gitSucceeds } from '../lib/git-output.js';
import { RUN_LOG_DIR, designPath } from '../lib/project-paths.js';
import { reviewScope } from '../lib/run-log-roles.js';
import { assertBareName } from '../lib/user-name.js';
import {
  type VerifyResult,
  checkoutState,
  readVerifyResult,
  resultVouchProblem,
  verifiedProblem,
  verifyResultPath,
} from '../lib/verify-result.js';
import { projectDirOption } from '../lib/user-path.js';

export const SMALL_CHANGE_LINES = 20;

export const LIGHT_REVIEW_LINES = 200;

type ReviewLevel = 'none' | 'light' | 'full';

export function reviewLevel(roles: string[], changedLines: number): { level: ReviewLevel; reason: string } {
  if (roles.length === 0) {
    return { level: 'full', reason: 'the run log records no dispatch since the last review round, so who did the work is unknown' };
  }
  const others = [...new Set(roles.filter((role) => role !== 'mechanical'))];
  if (others.length) {
    return { level: 'full', reason: `work by the ${others.join(' and ')} role${others.length > 1 ? 's' : ''} is always reviewed in full` };
  }
  const size = Number.isFinite(changedLines) ? `${changedLines} changed lines` : 'a changed binary file';
  if (changedLines <= SMALL_CHANGE_LINES) {
    return { level: 'none', reason: `a mechanical change of ${size}, at most ${SMALL_CHANGE_LINES}` };
  }
  if (changedLines <= LIGHT_REVIEW_LINES) {
    return { level: 'light', reason: `a mechanical change of ${size}, at most ${LIGHT_REVIEW_LINES}` };
  }
  return { level: 'full', reason: `a mechanical change of ${size}, more than ${LIGHT_REVIEW_LINES}` };
}

const short = (commit: string) => commit.slice(0, 12);

async function changedLinesBetween(projectDir: string, from: string, to: string): Promise<number> {
  // The run logs are the workflow's own bookkeeping between rounds, not the change under review (#1000).
  const runLogs = posixRelative(projectDir, designPath(projectDir, RUN_LOG_DIR));
  const numstat = await git(projectDir, ['diff', '--numstat', from, to, '--', `:(exclude)${runLogs}`]);
  let total = 0;
  for (const line of numstat.split('\n').filter(Boolean)) {
    const [added, removed] = line.split('\t');
    if (added === '-' || removed === '-') return Infinity;
    total += Number(added) + Number(removed);
  }
  return total;
}

async function sinceCommit(projectDir: string, slug: string, since: { round: string; commit: string }, head: string): Promise<string> {
  const refusal = new Error(
    `design/${RUN_LOG_DIR}/${slug}.md: ${since.round} says it reviewed ${since.commit}, which is not a commit before the one ` +
      `under review (${short(head)}). Fix its "- Verify:" line to the commit review-gate named for that round.`,
  );
  let commit: string;
  try {
    commit = (await git(projectDir, ['rev-parse', '--verify', '--quiet', `${since.commit}^{commit}`])).trim();
  } catch {
    throw refusal;
  }
  const isBefore = await gitSucceeds(projectDir, ['merge-base', '--is-ancestor', commit, head]);
  if (!isBefore) throw refusal;
  const problem = await roundVerifyProblem(projectDir, slug, commit);
  if (problem !== undefined) {
    throw new Error(
      `design/${RUN_LOG_DIR}/${slug}.md: ${since.round} says it reviewed ${since.commit}, but this checkout has no passing ` +
        `\`boardsmith verify --chunk ${slug}\` result for that commit, so review-gate never opened for it.\n${problem}\n` +
        `To record one, with a clean tree run \`git checkout ${short(commit)}\`, run \`npx boardsmith verify --chunk ${slug}\`, ` +
        `check out your branch again, and run \`npx --no-install boardsmith-pipeline review-gate ${slug}\` again. chunk-merge copies a chunk's results ` +
        'from its worktree into the main checkout; a fresh clone has none.',
    );
  }
  return commit;
}

async function roundVerifyProblem(projectDir: string, slug: string, commit: string): Promise<string | undefined> {
  const result = await readVerifyResult(projectDir, commit);
  if (result === undefined) return `No result is on file at ${posixRelative(projectDir, verifyResultPath(projectDir, commit))}.`;
  if (result === 'unreadable') return `Its result (${posixRelative(projectDir, verifyResultPath(projectDir, commit))}) could not be read.`;
  return resultVouchProblem(result, commit, slug);
}

async function readRunLog(projectDir: string, slug: string): Promise<string> {
  try {
    return await fs.readFile(designPath(projectDir, `${RUN_LOG_DIR}/${slug}.md`), 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw err;
  }
}

function reviewBrief(projectDir: string, slug: string, result: VerifyResult, from: string): string {
  return [
    `Fast checks: done. \`boardsmith verify --chunk ${slug}\` passed for commit ${short(result.commit)} on a clean tree ` +
      `(result: ${posixRelative(projectDir, verifyResultPath(projectDir, result.commit))}, changes measured since ${result.base.ref} ` +
      `at ${short(result.base.commit)}):`,
    ...result.checks.map((check) => `- ${check.name}: ${check.summary}`),
    `The change under review: \`git diff ${short(from)}..${short(result.commit)}\`.`,
    "Only the fast checks have run: the chunk's tests and typecheck. The full suite, build, validate " +
      'and the verbs check run when the chunk lands on main. Do not run any of them, or the fast checks again, and do ' +
      'not break code to see whether a test notices. Your review is the judgement checks listed in this prompt, and ' +
      'nothing a script can check.',
  ].join('\n');
}

type ReviewGate =
  | { open: false; refusal: string }
  | { open: true; level: ReviewLevel; reason: string; changedLines: number; brief: string };

export async function reviewGate(options: { projectDir: string; slug: string }): Promise<ReviewGate> {
  assertBareName('<slug>', options.slug, "Pass the chunk's slug, as SKETCH.md's Ordered Chunk List names it.");
  const problem = await verifiedProblem(options.projectDir, options.slug);
  if (problem !== undefined) {
    return {
      open: false,
      refusal: [
        `No model review may start for chunk "${options.slug}": the commit under review has no passing \`boardsmith verify --chunk ${options.slug}\` result.`,
        problem,
        `Run \`npx boardsmith verify --chunk ${options.slug}\`, fix what it names and commit until it passes, then run ` +
          `\`npx --no-install boardsmith-pipeline review-gate ${options.slug}\` again. A failing verify goes back to the step that made the change, ` +
          'with no review round: retried once at the same role, then one role up.',
      ].join('\n'),
    };
  }
  const state = await checkoutState(options.projectDir);
  const result = 'commit' in state ? await readVerifyResult(options.projectDir, state.commit) : undefined;
  if (result === undefined || result === 'unreadable') {
    throw new Error('The verify result for the current commit could not be read. Run `boardsmith verify` again.');
  }
  const scope = reviewScope(await readRunLog(options.projectDir, options.slug), `design/${RUN_LOG_DIR}/${options.slug}.md`);
  const from = scope.since === undefined ? result.base.commit : await sinceCommit(options.projectDir, options.slug, scope.since, result.commit);
  const changedLines = await changedLinesBetween(options.projectDir, from, result.commit);
  const { level, reason } = reviewLevel(scope.roles, changedLines);
  return { open: true, level, reason, changedLines, brief: reviewBrief(options.projectDir, options.slug, result, from) };
}

export async function reviewGateCommand(slug: string, options: { project?: string }): Promise<void> {
  const gate = await reviewGate({ projectDir: projectDirOption(options.project), slug });
  if (!gate.open) {
    console.error(styleText('red', gate.refusal));
    process.exitCode = 1;
    return;
  }
  console.log(`Review level: ${gate.level} (${gate.reason})`);
  if (gate.level === 'none') {
    console.log('No model review runs for this change: its fast checks are its whole gate. Record no review round, and continue.');
    return;
  }
  console.log('');
  console.log(gate.brief);
}
