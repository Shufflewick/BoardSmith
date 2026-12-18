import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { withCommandBuildDir } from './command-build-dir.js';
import { runToolCapturingStdout } from './run-tool.js';

// The generated tsconfig lives under .boardsmith, not a temp dir, because TypeScript resolves types upward from its own directory.
export async function runVueTsc(cwd: string, args: string[]): Promise<{ code: number; stdout: string }> {
  refuseUnknownPropsOff(cwd);
  return withCommandBuildDir(cwd, 'typecheck', async (dir) => {
    const project = join(dir, 'tsconfig.json');
    writeFileSync(project, JSON.stringify({ extends: '../../tsconfig.json', vueCompilerOptions: { checkUnknownProps: true } }));
    const run = await runToolCapturingStdout('vue-tsc', ['--noEmit', ...args, '-p', project], { cwd });
    return { code: run.code, stdout: nameGameConfig(run.stdout, project) };
  });
}

// tsc prints every path with forward slashes, Windows ones included.
export function nameGameConfig(stdout: string, project: string): string {
  return stdout.replaceAll(project.replaceAll('\\', '/'), 'tsconfig.json');
}

// The generated config forces checkUnknownProps on, so a false here would be ignored silently; refuse it instead.
function refuseUnknownPropsOff(cwd: string): void {
  const { config } = ts.readConfigFile(join(cwd, 'tsconfig.json'), ts.sys.readFile);
  if ((config as { vueCompilerOptions?: { checkUnknownProps?: unknown } } | undefined)?.vueCompilerOptions?.checkUnknownProps === false) {
    throw new Error(
      'tsconfig.json sets vueCompilerOptions.checkUnknownProps to false, but boardsmith always type-checks with it on: ' +
        'without it, a prop a component does not declare lands on the DOM as a stray attribute instead of failing the type check. ' +
        'Remove checkUnknownProps from tsconfig.json, then fix any props the type check reports.',
    );
  }
}
