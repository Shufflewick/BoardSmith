// Compiled in a sandbox without our devDependencies, which a typecheck inside this checkout cannot see (#273).
import { describe, it } from 'vitest';

import { consumerInstall, declaredPeers } from './consumer-install.test-helper.js';
import { expectCleanCompile } from './vue-tsc-run.test-helper.js';

const DEV_HOST_ENTRY_POINTS = [
  'src/cli/commands/stepped-dev-host.ts',
  'src/cli/commands/dev-realtime.ts',
  'src/cli/commands/dev-server.ts',
] as const;

describe("BoardSmith's development host type-checks from a consumer's install (#273)", () => {
  it('reports zero vue-tsc errors with only the declared dependencies present', () => {
    // A game installs every peer, and the stepped page build loads one of them (@vitejs/plugin-vue).
    const root = consumerInstall({ entryPoints: DEV_HOST_ENTRY_POINTS, alsoInstalled: declaredPeers() });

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
