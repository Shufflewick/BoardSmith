import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { linkGameModules } from '../../testing/installed-modules.test-helper.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { nextScaffoldFiles } from '../lib/next-scaffold.js';
import { generateScaffoldFiles, type ProjectConfig } from '../lib/project-scaffold.js';

// The project `boardsmith init` writes, with BoardSmith's install linked in its place.
export function nextProject(files: Record<string, string> = {}): string {
  const dir = tempTree('bs-next-project-');
  const config: ProjectConfig = { name: 'stones', backend: 'table', displayName: 'Stones', description: 'Take the last stone.', audience: 'casual', tags: ['abstract'] };
  const scaffold = [...generateScaffoldFiles(config, dir), ...nextScaffoldFiles(config.displayName)].map(({ path, content }) => [path, content] as const);
  for (const [path, content] of [...scaffold, ...Object.entries(files)]) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  linkGameModules(dir);
  return dir;
}
