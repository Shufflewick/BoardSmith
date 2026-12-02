// Registered before the file's own hooks, so this afterAll runs last; it reports a stray, never fails the file.
import { afterAll, inject } from 'vitest';
import { appendFileSync } from 'node:fs';
import { newStrays } from './guard.mjs';

const guard = inject('untrackedGuard');

if (guard !== undefined) {
  afterAll((file) => {
    const lines = newStrays(guard.root, guard.baseline).map((path) => JSON.stringify({ path, file: file.filepath }));
    if (lines.length > 0) appendFileSync(guard.log, `${lines.join('\n')}\n`);
  });
}
