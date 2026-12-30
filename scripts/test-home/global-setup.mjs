import { useTestHome } from './test-home.mjs';

export function setup({ provide }) {
  const { home, restore } = useTestHome();
  provide('testHome', home);
  return restore;
}
