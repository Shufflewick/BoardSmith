import { defineConfig } from 'vitest/config';

/**
 * `boardsmith test --browser`: every browser regression in `scripts/*-browser.mjs`, each run in
 * Chromium (#533), and in WebKit too when it names it (#1604). Kept apart from `vitest.config.ts` so the default suite needs no browser;
 * of agent-policy's checks only `merge` runs it, when a change touches a path its `browser` step names.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['scripts/browser-regressions.browser-test.mjs'],
    // A run fails when a test leaves a file in the checkout that git neither tracks nor
    // ignores (#579): scripts/untracked-guard/guard.mjs says why and how to fix one.
    // The run gets a home folder of its own, and a test file refuses to run without it (#2256).
    // First, so the guard below reads the same git settings, such as a global ignore list, throughout.
    globalSetup: ['scripts/test-home/global-setup.mjs', 'scripts/untracked-guard/global-setup.mjs'],
    setupFiles: ['scripts/test-home/refuse-real-home.mjs', 'scripts/untracked-guard/after-each-file.mjs'],
  },
});
