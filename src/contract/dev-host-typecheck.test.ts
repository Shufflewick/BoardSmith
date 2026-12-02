// Compiled in a sandbox without our devDependencies, which a typecheck inside this checkout cannot see (#273).
import { describe, it } from 'vitest';

import { consumerInstall } from './consumer-install.test-helper.js';
import { expectCleanCompile } from './vue-tsc-run.test-helper.js';

const DEV_HOST_ENTRY_POINTS = [
  'src/cli/dev-host/world-host.ts',
  'src/cli/dev-host/world-store.ts',
  'src/cli/commands/dev-server.ts',
] as const;

describe("BoardSmith's development host type-checks from a consumer's install (#273)", () => {
  it('reports zero vue-tsc errors with only the declared dependencies present', () => {
    const root = consumerInstall({ entryPoints: DEV_HOST_ENTRY_POINTS });

    expectCleanCompile(
      root,
      'tsconfig.json',
      "BoardSmith's development host with only the packages a consumer receives",
      'A TS7016 here means a typings package is a devDependency and so never ships -- move it into ' +
        '"dependencies" in package.json and refresh package-lock.json. Any other error is an ordinary type ' +
        'error in our source.',
    );
  }, 180_000);
});
