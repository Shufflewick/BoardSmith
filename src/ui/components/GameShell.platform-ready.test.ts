// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { nextTick } from 'vue';
import {
  enterIframe,
  leaveIframe,
  mountPlatformShell,
} from './GameShell.platform-mount.test-helper.js';

function mountShell() {
  return mountPlatformShell();
}

afterEach(leaveIframe);

describe('GameShell platform boot announcement (#486)', () => {
  it('says hello to the host on mount, so a host can tell a dead surface from a quiet one, and that it draws the host\'s bar (#2085)', async () => {
    const posted = enterIframe();
    const wrapper = mountShell();
    await nextTick();

    expect(posted).toContainEqual({ source: 'shufflewick-game', type: 'game_ready', revealsGameOver: true, hostBar: true });
    wrapper.unmount();
  });

  it('says it exactly once, so a host counting arrivals is counting documents', async () => {
    const posted = enterIframe();
    const wrapper = mountShell();
    await nextTick();
    await nextTick();

    const hellos = posted.filter(
      (message) => (message as { type?: unknown }).type === 'game_ready',
    );
    expect(hellos).toHaveLength(1);
    wrapper.unmount();
  });

  it('says nothing when there is no host, because a top-level page is nobody\'s frame', async () => {
    const posted: unknown[] = [];
    const spy = vi.spyOn(window, 'postMessage').mockImplementation((m) => {
      posted.push(m);
    });
    const wrapper = mountShell();
    await nextTick();

    expect(posted).toEqual([]);
    spy.mockRestore();
    wrapper.unmount();
  });
});
