import { promises as fs } from 'node:fs';
import { atomicWriteFile } from '../lib/atomic-write-file.js';
import { fileAtCommit } from '../lib/chunk-commits.js';
import { captureExecutionContext, executionContextChange } from '../lib/execution-context.js';
import { requireGameProject } from '../lib/game-project.js';
import { gitNames } from '../lib/git-output.js';
import { appendMergeSignoffs } from '../lib/merge-signoffs.js';
import { MERGE_SIGNOFFS_MD, designPath } from '../lib/project-paths.js';
import { readIfExists } from '../lib/read-if-exists.js';
import { onlyTestCollectionChanged } from '../lib/test-config-edit.js';
import { VITEST_CONFIG_NAMES } from '../lib/test-run-scope.js';
import { projectDirOption } from '../lib/user-path.js';
import { checkoutState } from '../lib/verify-result.js';
import { ownTestCheckFailure } from './chunk-merge.js';
import { planFixSignoffs } from './chunk-signoff.js';
import { runVitest } from './constraint-check.js';
import { typeCheckProject } from './validate.js';
import { resolveBase } from './verify.js';

async function cleanCommit(dir: string): Promise<string> {
  const state = await checkoutState(dir);
  if ('problem' in state) throw new Error(state.problem);
  if (!state.clean) throw new Error('Commit the uncommitted changes shown by git status before running npx --no-install boardsmith-pipeline fix-signoff.');
  return state.commit;
}

async function checkTestConfig(dir: string, changed: string[], base: string, head: string): Promise<void> {
  for (const path of changed.filter((file) => VITEST_CONFIG_NAMES.includes(file))) {
    const before = await fileAtCommit(dir, base, path);
    const after = await fileAtCommit(dir, head, path);
    if (before === undefined || after === undefined || !onlyTestCollectionChanged(before, after)) {
      throw new Error(`Restore ${path} before signing off the fix. Only changes to test.include and test.exclude can be checked here.`);
    }
  }
}

export async function fixSignoffCommand(options: { project?: string; base?: string }): Promise<void> {
  const dir = projectDirOption(options.project);
  requireGameProject(dir);
  const head = await cleanCommit(dir);
  const base = await resolveBase(dir, options.base);
  const changed = await gitNames(dir, ['diff', '--relative', '--name-only', '--no-renames', base.commit, head, '--']);
  const entries = await planFixSignoffs(dir, new Set(changed), base.commit, head);
  if (!entries.length) {
    console.log(`No signed files need verification since ${base.ref}. For an already merged fix, pass --base <commit-before-fix>.`);
    return;
  }

  await checkTestConfig(dir, changed, base.commit, head);
  const context = await captureExecutionContext(dir);
  const chunks = new Set(entries.flatMap((entry) => entry.chunks));
  for (const slug of chunks) {
    const failure = await ownTestCheckFailure(dir, slug, runVitest);
    if (failure) throw new Error(`${failure[0]}: ${failure[1]}`);
  }
  const { result, compilerReport } = await typeCheckProject(dir);
  if (!result.passed) throw new Error([result.message, ...compilerReport].join('\n'));
  const change = await executionContextChange(dir, context);
  if (change || (await cleanCommit(dir)) !== head) {
    throw new Error(`${change ?? 'HEAD'} changed during checks. Run npx --no-install boardsmith-pipeline fix-signoff again.`);
  }

  const path = designPath(dir, MERGE_SIGNOFFS_MD);
  const existing = await readIfExists(path, (file) => fs.readFile(file, 'utf-8'));
  await atomicWriteFile(path, appendMergeSignoffs(existing, entries));
  console.log(`Fix ${head} passed checks for ${[...chunks].join(', ')}. Commit design/${MERGE_SIGNOFFS_MD} with the fix.`);
}
