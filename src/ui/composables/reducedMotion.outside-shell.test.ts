// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { nextTick } from 'vue';
import { mount } from '@vue/test-utils';

let deviceReduces = true;
let deviceChange: ((e: { matches: boolean }) => void) | undefined;
vi.stubGlobal('matchMedia', (query: string) => ({
  matches: query === '(prefers-reduced-motion: reduce)' && deviceReduces,
  media: query,
  addEventListener: (_: string, listener: (e: { matches: boolean }) => void) => { deviceChange = listener; },
  removeEventListener: () => {},
}));

const freshModules = async () => {
  vi.resetModules();
  // Dynamic import: each test needs a fresh module, so no earlier mount has synced the class.
  return {
    PlayerToken: (await import('../components/PlayerToken.vue')).default,
    reduceMotionPreference: (await import('./reducedMotion.js')).reduceMotionPreference,
  };
};
const htmlHasClass = () => document.documentElement.classList.contains('bs-reduce-motion');

beforeEach(() => {
  localStorage.clear();
  document.documentElement.classList.remove('bs-reduce-motion');
  document.getElementById('bs-reduce-motion')?.remove();
  deviceReduces = true;
});

describe('reduced-motion CSS with no shell (#1446)', () => {
  it('a component mounted alone follows the device setting', async () => {
    const { PlayerToken } = await freshModules();
    mount(PlayerToken, { props: { name: 'Ivy', seat: 1 } });
    await nextTick();
    expect(htmlHasClass()).toBe(true);
    deviceChange!({ matches: false });
    await nextTick();
    expect(htmlHasClass()).toBe(false);
  });

  it('a component mounted alone follows the player\'s Reduce motion item', async () => {
    deviceReduces = false;
    const { PlayerToken, reduceMotionPreference } = await freshModules();
    mount(PlayerToken, { props: { name: 'Ivy', seat: 1 } });
    await nextTick();
    expect(htmlHasClass()).toBe(false);
    reduceMotionPreference().use('reduceMotion').value = true;
    await nextTick();
    expect(htmlHasClass()).toBe(true);
  });
});
