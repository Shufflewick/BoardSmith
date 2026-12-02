// @vitest-environment jsdom
// The shell detects a host at setup by `window.parent !== window`, so tests redefine it before mount.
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

describe('GameShell connection indicator (IA-01 / #179)', () => {
  it('renders the dot while the platform connection is still connecting', async () => {
    enterIframe();
    const wrapper = mountShell();
    await nextTick();

    const dot = wrapper.find('[data-testid="bs-connection"]');
    expect(dot.exists()).toBe(true);
    expect(dot.classes()).toContain('connecting');
    expect(dot.attributes('title')).toBe('Connecting…');
    wrapper.unmount();
  });

  it('takes the dot away once a heartbeat lands, and brings it back stale', async () => {
    vi.useFakeTimers();
    try {
      enterIframe();
      const wrapper = mountShell();
      await nextTick();

      window.dispatchEvent(
        new MessageEvent('message', { source: window.parent, data: { source: 'shufflewick', type: 'heartbeat' } }),
      );
      await nextTick();
      expect(wrapper.find('[data-testid="bs-connection"]').exists()).toBe(false);

      vi.advanceTimersByTime(10_001);
      await nextTick();
      const dot = wrapper.find('[data-testid="bs-connection"]');
      expect(dot.exists()).toBe(true);
      expect(dot.classes()).toContain('stale');
      expect(dot.attributes('title')).toBe('Connection lost — reconnecting…');
      wrapper.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows no dot outside a host, where only the "runs inside a host" sentence renders', async () => {
    const wrapper = mountShell();
    await nextTick();
    expect(wrapper.find('[data-testid="bs-connection"]').exists()).toBe(false);
    wrapper.unmount();
  });
});
