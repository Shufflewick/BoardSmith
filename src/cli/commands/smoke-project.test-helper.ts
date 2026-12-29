import { promises as fs } from 'node:fs';
import { join } from 'node:path';

import { INSTALLED_MODULES } from '../../testing/installed-modules.test-helper.js';
import { commitAll, writeFiles } from '../lib/verify-result.test-helper.js';
import { devProject } from './dev-project.test-helper.js';
import type { InitOptions } from './init.js';

export async function smokeProject(files: Record<string, string> = {}, init: Pick<InitOptions, 'realtime'> = {}): Promise<string> {
  const dir = await devProject(init);
  const modules = join(dir, 'node_modules');
  await fs.mkdir(join(modules, '.bin'), { recursive: true });
  await fs.mkdir(join(modules, '@vue'), { recursive: true });
  await fs.mkdir(join(modules, '@types'), { recursive: true });
  await fs.mkdir(join(modules, '@playwright'), { recursive: true });
  for (const name of ['typescript', 'vue-tsc', 'vitest', 'jsdom', '@vue/test-utils', '@types/node', '@playwright/test']) {
    await fs.symlink(join(INSTALLED_MODULES, name), join(modules, name), 'dir');
  }
  await fs.symlink('../vue-tsc/bin/vue-tsc.js', join(modules, '.bin', 'vue-tsc'));
  await fs.symlink('../vitest/vitest.mjs', join(modules, '.bin', 'vitest'));
  await writeFiles(dir, files);
  commitAll(dir, 'fixture: the scaffolded game');
  return dir;
}

export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
