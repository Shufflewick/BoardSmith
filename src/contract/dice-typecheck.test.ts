import { describe, it } from 'vitest';
import { consumerInstall } from './consumer-install.test-helper.js';
import { expectCleanCompile } from './vue-tsc-run.test-helper.js';

const DICE_ENTRY_POINTS = ['src/ui/components/dice/index.ts'] as const;

describe('`boardsmith/ui/dice` type-checks from a consumer\'s install (#276, #1577)', () => {
  it('reports zero vue-tsc errors for a game that declares nothing for three', () => {
    const root = consumerInstall({ entryPoints: DICE_ENTRY_POINTS });

    expectCleanCompile(
      root,
      'tsconfig.json',
      'boardsmith/ui/dice with only our production closure and the toolchain a game brings (no three in the game)',
      'A "Cannot find module" here means the dice surface imports something BoardSmith does not install for ' +
        'the game -- declare it in "dependencies" and refresh package-lock.json.',
    );
  }, 180_000);
});
