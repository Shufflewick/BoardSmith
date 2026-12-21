import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';
import { TEST_EXEC_ARGV, rerunTriggers } from './src/vite-config/index.js';

export default defineConfig({
  // The checkout, not the working directory, so the rerun triggers stay anchored here when vitest starts elsewhere (#1420).
  root: import.meta.dirname,
  plugins: [
    vue(),
    rerunTriggers(),
  ],
  // A test links the dev host pages it serves (#1416) and the recorded games it replays (#1616) with `import.meta.glob`, and `--changed` reads each linked file as a module.
  assetsInclude: ['**/*.html', '**/*.br', '**/*.md'],
  test: {
    globals: true,
    environment: 'node',
    execArgv: TEST_EXEC_ARGV,
    include: [
      'src/**/*.test.ts',
      'docs/**/*.test.ts',
      'scripts/**/*.test.mjs',
    ],
    exclude: [
      'node_modules',
      'dist',
    ],
    // A file added to the retired folder reruns every test, so its guard runs without vite parsing ignored leftovers there (#2105).
    forceRerunTriggers: ['**/.planning/**'],
    // A run fails when a test leaves a file in the checkout that git neither tracks nor
    // ignores (#579): scripts/untracked-guard/guard.mjs says why and how to fix one. It also fails
    // when a test reads a repository file it does not link (#1504): scripts/reads-guard/global-setup.mjs.
    globalSetup: ['scripts/untracked-guard/global-setup.mjs', 'scripts/reads-guard/global-setup.mjs'],
    setupFiles: ['scripts/untracked-guard/after-each-file.mjs', 'scripts/reads-guard/record-reads.mjs'],
  },
});
