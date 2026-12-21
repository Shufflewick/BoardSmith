import { realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import ts from 'typescript';
import { withCommandBuildDir } from './command-build-dir.js';
import { runToolCapturingStdout, toolCommand } from './run-tool.js';

// The generated tsconfig lives under .boardsmith, not a temp dir, because TypeScript resolves types upward from its own directory.
export async function runVueTsc(cwd: string, args: string[]): Promise<{ code: number; stdout: string }> {
  const gameConfig = readGameConfig(cwd);
  refuseUnknownPropsOff(gameConfig);
  return withCommandBuildDir(cwd, 'typecheck', async (dir) => {
    const project = join(dir, 'tsconfig.json');
    writeFileSync(
      project,
      JSON.stringify({
        extends: '../../tsconfig.json',
        // TypeScript 6 defaults rootDir to this file's folder, which holds none of the game's sources.
        ...(rootDirSet(gameConfig, cwd) ? {} : { compilerOptions: { rootDir: '../..' } }),
        // HTML allows a data attribute on any element; vue-tsc would report each one as an unknown prop.
        vueCompilerOptions: { checkUnknownProps: true, dataAttributes: ['data-*', ...gameDataAttributes(cwd)] },
      }),
    );
    const run = await runToolCapturingStdout('vue-tsc', ['--noEmit', ...args, '-p', project], { cwd });
    return { code: run.code, stdout: nameGameConfig(run.stdout, project) };
  });
}

// tsc prints every path with forward slashes, Windows ones included.
export function nameGameConfig(stdout: string, project: string): string {
  return stdout.replaceAll(project.replaceAll('\\', '/'), 'tsconfig.json');
}

function readGameConfig(cwd: string): unknown {
  return ts.readConfigFile(join(cwd, 'tsconfig.json'), ts.sys.readFile).config;
}

// The game's own copy, loaded at run time, so only what is used here is typed.
interface VueLanguageCore {
  createParsedCommandLine(typescript: typeof ts, host: ts.ParseConfigHost, configFileName: string): { vueOptions: { dataAttributes: string[] } };
}

// Set here, the list would replace the game's own, so the game's is read as vue-tsc resolves it, extends included.
function gameDataAttributes(cwd: string): string[] {
  toolCommand('vue-tsc', [], cwd); // Stops with the install command when the game has no vue-tsc.
  // From the real package, since pnpm links vue-tsc beside its own dependencies, not under the game.
  const core = createRequire(realpathSync(join(cwd, 'node_modules', 'vue-tsc', 'package.json')))('@vue/language-core') as VueLanguageCore;
  return core.createParsedCommandLine(ts, ts.sys, join(cwd, 'tsconfig.json').replaceAll('\\', '/')).vueOptions.dataAttributes;
}

function rootDirSet(config: unknown, cwd: string): boolean {
  return ts.parseJsonConfigFileContent(config ?? {}, ts.sys, cwd).options.rootDir !== undefined;
}

// The generated config forces checkUnknownProps on, so a false here would be ignored silently; refuse it instead.
function refuseUnknownPropsOff(config: unknown): void {
  if ((config as { vueCompilerOptions?: { checkUnknownProps?: unknown } } | undefined)?.vueCompilerOptions?.checkUnknownProps === false) {
    throw new Error(
      'tsconfig.json sets vueCompilerOptions.checkUnknownProps to false, but boardsmith always type-checks with it on: ' +
        'without it, a prop a component does not declare lands on the DOM as a stray attribute instead of failing the type check. ' +
        'Remove checkUnknownProps from tsconfig.json, then fix any props the type check reports.',
    );
  }
}
