import { describe, it, expect } from 'vitest';
import { createVitest } from 'vitest/node';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Links the rerun-trigger rule vitest.config.ts loads, so `--changed` runs this guard when it alone changes.
import.meta.glob('/src/vite-config/index.js');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SELF = fileURLToPath(import.meta.url);

// Asks vitest which tests `--changed` picks, here where no test timeout applies (#354).
const vitest = await createVitest('test', { watch: false, related: [join(ROOT, 'vitest.config.ts')] }, { root: ROOT });
// Resolved, since vitest names a Windows file with / and SELF has the platform's separator.
const picked = (await vitest.getRelevantTestSpecifications([SELF])).map((spec) => resolve(spec.moduleId));
await vitest.close();

describe('vitest config changes (#1419)', () => {
  it('reruns the whole suite when only vitest.config.ts changes', () => {
    expect(
      picked,
      'A change to only vitest.config.ts does not rerun the suite under --changed, so verify can pass with a test ' +
        'red. Keep `rerunTriggers()` from src/vite-config/index.js in the plugins of vitest.config.ts.',
    ).toContain(SELF);
  });
});
