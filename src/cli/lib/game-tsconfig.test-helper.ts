import { join } from 'node:path';
import ts from 'typescript';
import { generateTsConfig } from './project-scaffold.js';

export function gameTsConfig(include: readonly string[]): string {
  const scaffolded = JSON.parse(generateTsConfig()) as { compilerOptions: Record<string, unknown> };
  return JSON.stringify(
    {
      ...scaffolded,
      compilerOptions: {
        ...scaffolded.compilerOptions,
        noEmit: true,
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
