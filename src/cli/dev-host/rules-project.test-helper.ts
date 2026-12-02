import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { makeCommandBuildDir } from '../lib/command-build-dir.js';

export function linkBoardsmith(dir: string): void {
  mkdirSync(join(dir, 'node_modules'), { recursive: true });
  symlinkSync(fileURLToPath(new URL('../../..', import.meta.url)), join(dir, 'node_modules', 'boardsmith'), 'junction');
}

export function rulesProject(prefix: string, source: string) {
  const dir = tempTree(prefix);
  linkBoardsmith(dir);
  const rulesPath = join(dir, 'src', 'rules');
  mkdirSync(rulesPath, { recursive: true });
  const tempDir = makeCommandBuildDir(dir, 'dev');
  const save = (rules: string) => writeFileSync(join(rulesPath, 'index.ts'), rules);
  save(source);
  return { rulesPath, tempDir, save };
}

export async function buildFailure(load: () => Promise<unknown>): Promise<Error> {
  return load().then(
    () => {
      throw new Error('The broken edit built, so it cannot stand for an edit that does not.');
    },
    (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
  );
}
