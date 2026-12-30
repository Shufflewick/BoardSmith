import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { linkGameModules } from '../../testing/installed-modules.test-helper.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { steppedScaffoldFiles, worldScaffoldFiles } from '../lib/stepped-scaffold.js';
import { generateScaffoldFiles, type ProjectConfig } from '../lib/project-scaffold.js';

// The project `boardsmith init` writes, with BoardSmith's install linked in its place.
export function steppedProject(files: Record<string, string> = {}, backend: 'table' | 'world' = 'table'): string {
  const dir = tempTree('bs-stepped-project-');
  const config: ProjectConfig = { name: 'stones', backend, displayName: 'Stones', description: 'Take the last stone.', audience: 'casual', tags: ['abstract'] };
  const scaffold = [...generateScaffoldFiles(config, dir), ...(backend === 'world' ? worldScaffoldFiles : steppedScaffoldFiles)(config.displayName)].map(({ path, content }) => [path, content] as const);
  for (const [path, content] of [...scaffold, ...Object.entries(files)]) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  linkGameModules(dir);
  return dir;
}
