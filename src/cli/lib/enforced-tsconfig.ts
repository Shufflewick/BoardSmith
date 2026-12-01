import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

/**
 * Runs `typeCheck` against a tsconfig that extends the workspace's tsconfig.json and turns on
 * vue-tsc's `checkUnknownProps`, so a prop a component does not declare is a type error rather
 * than a stray DOM attribute (#1862), in a game as much as in BoardSmith (#1863).
 *
 * The generated tsconfig lives under the workspace's `.boardsmith/` rather than a system temp
 * directory because TypeScript resolves `types` from the tsconfig's own directory upward. Each run
 * gets its own directory, so a concurrent run never reads a file another run has removed.
 */
export async function withEnforcedTsconfig<T>(cwd: string, typeCheck: (project: string) => Promise<T>): Promise<T> {
  refuseUnknownPropsOff(cwd);
  const scratch = join(cwd, '.boardsmith');
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(join(scratch, 'typecheck-'));
  const project = join(dir, 'tsconfig.json');
  writeFileSync(project, JSON.stringify({ extends: '../../tsconfig.json', vueCompilerOptions: { checkUnknownProps: true } }));
  try {
    return await typeCheck(project);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
