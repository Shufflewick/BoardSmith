import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect } from 'vitest';

import { commandBuildDirPrefix, makeCommandBuildDir } from './command-build-dir.js';
import { scratchDir } from './project-paths.js';

export function commandBuildDirs(projectDir: string, command: Parameters<typeof commandBuildDirPrefix>[0]): string[] {
  const parent = join(projectDir, '.boardsmith');
  if (!existsSync(parent)) return [];
  return readdirSync(parent)
    .filter((name) => name.startsWith(commandBuildDirPrefix(command)))
    .map((name) => join(parent, name));
}

const OTHER_RUN = 'another run is still using this\n';

export function plantOtherRuns(projectDir: string): () => void {
  const planted = [
    join(scratchDir(projectDir), 'verify', 'test-report.json'),
    join(scratchDir(projectDir), 'test-step-check', 'mutant.json'),
    join(scratchDir(projectDir), 'mutate', 'mutant.json'),
    join(makeCommandBuildDir(projectDir, 'verify'), 'test-report.json'),
    join(makeCommandBuildDir(projectDir, 'test-step-check'), 'mutant.json'),
    join(makeCommandBuildDir(projectDir, 'mutate'), 'mutant.json'),
  ];
  for (const path of planted) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, OTHER_RUN);
  }
  const left = () => ({
    runDirs: (['verify', 'test-step-check', 'mutate'] as const).flatMap((c) => commandBuildDirs(projectDir, c)).sort(),
    scratch: readdirSync(scratchDir(projectDir)).sort(),
  });
  const before = left();
  return () => {
    for (const path of planted) {
      expect(existsSync(path) && readFileSync(path, 'utf-8'), `the run removed ${path}, which another run made`).toBe(OTHER_RUN);
    }
    expect(left(), 'the run left a directory behind').toEqual(before);
  };
}
