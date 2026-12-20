// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { nextTick } from 'vue';
import { enterIframe, leaveIframe, mountPlatformShell, postFromHost } from './GameShell.platform-mount.test-helper.js';

afterEach(() => {
  leaveIframe();
  vi.restoreAllMocks();
});

const footerNames = (wrapper: ReturnType<typeof mountPlatformShell>) =>
  wrapper.findAll('.side-footer :is(button, a)').map((el) => el.attributes('aria-label'));

describe('GameShell draws the host\'s bar (#2085)', () => {
  it('puts the host\'s items in its bar, and sends the one the player picks to the host', async () => {
    const posted = enterIframe();
    const wrapper = mountPlatformShell();
    await nextTick();
    expect(footerNames(wrapper)).not.toContain('Leave table');

    postFromHost({ type: 'host_chrome', items: ['home', 'leave'] });
    await nextTick();
    expect(footerNames(wrapper)).toEqual(expect.arrayContaining(['Back to Shufflewick', 'Leave table']));

    await wrapper.get('.side-footer [aria-label="Leave table"]').trigger('click');
    expect(posted).toContainEqual({ source: 'shufflewick-game', type: 'host_action', action: 'leave' });
    wrapper.unmount();
  });

  it('keeps the bar it had when the host sends one it cannot read, and says why', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    enterIframe();
    const wrapper = mountPlatformShell();
    await nextTick();
    postFromHost({ type: 'host_chrome', items: ['leave'] });
    postFromHost({ type: 'host_chrome', items: ['navigate'] });
    await nextTick();
    expect(footerNames(wrapper)).toContain('Leave table');
    expect(error).toHaveBeenCalledWith(expect.stringContaining("The host's host_chrome message was ignored"));
    wrapper.unmount();
  });
});
