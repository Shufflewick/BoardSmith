import { linkSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { loadDevStore } from './persistence-file-store.js';

let hold: Promise<void> | null = null;
const writes: string[] = [];
vi.mock('../lib/atomic-write-file.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../lib/atomic-write-file.js')>();
  return {
    ...real,
    atomicWriteFile: async (path: string, content: string) => {
      writes.push('start');
      const held = hold;
      hold = null;
      if (held) await held;
      await real.atomicWriteFile(path, content);
      writes.push('end');
    },
  };
});

it('replaces the store file rather than writing into it', async () => {
  const dir = tempTree('dev-store-');
  const path = join(dir, '.boardsmith-dev-store.json');
  const { save } = loadDevStore(path);
  writeFileSync(path, 'old');
  linkSync(path, join(dir, 'old-name'));

  await save();

  expect(readFileSync(join(dir, 'old-name'), 'utf8')).toBe('old');
  expect(JSON.parse(readFileSync(path, 'utf8'))).toBeTypeOf('object');
});

it('runs saves one after another, so an older snapshot never finishes last', async () => {
  const dir = tempTree('dev-store-');
  const { save } = loadDevStore(join(dir, '.boardsmith-dev-store.json'));
  let release!: () => void;
  hold = new Promise<void>((resolve) => (release = resolve));
  writes.length = 0;

  const first = save();
  const second = save();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(writes).toEqual(['start']);
  release();
  await Promise.all([first, second]);
  expect(writes).toEqual(['start', 'end', 'start', 'end']);
});
