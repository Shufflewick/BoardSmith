// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { defineComponent, h, nextTick } from 'vue';
import GameShell from './GameShell.vue';
import { defineGameUIs, defaultUI } from '../game-uis.js';
import './GameShell.platform-mount.test-helper.js';

const StubBoard = defineComponent({ name: 'StubBoard', setup: () => () => h('div', 'board') });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('GameShell outside a host frame (#515)', () => {
  it('renders only the "runs inside a host" sentence and makes no network request', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const sockets: unknown[] = [];
    vi.stubGlobal('WebSocket', class { constructor(url: unknown) { sockets.push(url); } });

    const wrapper = mount(GameShell, {
      attachTo: document.body,
      props: { uis: defineGameUIs({ Stub: defaultUI(StubBoard) }) },
    });
    await nextTick();
    await nextTick();

    expect(wrapper.text()).toBe(
      'This game runs inside a host. Start it with boardsmith dev or play it on Shufflewick.',
    );
    expect(wrapper.find('code').text()).toBe('boardsmith dev');
    expect(wrapper.findComponent(StubBoard).exists()).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(sockets).toEqual([]);
    wrapper.unmount();
  });
});
