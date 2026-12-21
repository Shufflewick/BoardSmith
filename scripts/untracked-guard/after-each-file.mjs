// Registered before the file's own hooks, so this afterAll runs last; it reports a stray, never fails the file.
import { afterAll, expect, inject } from 'vitest';
import { appendFileSync } from 'node:fs';
import { newStrays } from './guard.mjs';

const guard = inject('untrackedGuard');

if (guard !== undefined) {
  const file = expect.getState().testPath;
  afterAll(() => {
    const lines = newStrays(guard.root, guard.baseline).map((path) => JSON.stringify({ path, file }));
    if (lines.length > 0) appendFileSync(guard.log, `${lines.join('\n')}\n`);
  });
}
