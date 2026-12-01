import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { withCommandBuildDir } from './command-build-dir.js';
import { runToolCapturingStdout } from './run-tool.js';

/**
 * Runs `vue-tsc --noEmit <args>` over the workspace's tsconfig.json with vue-tsc's
 * `checkUnknownProps` turned on, so a prop a component does not declare is a type error rather
 * than a stray DOM attribute (#1862), in a game as much as in BoardSmith (#1863).
 *
 * vue-tsc compiles a generated tsconfig that extends tsconfig.json. It lives in the run's own
 * directory under `.boardsmith/` rather than a system temp directory because TypeScript resolves
 * `types` from the tsconfig's own directory upward. What vue-tsc says about that file is reported
 * as said about tsconfig.json, the only file the author can change.
 */
export async function runVueTsc(cwd: string, args: string[]): Promise<{ code: number; stdout: string }> {
  refuseUnknownPropsOff(cwd);
  return withCommandBuildDir(cwd, 'typecheck', async (dir) => {
    const project = join(dir, 'tsconfig.json');
    writeFileSync(project, JSON.stringify({ extends: '../../tsconfig.json', vueCompilerOptions: { checkUnknownProps: true } }));
    const run = await runToolCapturingStdout('vue-tsc', ['--noEmit', ...args, '-p', project], { cwd });
    return { code: run.code, stdout: run.stdout.replaceAll(project, 'tsconfig.json') };
  });
}

/** Throws when tsconfig.json turns `checkUnknownProps` off, a setting the type check would otherwise ignore silently. */
function refuseUnknownPropsOff(cwd: string): void {
  // An unreadable tsconfig.json is left for vue-tsc to report in its own words.
  const { config } = ts.readConfigFile(join(cwd, 'tsconfig.json'), ts.sys.readFile);
  if ((config as { vueCompilerOptions?: { checkUnknownProps?: unknown } } | undefined)?.vueCompilerOptions?.checkUnknownProps === false) {
    throw new Error(
      'tsconfig.json sets vueCompilerOptions.checkUnknownProps to false, but boardsmith always type-checks with it on: ' +
        'without it, a prop a component does not declare lands on the DOM as a stray attribute instead of failing the type check. ' +
        'Remove checkUnknownProps from tsconfig.json, then fix any props the type check reports.',
    );
  }
}
