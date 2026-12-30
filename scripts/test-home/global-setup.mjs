import { useTestHome } from './test-home.mjs';

export function setup({ provide }) {
  const { home, restore } = useTestHome();
  provide('testHome', home);
  // Not a teardown: vitest skips those left once one throws, which is how the guards fail a run.
  process.once('exit', restore);
}
