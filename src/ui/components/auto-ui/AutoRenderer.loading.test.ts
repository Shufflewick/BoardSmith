// @vitest-environment jsdom

import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';

import AutoRenderer from './AutoRenderer.vue';
import { REQUEST_HOST_STATE_KEY } from '../../composables/requestHostState.js';

const stubs = {
  GridBoardTemplate: true,
  CardTemplate: true,
  TableauTemplate: true,
  UnsupportedTopologyPanel: true,
};

function mountAutoRenderer(gameView: null | undefined = null, requestHostState: (() => void) | null = () => {}) {
  return mount(AutoRenderer, {
    props: {
      gameView,
      playerSeat: 0,
    },
    global: {
      stubs,
      provide: {
        animationEvents: undefined,
        ...(requestHostState ? { [REQUEST_HOST_STATE_KEY as symbol]: requestHostState } : {}),
      },
    },
  });
}

describe('AutoRenderer loading state — skeleton', () => {
  it('renders the skeleton container when gameView is null', () => {
    const wrapper = mountAutoRenderer(null);
    expect(wrapper.find('.auto-renderer-skeleton').exists()).toBe(true);
  });

  it('does NOT render the old "Waiting for game state" text', () => {
    const wrapper = mountAutoRenderer(null);
    expect(wrapper.text()).not.toContain('Waiting for game state');
  });

  it('renders multiple placeholder bars inside the skeleton', () => {
    const wrapper = mountAutoRenderer(null);
    const bars = wrapper.findAll('.auto-renderer-skeleton .skeleton-bar');
    expect(bars.length).toBeGreaterThanOrEqual(3);
  });

  it('has aria-busy="true" on the skeleton container', () => {
    const wrapper = mountAutoRenderer(null);
    const skeleton = wrapper.find('.auto-renderer-skeleton');
    expect(skeleton.attributes('aria-busy')).toBe('true');
  });

  it('has a visually-hidden "Loading game…" text for screen readers', () => {
    const wrapper = mountAutoRenderer(null);
    const srOnly = wrapper.find('.sr-only');
    expect(srOnly.exists()).toBe(true);
    expect(srOnly.text()).toContain('Loading game');
  });
});

describe('AutoRenderer loading state — retry affordance', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('hides the retry button initially', () => {
    vi.useFakeTimers();
    const wrapper = mountAutoRenderer(null);
    expect(wrapper.find('.auto-renderer-retry').exists()).toBe(false);
  });

  it('shows the retry affordance after the timeout elapses', async () => {
    vi.useFakeTimers();
    const wrapper = mountAutoRenderer(null);

    await vi.advanceTimersByTimeAsync(8001);
    await flushPromises();

    expect(wrapper.find('.auto-renderer-retry').exists()).toBe(true);
  });

  it('does not show retry before the timeout has elapsed', async () => {
    vi.useFakeTimers();
    const wrapper = mountAutoRenderer(null);

    await vi.advanceTimersByTimeAsync(4000);
    await flushPromises();

    expect(wrapper.find('.auto-renderer-retry').exists()).toBe(false);
  });
});

describe('AutoRenderer loading state — retry click', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('hides the retry affordance again after clicking Retry', async () => {
    vi.useFakeTimers();
    const wrapper = mountAutoRenderer(null);

    await vi.advanceTimersByTimeAsync(8001);
    await flushPromises();

    expect(wrapper.find('.auto-renderer-retry').exists()).toBe(true);

    const retryBtn = wrapper.find('.auto-renderer-retry button');
    expect(retryBtn.exists()).toBe(true);
    await retryBtn.trigger('click');
    await flushPromises();

    expect(wrapper.find('.auto-renderer-retry').exists()).toBe(false);
  });

  it('asks the shell to re-send the game state when the Retry button is clicked', async () => {
    vi.useFakeTimers();
    const requestHostState = vi.fn();
    const wrapper = mountAutoRenderer(null, requestHostState);

    await vi.advanceTimersByTimeAsync(8001);
    await flushPromises();

    const retryBtn = wrapper.find('.auto-renderer-retry button');
    await retryBtn.trigger('click');

    expect(requestHostState).toHaveBeenCalledTimes(1);
  });

  it('offers no Retry button under a shell whose host cannot be asked (#1553)', async () => {
    vi.useFakeTimers();
    const wrapper = mountAutoRenderer(null, null);

    await vi.advanceTimersByTimeAsync(8001);
    await flushPromises();

    expect(wrapper.find('.auto-renderer-retry').text()).toContain('Still waiting for the game host');
    expect(wrapper.find('.auto-renderer-retry button').exists()).toBe(false);
  });

  it('re-arms the timer so retry affordance reappears after another 8s', async () => {
    vi.useFakeTimers();
    const wrapper = mountAutoRenderer(null);

    await vi.advanceTimersByTimeAsync(8001);
    await flushPromises();
    const retryBtn = wrapper.find('.auto-renderer-retry button');
    await retryBtn.trigger('click');
    await flushPromises();

    expect(wrapper.find('.auto-renderer-retry').exists()).toBe(false);

    await vi.advanceTimersByTimeAsync(8001);
    await flushPromises();

    expect(wrapper.find('.auto-renderer-retry').exists()).toBe(true);
  });
});
