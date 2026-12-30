import { join } from 'node:path';
import ts from 'typescript';
import shared from '../../game-tsconfig.json';
import { generateTsConfig } from './project-scaffold.js';

// A game's options in one file, for a folder with no BoardSmith installed to extend.
export function gameTsConfig(include: readonly string[] = ['src/**/*', 'tests/**/*']): string {
  const scaffolded = JSON.parse(generateTsConfig()) as { compilerOptions: Record<string, unknown> };
  return JSON.stringify(
    {
      compilerOptions: {
        ...shared.compilerOptions,
        ...scaffolded.compilerOptions,
        // Resolve from where the file SITS, not from where it really lives (see consumerInstall).
        preserveSymlinks: true,
      },
      include,
    },
    null,
    2,
  );
}

export function gameProject(dir: string, include: readonly string[]): ts.ParsedCommandLine {
  return ts.parseJsonConfigFileContent(
    JSON.parse(gameTsConfig(include)),
    ts.sys,
    dir,
    undefined,
    join(dir, 'tsconfig.json'),
  );
}
