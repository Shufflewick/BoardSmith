import { styleText } from 'node:util';
import { requireBoardsmithWorkspace } from '../lib/project-context.js';
import { runVueTsc } from '../lib/vue-tsc.js';

/**
 * Type-check the workspace's tsconfig.json with `vue-tsc --noEmit` (#312), with
 * the checks `runVueTsc` adds, and return its exit code.
 *
 * `vue-tsc` rather than `tsc` because plain `tsc` cannot read a `.vue` file, so
 * it checks neither an SFC's script nor its template. In the BoardSmith
 * repository `boardsmith test` calls this first; docs/typecheck.md says what
 * the repository's tsconfig.json covers.
 */
export async function runTypecheck(cwd: string): Promise<number> {
  console.log(styleText('cyan', '\nType-checking with vue-tsc...\n'));
  // Captured output is plain unless asked for, so a terminal still gets vue-tsc's colours and code frames.
  const { code, stdout } = await runVueTsc(cwd, process.stdout.isTTY ? ['--pretty'] : []);
  process.stdout.write(stdout);
  if (code !== 0) {
    console.error(styleText('red', '\nThe type check failed. Fix the errors above, then run `boardsmith typecheck` again.\n'));
  }
  return code;
}

export async function typecheckCommand(): Promise<void> {
  const cwd = process.cwd();
  requireBoardsmithWorkspace(cwd);
  const code = await runTypecheck(cwd);
  if (code !== 0) process.exit(code);
  console.log(styleText('green', 'No type errors.\n'));
}
